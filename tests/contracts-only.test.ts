import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { loadProject } from '../packages/core/src/project.js';
import { verify, verifyWithEvidence } from '../packages/core/src/verify.js';
import { expectProofPair } from './proof-pair.js';

const root = mkdtempSync(join(tmpdir(), 'verifyscript-contracts-only-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let id = 0;

function project(files: Record<string, string>, options: object = {}) {
  const dir = join(root, String(++id));
  mkdirSync(dir);
  const compilerOptions = {
    target: 'es2022',
    module: 'esnext',
    moduleResolution: 'bundler',
    allowJs: true,
    types: [],
    ...options,
  };
  writeFileSync(join(dir, 'tsconfig.json'), JSON.stringify({ compilerOptions, include: ['*'] }));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return dir;
}

async function check(files: Record<string, string>, contractsOnly = true, options: object = {}) {
  const dir = project(files, options);
  const { files: paths, compilerOptions } = loadProject([], { project: dir });
  const report = await verify(paths, { compilerOptions, contractsOnly });
  return {
    verified: report.verified.toSorted(),
    ...(report.diagnostics.some((d) => d.affected) && {
      affected: report.diagnostics.flatMap((d) =>
        (d.affected ?? []).map((c) => `${c.file.slice(dir.length + 1)}:${c.line} ${c.name}`),
      ),
    }),
    problems: report.diagnostics.map((d) => `${d.file.slice(dir.length + 1)}:${d.line} ${d.message}`),
    without: report.withoutContract,
    errors: report.typeErrors?.map((d) => `${d.file.slice(dir.length + 1)}:${d.line} ${d.contracts}`),
    calls: report.uncheckedCalls?.map((c) => `${c.file.slice(dir.length + 1)}:${c.line} ${c.name}`),
  };
}

const contains = (text: string) => expect.stringContaining(text);
const one = '/** @ensures result === 1 */\nexport function one(): number { return 1; }\n';
// Not supported, so a check of it reports a problem.
const broken = 'export function* broken(): Generator<number[]> { yield [1]; }\n';

test('a function without a contract is checked only if one with a contract uses it', async () => {
  const helper = 'const twice = (x: bigint): bigint => half(x) * 4n;\n';
  const half = 'export function half(x: bigint): bigint { return x / (x - x); }\n';
  const use = "import { half } from './half';\n" + helper;
  const f = '/** @ensures true */\nexport function f(x: bigint): bigint { return twice(x); }\n';
  // The division by zero is two calls and one file away.
  const files = { 'a.ts': use + f + broken, 'half.ts': half };
  expect(await check(files)).toMatchObject({
    verified: [],
    problems: [contains('half.ts:1 '), contains('Unverified callee half'), contains('Unverified callee twice')],
    without: 1,
  });
  expect((await check({ ...files, 'half.ts': half.replace('x - x', '2n') })).verified).toEqual(['f', 'half', 'twice']);
}, 60000);

const readerAndWriter = `/** @ensures target: result.startsWith('(') */
export const subject = (args: string[]) => \`(\${args.join(' ')})\`;
export function append(args: string[]): string {
  args.push('b');
  return subject(args);
}
`;

test('an unchecked array writer does not require a heap copy of a reader', async () => {
  await expectProofPair(
    {
      source: readerAndWriter,
      property: "result.startsWith('(')",
      replacement: "result.startsWith(')')",
      witness: {},
    },
    (paths) => verify(paths, { contractsOnly: true }),
  );
});

test('a reachable array writer still checks the reader on its heap', async () => {
  const source =
    readerAndWriter +
    `/** @ensures result.length > 0 */
export function caller(args: string[]): string { return append(args); }`;
  const report = await check({ 'format.ts': source });
  expect(report.verified).toEqual(['subject']);
  expect(report.problems).toContainEqual(contains('format.ts:2 join needs an array of strings'));
  expect(report.problems).toContainEqual(contains('Unverified callee append'));
});

test('nothing is reported for the code that no contract needs', async () => {
  const files = {
    'a.ts':
      one +
      broken +
      'export function wrong(n: number): number { const x: string = n; return x; }\n' +
      'export function hidden(): number {\n  // @ts-ignore\n  return "x";\n}\n' +
      'export class Plain { run(): void {} stop(): void {} }\n' +
      'console.log(broken);\n' +
      'export default function (): void {}\n',
  };
  expect(await check(files)).toEqual({ verified: ['one'], problems: [], without: 6, calls: undefined });
  const all = await check({ 'a.ts': one + broken }, false);
  expect(all).toEqual({ verified: ['one'], problems: [contains('generator must yield')], without: undefined });
}, 60000);

test('a file in which no function has a contract is fine beside others, but not alone', async () => {
  const body =
    "import type { int } from '@verifyscript/core';\nexport const f = () => { const x: int = 1; return x; };\n";
  expect(await check({ 'a.ts': one, 'b.ts': body })).toMatchObject({
    verified: ['one'],
    problems: [],
    without: 1,
  });
  expect(await check({ 'b.ts': body })).toMatchObject({
    verified: [],
    problems: ['b.ts:1 No functions with a contract to verify'],
    without: 1,
  });
}, 60000);

test('a type error counts where a proof depends on it', async () => {
  const wrong = "export function wrong(): number {\n  return 'x';\n}\nexport const other = () => wrong();\n";
  const use = '/** @ensures true */\nexport function f(): number { return other(); }\n';
  expect(await check({ 'a.ts': one + wrong })).toMatchObject({ verified: ['one'], problems: [] });
  expect(await check({ 'a.ts': one + wrong + use })).toMatchObject({
    verified: ['one'],
    problems: [
      contains('a.ts:4 TS2322'),
      contains('a.ts:4 other uses code with a type error. TS2322'),
      contains('a.ts:4 f uses code with a type error. TS2322'),
    ],
  });
  // The type of another file, which only a type import reaches.
  const type = 'export interface Point extends Missing { readonly x: number }\n';
  const read =
    "import type { Point } from './b';\n/** @ensures result === p.x */\nexport function x(p: Point): number { return p.x; }\n";
  expect(await check({ 'a.ts': read, 'b.ts': one + type })).toMatchObject({
    verified: ['one'],
    problems: [contains('x uses code with a type error. TS2304')],
  });
  // Such code cannot load at all.
  expect(await check({ 'a.ts': one + 'let a = 1;\nlet a = 2;\n' })).toMatchObject({ verified: [] });
}, 60000);

const max = '/** @ensures result >= x || x !== x */\nexport function f(x: number): number { return Math.max(x, x); }\n';
const counter = `/** @invariant this.count >= 0 */
export class Counter {
  count: number = 0;
  /** @ensures Object.is(result, this.count) */
  get(): number { return this.count; }
}
`;
const plain = counter.replace(/.*@invariant.*\n/, '');
const small = `import type { uint8 } from '@verifyscript/core';
export class Small {
  n: uint8 = 0;
  /** @ensures result <= 255 */
  get(): number { return this.n; }
}
`;
const smallWith = (member: string) => small.replace(/}\n$/, `  ${member}\n}\n`);
const load = (name: string) => `import { ${name} } from './a';\n${one}`;

test('a module can ask whether it runs as CommonJS, but not change its exports', async () => {
  const contract = '/** @param {number} n\n * @returns {number}\n * @ensures result === 1 */\n';
  const f = contract + 'export function f(n) {\n  return 1;\n}\n';
  // As in lodash-es.
  const free = `var freeExports = typeof exports == 'object' && exports && !exports.nodeType && exports;
var freeModule = freeExports && typeof module == 'object' && module && !module.nodeType && module;
var moduleExports = freeModule && freeModule.exports === freeExports;
export function isBuffer(x) { return !!moduleExports && x === 1; }
`;
  expect(await check({ 'a.js': f + free })).toMatchObject({ verified: ['f'], problems: [] });
  const trusted = f
    .replace('return 1', 'return isBuffer(n) ? 1 : 1')
    .replace(' * @ensures', ' * @trusted\n * @ensures');
  const files = { 'a.js': "import { isBuffer } from './b.js';\n" + trusted, 'b.js': free };
  expect(await check(files)).toMatchObject({ problems: [] });
  for (const code of [
    'exports.f = () => 2;',
    'module.exports.f = () => 2;',
    'module.exports = {};',
    'Object.assign(exports, { f: () => 2 });',
    'const e = exports; e.f = () => 2;',
    'freeExports.f = () => 2;',
    'freeModule.exports.f = () => 2;',
    '(freeExports && exports).f = () => 2;',
    '!(exports.f = () => 2);',
  ])
    expect(await check({ 'a.js': f + free + `export function g() { ${code} }\n` })).toMatchObject({
      verified: [],
      problems: [
        contains('CommonJS require and module.exports are unsupported'),
        contains('f is not checked. A problem in a.js:'),
      ],
    });
}, 60000);

test('a mistake in a JSDoc type counts only where a proof depends on it', async () => {
  const wrong = {
    TS8024: '/** @param {number} y\n * @returns {number} */\nexport function h(x) { return 1; }\n',
    TS1016:
      '/** @param {number} [x]\n * @param {number} y\n * @returns {number} */\nexport function h(x, y) { return 1; }\n',
  };
  const contract = '/** @param {number} n\n * @returns {number}\n * @ensures result === 1 */\n';
  const f = (body: string) => contract + `export function f(n) {\n  return ${body};\n}\n`;
  const load = "import { h } from './h.js';\n";
  for (const [code, h] of Object.entries(wrong)) {
    // No proof needs it, or only the body of a trusted function does.
    expect(await check({ 'a.js': f('1') + h })).toMatchObject({ verified: ['f'], problems: [] });
    const trusted = f('h(n, n)').replace(' * @ensures', ' * @trusted\n * @ensures').replaceAll('f(n)', 't(n)');
    expect(await check({ 'a.js': load + trusted + f('t(n)'), 'h.js': h })).toMatchObject({ problems: [] });
    // A checked function has it, calls it or trusts it.
    const own = h.replace(' * @returns', ' * @ensures result === 1\n * @returns');
    const uses: Record<string, string>[] = [
      { 'a.js': own },
      { 'a.js': load + f('h(n, n)'), 'h.js': h },
      { 'a.js': own.replace('@ensures', '@trusted\n * @ensures') + f('h(n, n)') },
    ];
    for (const files of uses)
      expect(await check(files)).toMatchObject({
        verified: [],
        problems: expect.arrayContaining([contains(code)]),
      });
  }
}, 60000);

test('the functions of the next test verify without the code that is not checked', async () => {
  const files = { 'a.ts': max, 'b.ts': counter, 'c.ts': small, 'd.ts': plain.replace('Counter', 'Plain') };
  expect(await check(files)).toMatchObject({
    verified: expect.arrayContaining(['f', 'Counter.get', 'Small.get', 'Plain.get']),
    problems: [],
  });
}, 60000);

test.each<[string, Record<string, string>, string, string]>([
  ['a built-in', { 'a.ts': max + 'export function g(): void { Math.max = () => 0; }\n' }, 'f', 'may be replaced'],
  [
    'a built-in, in another file',
    {
      'a.ts': "import { g } from './b';\n" + max + 'export const h = g;\n',
      'b.ts': 'export const g = (): void => { Math.max = () => 0; };\n',
    },
    'f',
    'may be replaced',
  ],
  [
    'the function itself',
    { 'a.ts': one + 'export function g(): void {\n  // @ts-ignore\n  one = () => 2;\n}\n' },
    'one',
    'suppressions are unsupported',
  ],
  [
    'a method',
    { 'a.ts': counter, 'b.ts': load('Counter') + 'export function g(): void { Counter.prototype.get = () => -1; }\n' },
    'Counter.get',
    'may be replaced',
  ],
  [
    'a field, with a value of another type',
    {
      'a.ts': plain,
      'b.ts': load('Counter') + "export function g(c: Counter): void {\n  // @ts-ignore\n  c.count = 'x';\n}\n",
    },
    'Counter.get',
    'given a value of another type',
  ],
  [
    'a field, with a type error that nothing hides',
    { 'a.ts': plain, 'b.ts': load('Counter') + "export function g(c: Counter): void { c.count = 'x'; }\n" },
    'Counter.get',
    'given a value of another type',
  ],
  [
    'a field, against an invariant',
    { 'a.ts': counter, 'b.ts': load('Counter') + 'export function g(c: Counter): void { c.count = -1; }\n' },
    'Counter.get',
    'Cannot use the invariant of Counter, because field count is changed in line 4 of b.ts',
  ],
  [
    'a field, against an invariant, in a derived class',
    {
      'a.ts': counter,
      'b.ts': load('Counter') + 'export class D extends Counter { down(): void { this.count--; } }\n',
    },
    'Counter.get',
    'Cannot use the invariant of Counter, because field count is changed in line 4 of b.ts',
  ],
  [
    'a field, against the range of its type',
    { 'a.ts': small, 'b.ts': load('Small') + 'export const g = (s: Small): void => { s.n = 1000; };\n' },
    'Small.get',
    'can break the range of its type',
  ],
  [
    'a field, against the range of its type, with a parameter property',
    {
      'a.ts': small,
      'b.ts': load('Small') + 'export class S extends Small { constructor(public override n: number) { super(); } }\n',
    },
    'Small.get',
    'can break the range of its type',
  ],
  [
    'a variable',
    {
      'a.ts':
        'let n = 1;\nexport function g(): void { n = 2; }\n/** @ensures result === 1 */\nexport function f(): number { return n; }\n',
    },
    'f',
    'Postcondition failed',
  ],
  [
    'a table',
    {
      'a.ts':
        'const t = [1, 2];\nexport function g(): void { t[0] = 5; }\n/** @ensures result === 1 */\nexport function f(): number { return t[0]; }\n',
    },
    'f',
    'can change it',
  ],
  [
    'the exports of CommonJS',
    { 'a.ts': one + 'declare const exports: any;\nexport function g(): void { exports.one = () => 2; }\n' },
    'one',
    'module.exports are unsupported',
  ],
  [
    'the exports of CommonJS, which nothing declares',
    { 'a.js': one.replace(': number', '') + 'export function g() { module.exports.one = () => 2; }\n' },
    'one',
    'module.exports are unsupported',
  ],
])('code that is not checked still stops a proof if it changes %s', async (_, files, name, message) => {
  const report = await check(files);
  expect(report.verified).not.toContain(name);
  expect(report.problems).toContainEqual(contains(message));
});

const nested = `export class Leaf {
  n: number;
  w: number;
  constructor() { this.n = 0; this.w = 0; }
  get size(): number { return this.n; }
}
export class Middle {
  q: Leaf;
  constructor() { this.q = new Leaf(); }
}
/** @invariant this.k.q.n <= 5
 * @invariant this.max >= 5 */
export class Outer {
  k: Middle;
  max: number;
  free: number;
  constructor() { this.k = new Middle(); this.max = 5; this.free = 0; }
  /** @ensures result === 1 */
  one(): number { return 1; }
}
/** @invariant this.leaf.size <= 5 */
export class Getter {
  leaf: Leaf;
  constructor() { this.leaf = new Leaf(); }
  /** @ensures result === 1 */
  one(): number { return 1; }
}
export class User {
  /** @ensures result <= 5 */
  read(o: Outer): number { return o.k.q.n; }
}
export class Other {
  n: number;
  constructor() { this.n = 0; }
  /** @ensures result === 1 */
  one(): number { return 1; }
}
interface HasN { n: number }
`;
const both = ['Getter.one', 'Outer.one', 'User.read'];
const set = 'function set(o: Record<string, number>, k: string): void { o[k] = 100; }';

test.each<[string, string[]]>([
  ['function f(o: Leaf): void { o.n = 100; }', both],
  ['function f(o: Outer): void { o.k.q.n++; }', both],
  ['const f = (o: HasN): void => { o.n = 100; };', both],
  ['function f<T extends HasN>(o: T): void { o.n = 100; }', both],
  ['function f(o: any): void { o.n = 100; }', both],
  ["function f(o: Leaf, k: 'n' | 'w'): void { o[k] = 100; }", both],
  ['function f(o: Leaf, p: { n: number }): void { Object.assign(o, p); }', both],
  ["function f(o: Leaf): void { Reflect.set(o, 'n', 100); }", both],
  ['class Sub extends Leaf { up(): void { this.n = 100; } }', both],
  ['class Sub extends Leaf { constructor() { super(); this.n = 100; } }', both],
  ['class Sub extends Leaf { constructor(public override n: number) { super(); } }', both],
  ['class Sub extends Leaf { constructor(override readonly n = 100) { super(); } }', both],
  ['class Sub extends Leaf { constructor(public z: number, n: number) { super(); } }', []],
  ['class Same { constructor(public n: number) {} }', []],
  // Neither check reads this method.
  [
    'class More {\n /** @ensures result === 1 */\n one(): number { return 1; }\n up(o: Leaf): void { o.n = 100; }\n}',
    both,
  ],
  ['function f(o: Middle): void { o.q = new Leaf(); }', ['Outer.one', 'User.read']],
  ['function f(o: Outer): void { o.k = new Middle(); }', ['Outer.one', 'User.read']],
  ['function f(o: Outer): void { o.max = 1; }', ['Outer.one', 'User.read']],
  ['function f(o: Leaf): void { o.w = 100; }', []],
  ['function f(o: Outer): void { o.free = 100; }', []],
  ['function f(o: Leaf): void { Object.assign(o, { w: 1 }); }', []],
  ["function f(o: { n: string }): void { o.n = 'a'; }", []],
  ['function f(o: { n: number; z: number }): void { o.n = 100; }', []],
  // A calculated key.
  ['function f(o: Leaf, k: string): void { o[k] = 100; }', both],
  ["function f(o: Leaf, k: 'w'): void { o[k] = 100; }", []],
  ['function f(o: Record<string, number>, k: string): void { o[k] = 100; }', []],
  ['function f(k: string): Record<string, any> { const o: Record<string, any> = {}; o[k] = 100; return o; }', []],
  // An object under another type.
  ['function f(o: Leaf): void { (o as unknown as Record<string, number>).n = 100; }', both],
  ["function f(o: Leaf): void { (o as unknown as Record<string, number>)['n'] = 100; }", both],
  ['function f(o: Leaf): void { (o as unknown as Record<string, number>).w = 100; }', []],
  ['function f(o: Leaf): void { (o as unknown as { n: number; z: number }).n = 100; }', both],
  ['function f(o: Leaf): void { (o as unknown as { w: number; z: number }).w = 100; }', []],
  ['function f(o: { [key: string]: number; z: number }): void { o.n = 100; }', both],
  ["function f(o: Leaf): void { set(o as unknown as Record<string, number>, 'n'); }\n" + set, both],
  ["function f(o: Outer): void { set({}, 'n'); }\n" + set, []],
  ["function f(o: Leaf): void {\n  // @ts-ignore\n  set(o, 'n');\n}\n" + set, both],
  // TypeScript accepts a shape as a dictionary.
  ["function f(o: { n: number }): void { set(o, 'n'); }\n" + set, both],
  ["function f(o: Pick<Leaf, 'n'>): void { const r: Record<string, number> = o; set(r, 'n'); }\n" + set, both],
  ['function f(o: { n: number }): Record<string, number> { return o; }\n' + set, both],
  ["function f(o: { n: number; z: number }): void { set(o, 'n'); }\n" + set, []],
  ["function f(): void { const o = { n: 1 }; set(o, 'n'); }\n" + set, []],
  ["function f(o: { n: number }): void { set({ ...o }, 'n'); }\n" + set, []],
  ["function f(b: boolean): void { set(b ? { n: 1 } : { n: 2 }, 'n'); }\n" + set, []],
  ["function f(o?: { n: number }): void { set(o ?? { n: 1 }, 'n'); }\n" + set, both],
  [
    "function f(o: { n: number }): void { put(o, 'n', 100); }\nfunction put<T>(o: Record<string, T>, k: string, v: T): void { o[k] = v; }",
    both,
  ],
  // A dictionary gets a narrower type only with a cast.
  [
    "function f(o: { n: number }): void { g(o); }\nfunction g(o: Record<string, unknown>): void { set(o as Record<string, number>, 'n'); }\n" +
      set,
    both,
  ],
  ['function f(o: { n: number }): Record<string, unknown> { return o; }\nexport ' + set, []],
  // The keys are those of a type parameter.
  ['function f<K extends string>(o: Record<K, number>, k: K): void { o[k] = 100; }', both],
  ['function f<K extends string>(o: { [P in K]: number }, p: Record<K, number>): void { Object.assign(o, p); }', both],
  ["function f<K extends 'w' | 'z'>(o: Record<K, number>, k: K): void { o[k] = 100; }", []],
  ['function f<K extends string>(o: Record<K, number>, k: K): number { return o[k]; }', []],
  ['function f<K extends string>(o: Record<K, string | number>, k: K): void { o[k] = 100; }', both],
  ['function f<K extends string, T>(o: Record<K, T>, k: K, v: T): void { o[k] = v; }', both],
  // A function that gets a shape as a dictionary.
  [
    'const low = (o: Record<string, number>): void => set(o, "n");\nexport function f(l: { n: number }[]): void { l.forEach(low); }\n' +
      set,
    both,
  ],
  [
    'const low = (_i: number, o: Record<string, number>): void => set(o, "n");\nexport function f(g: (h: (i: number, o: { n: number }) => void) => void): void { g(low); }\n' +
      set,
    both,
  ],
  [
    'const low = (o: Record<string, number>): void => set(o, "n");\nexport function f(l: { z: number }[]): void { l.forEach(low); }\n' +
      set,
    [],
  ],
  [
    'const low = (o: Record<string, unknown>): void => void o;\nexport function f(l: { n: number }[]): void { l.forEach(low); }\n' +
      set,
    [],
  ],
  // A class with the same members.
  ['class Same { n = 0; w = 0; get size(): number { return 1; } up(): void { this.n++; } }', []],
  ['class Same { n = 0; up(): void { this.n++; } }\nexport function f(o: Leaf): Same { return o; }', both],
  [
    'class Same { n = 0; }\nexport function f(o: Leaf): Same { return o; }\nexport function g(s: Same): void { s.n++; }',
    both,
  ],
  // An interface with a member that only a subclass has.
  [
    'class Sub extends Leaf { z = 1; }\ninterface Z { n: number; z: number }\nexport function f(o: Z): void { o.n = 100; }',
    both,
  ],
  [
    'class Sub extends Leaf { z = 1; }\ninterface Z { n: number; y: number }\nexport function f(o: Z): void { o.n = 100; }',
    [],
  ],
  [
    "class Sub extends Leaf { z = 1; }\ninterface Z { n: string; z: number }\nexport function f(o: Z): void { o.n = 'a'; }",
    [],
  ],
  [
    'const mix = <T extends new (...a: any[]) => object>(C: T) => class extends C { z = 1; };\ninterface Z { n: number; z: number }\nexport function f(o: Z): void { o.n = 100; }',
    both,
  ],
  [
    'interface Z { n: number; z: number }\nfunction put(o: Z): void { o.n = 100; }\nexport function f(o: Leaf): void { put(Object.assign(o, { z: 1 })); }',
    both,
  ],
  ['interface Z<T> { n: number; w: T }\nexport function f<T>(o: Z<T>): void { o.n = 100; }', both],
  ['interface Z<T> { n: number; z: T }\nexport function f<T>(o: Z<T>): void { o.n = 100; }', []],
  // A cast of the target of an assignment gives the object there no other type. It puts one of the type in its place.
  [
    'class Same { n = 0; }\nexport function f(h: { o?: Leaf; s: Same }): void { (h.o as undefined) = undefined; h.s.n = 100; }',
    [],
  ],
  [
    'class Same { n = 0; }\nexport function f(o: Leaf, h: { s: Same }): void { (h.s as unknown as Leaf) = o; h.s.n = 100; }',
    both,
  ],
  [
    'class Same { n = 0; }\nexport function f(o: Leaf, h: { s: Same }): void { (h.s as unknown as Leaf) ??= o; h.s.n = 100; }',
    both,
  ],
  [
    'class Same { n = 0; }\nexport function f(o: Leaf, h: { s: Same }): void { [((h.s as unknown as Leaf)!)] = [o]; h.s.n = 100; }',
    both,
  ],
  [
    'class Same { n = 0; }\nexport function f(h: { o: Leaf }): void { ((h.o as unknown as Same) ??= new Same()).n = 100; }',
    both,
  ],
  // A comparison stores nothing.
  [
    'class Same { n = 0; }\nexport function f(o: Leaf): void { const h = { s: new Same() }; if ((h.s as unknown as Leaf) === o) return; h.s.n = 100; }',
    [],
  ],
  [
    'class Same { n = 0; }\nexport function f(o: Leaf): void { const v = o as unknown as null; (v as unknown as Same).n = 100; }',
    both,
  ],
  // `Object.assign` with a source whose type does not say what it has.
  ['function f<T extends object>(o: T, p: Partial<T>): void { Object.assign(o, p); }', both],
  ['function f(o: Leaf, p: object): void { Object.assign(o, p); }', both],
  ['function f(o: Leaf, p: {}): void { Object.assign(o, p); }', both],
  ['function f(o: Leaf, p: Object): void { Object.assign(o, p); }', both],
  ['function f(o: Leaf, p: Record<string, number>): void { Object.assign(o, p); }', both],
  ['function f(o: Leaf, p: object): void { Object.assign(o, { w: 1, ...p }); }', both],
  ['function f(o: Leaf, p: { w: number }): void { Object.assign(o, { w: 1 }, { ...p }); }', []],
  ['function f(o: Leaf, p: object): object { return Object.assign({}, o, p); }', []],
  // `Object.assign` and `Reflect.set` under another name.
  ['const { assign } = Object;\nexport function f(o: Leaf): void { assign(o, { n: 100 }); }', both],
  ['const { assign } = Object;\nexport function f(o: Leaf): void { assign(o, { w: 100 }); }', []],
  ['function f(o: Leaf): void { const put = Object.assign; put(o, { n: 100 }); }', both],
  ['function f(o: Leaf): void { Object.assign.call(Object, o, { n: 100 }); }', both],
  ['function f(o: Leaf): void { Object.assign.apply(Object, [o, { n: 100 }]); }', both],
  ['function f(o: Leaf): void { Object.assign.call(Object, o, { w: 100 }); }', []],
  ['const O = Object;\nexport function f(o: Leaf): void { O.assign(o, { n: 100 }); }', both],
  ['function f(...pair: [Leaf, { n: number }]): void { Object.assign(...pair); }', both],
  ['function f(...pair: [Leaf, { w: number }]): void { Object.assign(...pair); }', []],
  ["const { set } = Reflect;\nexport function f(o: Leaf): void { set(o, 'n', 100); }", both],
  ["const { set } = Reflect;\nexport function f(o: Leaf): void { set(o, 'w', 100); }", []],
  [
    'function assign(o: Leaf, p: { n: number }): void {}\nexport function f(o: Leaf): void { assign(o, { n: 1 }); }',
    [],
  ],
])('an invariant is not used if code that is not checked can break it: %s', async (code, lost) => {
  const { verified, problems } = await check({ 'a.ts': nested + 'export ' + code + '\n' });
  const all = ['Getter.one', 'Other.one', 'Outer.one', 'User.read'];
  expect(verified.filter((name) => all.includes(name))).toEqual(all.filter((name) => !lost.includes(name)));
  if (lost.length) expect(problems).toContainEqual(contains('Cannot use the invariant of Outer, because field '));
  else expect(problems).toEqual([]);
});

test.each([
  'function low(...xs: D[]) { set(xs[0]!, "n"); } const go: (q: Q) => void = low;',
  'function low(xs: D[]) { set(xs[0]!, "n"); } const go: (xs: Q[]) => void = low;',
  'function low(o: { a: D }) { set(o.a, "n"); } const go: (o: { a: Q }) => void = low;',
  'function get(q: Q): Q { return q; } const go: (q: Q) => D = get;',
  'const methods = { low(o: D) { set(o, "n"); } }; const go: { low(q: Q): void } = methods;',
  'interface I { low(q: Q): void } class C implements I { low(o: D) { set(o, "n"); } }',
  'class B { low(_q: Q) {} } class C extends B { override low(o: D) { set(o, "n"); } }',
  'class C { constructor(o: D) { set(o, "n"); } } const make: new (q: Q) => C = C;',
])('a callback can pass a field to a dictionary writer: %s', async (code) => {
  const run = (key: string) =>
    check({
      'a.ts':
        nested +
        `
type Q = { ${key}: number };
type D = Record<string, number>;
${set}
${code}
`,
    });
  const bad = await run('n');
  expect(bad.verified).not.toContain('User.read');
  expect(bad.problems).toContainEqual(contains('Cannot use the invariant of Outer'));
  const good = await run('z');
  expect(good.verified).toContain('User.read');
  expect(good.problems).toEqual([]);
});

test('an invariant is not used if JavaScript that is not checked can break it through an object with any keys', async () => {
  const type = (at: string, code: string) => `/** @param {${at}} c */\nexport function g(c) { ${code} }\n`;
  const js = counter.replace('count: number', 'count').replace('get(): number', 'get()');
  const lost = { verified: ['Counter.constructor'], problems: [contains('Cannot use the invariant of Counter')] };
  const kept = { verified: ['Counter.constructor', 'Counter.get'], problems: [] };
  expect(await check({ 'a.js': js + type('Object<string, number>', 'c.count = -1;') })).toMatchObject(lost);
  expect(await check({ 'a.js': js + type('Object<string, number>', 'c.other = -1;') })).toMatchObject(kept);
  expect(await check({ 'a.js': js + type('Counter', 'const o = { count: -1 }; Object.assign(c, o);') })).toMatchObject(
    lost,
  );
}, 60000);

test('an invariant about an array is not used if code that is not checked changes such an array', async () => {
  const queue = `/** @invariant boundedSequence(this.items, this.capacity) */
export class Queue {
  /**
   * @param {number} capacity
   * @requires validCapacity(capacity)
   */
  constructor(capacity) {
    /** @type {{ value: number }[]} */
    this.items = [];
    this.capacity = capacity;
  }
  /** @requires true
   * @ensures this.items.length === 0 */
  clear() { this.items.length = 0; }
}
`;
  for (const code of [
    '/** @param {Queue} q */\nexport function f(q) { q.items.pop(); }\n',
    '/** @param {{ value: number }[]} xs */\nexport function f(xs) { xs.shift(); }\n',
    '/** @param {{ value: number }} x */\nexport function f(x) { x.value = NaN; }\n',
    '/** @param {Queue} q */\nexport function f(q) { Array.prototype.push.call(q.items, { value: 1 }); }\n',
    '/** @param {Queue} q */\nexport function f(q) { const add = q.items.push.bind(q.items); add({ value: 1 }); }\n',
    '/** @template T\n * @param {T[]} xs\n * @param {T} x */\nexport function f(xs, x) { xs.push(x); }\n',
  ])
    expect(await check({ 'a.js': queue + code })).toMatchObject({
      verified: [],
      problems: [contains('Cannot use the invariant of Queue')],
    });
  const other =
    "export function f() { const xs = [{ value: 1 }]; xs.pop(); return xs; }\n/** @param {string[]} xs */\nexport function g(xs) { xs.push('a'); }\n" +
    '/** @param {Queue} q */\nexport function h(q) { return Array.prototype.slice.call(q.items, 1); }\n';
  expect(await check({ 'a.js': queue + other })).toMatchObject({
    verified: ['Queue.clear', 'Queue.constructor'],
    problems: [],
  });
});

test('project files without contracts still report unchecked calls across proof groups', async () => {
  const lib = '/** @requires n > 0\n * @ensures result > 0 */\nexport function positive(n: number) { return n; }';
  const caller = `import { positive } from './lib.js';
import { positive as other } from './other.js';
export function caller() { return positive(-1) + other(-2); }
export function local(positive: () => number) { return positive(); }
`;
  for (const extra of ['', one]) {
    const dir = project({ 'lib.ts': lib, 'other.ts': lib, 'caller.ts': caller + extra, 'caller.test.ts': caller });
    const { files, compilerOptions, skipped } = loadProject([], { project: dir });
    const report = await verify(files, { compilerOptions, contractsOnly: true, otherFiles: skipped });
    expect(report.diagnostics).toEqual([]);
    expect(report.verified).toHaveLength(extra ? 3 : 2);
    expect(report.uncheckedCalls).toMatchObject(
      ['positive', 'other'].map((name) => ({
        file: join(dir, 'caller.ts'),
        line: 3,
        name,
      })),
    );
  }
}, 60000);

test('a call that breaks a precondition is counted, and checked with all functions', async () => {
  const files = {
    'a.ts':
      '/** @requires x > 0n\n * @ensures result > 0n */\nexport function f(x: bigint): bigint { return x; }\n' +
      'export function g(): bigint { return f(0n); }\n',
    'b.ts': "import { f as h } from './a';\n" + one + 'export const k = [h(-1n)];\n',
  };
  expect(await check(files)).toEqual({
    verified: ['f', 'one'],
    problems: [],
    without: 1,
    calls: ['a.ts:4 f', 'b.ts:4 h'],
  });
  expect((await check(files, false)).problems).toContainEqual(contains('Precondition'));
  // A constructor has preconditions too.
  const account = `/** @invariant this.n >= 0 */
export class Account {
  n: number;
  /** @requires n >= 0 */
  constructor(n: number) { this.n = n; }
  /** @ensures result >= 0 */
  get(): number { return this.n; }
}
export const debt = (): Account => new Account(-1);
export class Debt extends Account { constructor() { super(-1); } }
`;
  // A subclass keeps the invariant of its base class, so its constructor is checked.
  expect(await check({ 'a.ts': account })).toMatchObject({
    problems: ['a.ts:10 Precondition failed calling Account.constructor'],
    calls: ['a.ts:9 Account', 'a.ts:10 super'],
  });
  // A function with a contract is a checked caller.
  const needed = files['a.ts'].replace('export function g', '/** @ensures true */\nexport function g');
  expect(await check({ 'a.ts': needed })).toMatchObject({ verified: ['f'], problems: [contains('Precondition')] });
}, 60000);

test('the code of a function with @trusted needs no other function', async () => {
  const trusted = (code: string) =>
    `/** @trusted\n * @ensures result === 1 */\nexport function far(): number { ${code} return 1; }\n` +
    '/** @ensures result === 1 */\nexport function f(): number { return far(); }\n';
  expect(await check({ 'a.ts': trusted('void broken();') + broken })).toEqual({
    verified: ['f'],
    problems: [],
    without: 1,
    calls: undefined,
  });
  // A wrong type in it can be one of its result.
  expect(await check({ 'a.ts': trusted('const s: string = 1; s;') })).toMatchObject({
    verified: [],
    problems: [contains('a.ts:3 TS2322'), contains('f uses code with a type error')],
  });
}, 60000);

test.each([
  ['a type error that stops the file from loading', 'let x = 1;\nlet x = 2;\n', 'b.ts:1 TS2451'],
  ['an import that cannot be found', "import './nothing';\n", 'b.ts:1 TS2882'],
  ['a suppression of the whole file', '// @ts-nocheck\n', 'b.ts:1 TypeScript diagnostic suppressions'],
  ['a missing reference', '/// <reference path="./nothing.d.ts" />\n', 'b.ts:1 TS6053'],
  ['a missing module', "import { nothing } from './nothing.js';\nexport const c = nothing;\n", 'b.ts:1 TS2307'],
  ['code that can replace any name', "export const c = (): number => eval('1');\n", 'b.ts:1 eval is unsupported'],
])(
  '%s names each function with a contract that it stops',
  async (_, start, found) => {
    const use = "import { b } from './b';\n/** @ensures result === 1 */\nexport const f = (): number => b();\n";
    const files = { 'a.ts': use + one + 'export function plain(): number { return 1; }\n', 'b.ts': start };
    files['b.ts'] += 'export const b = (): number => 1;\n';
    const { verified, problems } = await check(files);
    expect(verified).toEqual([]);
    expect(problems).toContainEqual(contains(found));
    const [place, message] = [found.slice(0, 6), found.slice(7)];
    for (const [line, name] of [
      [3, 'f'],
      [5, 'one'],
    ])
      expect(
        problems.filter((p) => p.startsWith(`a.ts:${line} ${name} is not checked. A problem in ${place} `)),
      ).toEqual([contains(message)]);
    expect(problems.join()).not.toMatch(/(plain|b) is not checked/);
  },
  60000,
);

test('one malformed clause gets a single diagnostic and leaves an independent proof intact', async () => {
  const bad = '/** @ensures result === */\nexport function bad(): number { return 1; }\n';
  const { verified, problems } = await check({ 'a.ts': one + bad });
  expect(verified).toEqual(['one']);
  expect(problems).toEqual([contains('a.ts:3 Expected one expression after @ensures')]);
}, 30000);

test('the evidence is that of a check of all functions', async () => {
  const dir = project({ 'a.ts': one + 'export function two(): number { return 2; }\n' });
  const { files, compilerOptions } = loadProject([], { project: dir });
  const { evidence } = await verifyWithEvidence(files, { compilerOptions, contractsOnly: true });
  const all = await verifyWithEvidence(files, { compilerOptions });
  expect(evidence).toEqual(all.evidence.filter(({ name }) => name === 'one'));
}, 30000);

test.each([
  ['has the computed member name [Symbol.iterator]', 'export class C {\n  [Symbol.iterator](): void {}'],
  ['has a static block', 'export class C {\n  static { console.log(); }'],
])(
  'a file counts if its only contracts are in a class that %s',
  async (reason, start) => {
    const end = '\n  /** @returns {number}\n   * @ensures result === 1 */\n  get(): number { return 2; }\n}\n';
    const line = start.startsWith('export') ? 1 : 2;
    const found = `b.ts:${line} Unsupported top-level class. Its contracts are not checked, because it ${reason}.`;
    const files = { 'a.ts': one, 'b.ts': start + end };
    for (const contractsOnly of [true, false])
      expect(await check(files, contractsOnly)).toMatchObject({ verified: ['one'], problems: [contains(found)] });
    // Without a contract, the class is left out.
    expect(await check({ 'a.ts': one, 'b.ts': (start + end).replace('@ensures', '') })).toMatchObject({ problems: [] });
  },
  60000,
);

test('a class with a static field that has a value is checked', async () => {
  const cls = (n: number) =>
    `export class C {\n  static n: number = 0;\n  /** @returns {number}\n   * @ensures result === 1 */\n  get(): number { return ${n}; }\n}\n`;
  for (const contractsOnly of [true, false]) {
    expect(await check({ 'a.ts': one, 'b.ts': cls(1) }, contractsOnly)).toMatchObject({
      verified: ['C.get', 'one'],
      problems: [],
    });
    expect(await check({ 'a.ts': one, 'b.ts': cls(2) }, contractsOnly)).toMatchObject({
      verified: ['one'],
      problems: [contains('Postcondition failed')],
    });
  }
}, 60000);

test('the report counts the contracts that depend on each type error', async () => {
  const cls = (name: string, body: string) => `export class ${name} {\n  size(): number { ${body} }\n}\n`;
  const files = {
    'low.ts': cls('Low', "return 'a';"),
    'high.ts': cls('High', 'return missing;'),
    'unused.ts': cls('Unused', "return 'a';"),
    'use.ts':
      "import { Low } from './low';\nimport { High } from './high';\nimport { Unused } from './unused';\n" +
      `${one}export const all = [Unused];\n` +
      '/** @ensures result === 1 */\nexport function first(x: number): number { new Low().size(); return 1; }\n' +
      '/** @ensures result === 1 */\nexport function second(x: number): number { new Low().size(); new High().size(); return 1; }\n',
  };
  // `second` depends on both errors.
  expect(await check(files)).toMatchObject({ verified: ['one'], errors: ['low.ts:2 2', 'high.ts:2 1'] });
  // Each error behind the global interface stops every contract.
  const hook =
    "import { Low } from './low';\nimport { High } from './high';\nexport const hook = 1;\n" +
    "declare global { interface Array<T> { a: ReturnType<Low['size']>; b: ReturnType<High['size']> } }\n";
  const use = "import { hook } from './hook';\nexport const h = hook;\n" + one;
  const stopped = await check({
    'low.ts': files['low.ts'],
    'high.ts': files['high.ts'],
    'hook.ts': hook,
    'use.ts': use,
  });
  expect(stopped).toMatchObject({ verified: [], errors: ['low.ts:2 1', 'high.ts:2 1'] });
  expect(stopped.problems).toHaveLength(1);
  expect((await check({ 'use.ts': one })).errors).toBeUndefined();
});

test('vsc check leaves functions without a contract out of a project, unless --all or a file asks for them', () => {
  const cwd = project({ 'a.ts': one + broken });
  const run = (...args: string[]) => {
    const { stdout, stderr, status } = spawnSync(
      process.execPath,
      [
        '--import',
        import.meta.resolve('tsx'),
        join(import.meta.dirname, '../packages/cli/src/cli.ts'),
        'check',
        ...args,
      ],
      { cwd, encoding: 'utf8' },
    );
    return { stdout, stderr, status };
  };
  const line = '1 function has no contract and was not checked (--all checks it too)';
  expect(run()).toMatchObject({ status: 0, stdout: contains(line), stderr: '' });
  expect(JSON.parse(run('--json').stdout)).toMatchObject({ verified: ['one'], withoutContract: 1 });
  for (const args of [['--all'], ['a.ts'], ['--require-postconditions']])
    expect(run(...args)).toMatchObject({ status: 1, stderr: contains('generator must yield') });
  expect(JSON.parse(run('--contracts-only', '--json', 'a.ts').stdout)).toMatchObject({
    verified: ['one'],
    withoutContract: 1,
  });
  for (const option of ['--all', '--isolated', '--require-postconditions']) {
    expect(run('--contracts-only', option, 'a.ts')).toMatchObject({ status: 2, stderr: contains('contracts-only') });
  }
  writeFileSync(join(cwd, 'a.ts'), broken);
  expect(run()).toMatchObject({ status: 2, stdout: '', stderr: contains('No file with contracts') });
  writeFileSync(
    join(cwd, 'a.ts'),
    one.replace('return 1;', 'return helper();') + 'function helper():number{return 2;}',
  );
  expect(run('--contracts-only', '*.ts')).toMatchObject({ status: 1, stderr: contains('Postcondition failed') });
}, 60000);

const other = (member: string, base = '') => `${small}export class Other ${base}{
  /** @ensures result === 1 */
  one(): number { return 1; }
  ${member}
}
`;

test.each([
  ['a static method', smallWith('static set(s: Small, k: number): void { s.n = k; }')],
  ['a method', smallWith('set(k: number): void { this.n = k; }')],
  ['an arrow function', smallWith('set = (k: number): void => { this.n = k; };')],
  ['a setter', smallWith('set all(k: number) { this.n = k; }')],
  ['a constructor', smallWith('constructor(k: number) { this.n = k; }')],
  ['a method of a subclass', other('set(k: number): void { this.n = k; }', 'extends Small ')],
  ['a method of another class', other('set(s: Small, k: number): void { s.n = k; }')],
  ['an arrow function of another class', other('set = (s: Small, k: number): void => { s.n = k; };')],
  ['a static method of another class', other('static set(s: Small, k: number): void { s.n = k; }')],
  ['an increment', smallWith('up(): void { this.n++; }')],
  ...['this.n += 1;', '(this.n) += 1;', 'this.n! += 1;', '(this.n as number) += 1;', '(this.n as any)++;'].map(
    (change): [string, string] => [change, smallWith(`up(): void { ${change} }`)],
  ),
  ['a parameter with another value', smallWith('set(k: uint8): void { k = k * 2; this.n = k; }')],
  ...[
    '({ k } = q);',
    '({ k = 999 } = q);',
    '({ a: { k } } = { a: q });',
    '[{ k }] = [q];',
    'for ({ k } of [q]) {}',
    'const f = () => { ({ k } = q); }; f();',
  ].map((change): [string, string] => [
    `a constructor with ${change}`,
    smallWith(`constructor(k: uint8, q: { k: number }) { ${change} this.n = k; }`),
  ]),
  ['a parameter with a wrong default', smallWith('set(k: uint8 = 300): void { this.n = k; }')],
  ['a wider type', smallWith('set(k: int): void { this.n = k; }').replace('uint8 }', 'uint8, int }')],
  [
    'a field with a wrong value',
    smallWith('m: uint8 = 0;\n  a(k: number): void { this.m = k; }\n  b(): void { this.n = this.m; }'),
  ],
  [
    'a field with a wrong value, through a third one',
    smallWith(`a: uint8 = 0;
  b: uint8 = 0;
  c: uint8 = 0;
  /** @ensures result <= 255 */
  other(): number { return this.c; }
  set(k: number): void { this.b = this.a; this.a = this.b; this.a = k; this.c = this.a; this.n = this.b; }`),
  ],
])(
  'a field cannot get a number outside the range of its type in %s without a contract',
  async (_, code) => {
    const { verified, problems } = await check({ 'a.ts': code });
    expect(verified).not.toContain('Small.get');
    expect(problems).toContainEqual(contains('can break the range of its type'));
  },
  60000,
);

test.each([
  ['a constant', 'set(): void { this.n = 255; }'],
  ['a constant in a place with a cast', 'set(): void { (this.n as number) = 255; (this.n) ||= 5; }'],
  ['a parameter of the type', 'set(k: uint8, b: boolean): void { this.n = b ? k : 9; }'],
  [
    'a parameter that a pattern only names or reads',
    'set(k: uint8, m: number, q: { k?: number; m?: number }): void { ({ k: m } = q as { k: number }); ({ m = k } = q); this.n = k; }',
  ],
  ['the field of another object', 'copy(s: Small): void { const n = this.n; this.n = s.n; s.n = n; }'],
  ['a constant variable', 'copy(s: Small): void { const k = s.n || 5; this.n = k; }'],
  ['fields that depend on each other', 'm: uint8 = 0;\n  swap(s: Small): void { this.m = s.n; this.n = this.m; }'],
  ['a method with a contract', '/** @requires this.n < 255\n   * @ensures true */\n  up(): void { this.n++; }'],
])(
  'a field can get a number in the range of its type: %s',
  async (_, member) => {
    expect((await check({ 'a.ts': smallWith(member) })).verified).toContain('Small.get');
  },
  60000,
);

test('a copy from one subclass is no proof of a copy from the base class', async () => {
  const code = (value: string) => `${small}export class A extends Small {}
export class B extends Small {}
export class Top {
  m: uint8 = 0;
  /** @ensures result <= 255 */
  get(): number { return this.m; }
  fromA(a: A): void { this.m = a.n; }
  from(s: Small): void { this.m = s.n; }
}
export function set(b: B, x: number): void { ${value} }
`;
  expect((await check({ 'a.ts': code('void b.n;') })).verified).toContain('Top.get');
  expect(await check({ 'a.ts': code('b.n = x;') })).toMatchObject({
    verified: [],
    problems: [contains('Field n is changed in line 16'), contains('Field m is changed in line 14')],
  });
}, 60000);

test('an integer field can get the length of an array, but no sum with any number', async () => {
  // As the pool of PixiJS.
  const pool = (add: string) => `import type { NonNegativeInteger } from '@verifyscript/core';
export class Pool {
  private _count: NonNegativeInteger = 0;
  /** @ensures Number.isInteger(result) */
  get totalSize(): number { return this._count; }
  ${add}
}
`;
  const verified = ['Pool.get.totalSize'];
  expect(await check({ 'a.ts': pool('fill(items: string[]): void { this._count = items.length; }') })).toMatchObject({
    verified,
    problems: [],
  });
  const files = { 'a.ts': pool('prepopulate(total: number): void { this._count += total; }') };
  for (const contractsOnly of [true, false])
    expect(await check(files, contractsOnly)).toMatchObject({
      verified: [],
      problems: [contains('Field _count is changed in line 6 of a.ts by code that is not checked')],
    });
  expect((await check({ 'a.ts': pool('fill(items: any): void { this._count = items.length; }') })).verified).toEqual(
    [],
  );
}, 60000);

test.each([
  ['bad(): string { return null; }', 'this.bad()', 'TS2322'],
  ['name: string;', 'this.name', 'TS2564'],
])('an independent method does not depend on %s', async (member, use, code) => {
  const source = (result: string) => `export class A {
    n = 1;
    /** @ensures result === 1 */
    one(): number { return ${result}; }
    ${member}
  }`;
  expect(await check({ 'a.ts': source('1') })).toMatchObject({ verified: ['A.one'], problems: [] });
  const dependent = await check({ 'a.ts': source(use + '.length') });
  expect(dependent.verified).toEqual([]);
  expect(dependent.problems).toContainEqual(contains(code));
  const wrong = await check({ 'a.ts': source('2') });
  expect(wrong.problems).toContainEqual(contains('Postcondition failed'));
});

test('external readers still depend on the class type and its uninitialized fields', async () => {
  const report = await check({
    'a.ts': `export class A {
    name: string;
    /** @ensures result === 1 */
    one(): number { return 1; }
  }
  /** @ensures result >= 0 */
  export function size(a: A): number { return a.name.length; }`,
  });
  expect(report.verified).toEqual(['A.one']);
  expect(report.problems).toContainEqual(contains('TS2564'));
});

test('names both contracts when a shared type cannot be checked', async () => {
  const files = {
    'types.ts': 'export interface Box { value: Missing }',
    'a.ts':
      `import type { Box } from './types';
/** @ensures result > 0 */
export function first(b: Box): number { return b.value; }
/** @ensures result > 0 */
export const second = (b: Box): number => b.value;
export function withoutContract(b: Box): number { return b.value; }
` + one,
  };
  for (const contractsOnly of [true, false])
    expect(await check(files, contractsOnly)).toMatchObject({
      verified: ['one'],
      problems: [contains('types.ts:1 TS2304')],
      affected: ['a.ts:3 first', 'a.ts:5 second'],
    });
  expect(await check({ ...files, 'types.ts': 'export interface Box { value: 1 }' })).toMatchObject({
    verified: ['first', 'one', 'second'],
    problems: [],
  });
});

test('names a contract that uses the type of a rejected helper', async () => {
  const files = {
    'helper.ts': 'export function helper(n: Missing): number { return n; }',
    'a.ts':
      `import type { helper } from './helper';
/** @ensures result === 1 */
export function use(n: ReturnType<typeof helper>): number { return 1; }
` + one,
  };
  expect(await check(files)).toMatchObject({
    verified: ['one'],
    problems: [contains('helper.ts:1 TS2304')],
    affected: ['a.ts:3 use'],
  });
  expect(await check({ ...files, 'helper.ts': files['helper.ts'].replace('Missing', 'number') })).toMatchObject({
    verified: ['one', 'use'],
    problems: [],
  });
});

test.each([
  [
    'a prototype used as receiver',
    'Object.assign(Box.prototype, { n: VALUE });\nexport const f = () => Box.prototype.read();',
  ],
  [
    'a callback',
    'function v(): number { return VALUE; }\nfunction put(s: Box, f: () => number) { s.n = f(); }\nexport function fill(s: Box) { put(s, v); }',
  ],
  [
    'an override',
    'class A { get(): number { return 1; } }\nclass B extends A { override get(): number { return VALUE; } }\nfunction put(s: Box, a: A) { s.n = a.get(); }\nexport function fill(s: Box) { put(s, new B()); }',
  ],
  [
    'a field initializer',
    'class K { x = v(); }\nfunction v(): number { return VALUE; }\nexport function set(s: Box) { s.n = (new K() ?? null).x; }',
  ],
  ['a cast of the receiver', 'export function set(s: Box) { (s as any).n = VALUE; }'],
  ['a cast of the value', 'export function set(s: Box) { s.n = VALUE as unknown as number; }'],
  ['a dictionary', 'export function set(s: Box, patch: Record<string, TYPE>) { Object.assign(s, patch); }'],
  ['entries', 'export function set(s: Box) { Object.assign(s, Object.fromEntries([["n", VALUE]])); }'],
  [
    'an object argument',
    'function put(s: Box, o: { n: number }) { s.n = o.n; }\nexport function set(s: Box) { const o = { n: VALUE }; put(s, o); }',
  ],
  [
    'two interfaces',
    'function put(p: { n: number | null; e?: string }) { p.n = VALUE; }\nexport function set(s: Box) { const p: { n: number | null } = s; put(p); }',
  ],
])('checks a field changed through %s', async (_, code) => {
  const source = (valid: boolean) => `export class Box {
  n = 1;
  e = 1;
  /** @ensures result <= 0 || result > 0 || result !== result */
  read(): number { return this.n; }
}
${code.replace('VALUE', valid ? '1' : 'null').replace('TYPE', valid ? 'number' : 'string')}
`;
  expect((await check({ 'a.ts': source(false) })).verified).not.toContain('Box.read');
  // Without null checks, the project has no type error here that could stop the class first.
  const wrong = await check({ 'a.ts': source(false) }, true, { strictNullChecks: false });
  expect(wrong.verified).not.toContain('Box.read');
  expect(wrong.problems).toContainEqual(contains('Field n is given a value of another type'));
  expect((await check({ 'a.ts': source(true) })).verified).toEqual(['Box.read']);
});

test('a function reading an interface sees a wrong store through the same interface', async () => {
  const source = (value: string) => `interface P { n: number }
export function put(p: P) { p.n = ${value}; }
/** @ensures result <= 0 || result > 0 || result !== result */
export function read(p: P): number { return p.n; }`;
  expect((await check({ 'a.ts': source('null') })).problems).toContainEqual(contains('Field n is given a value'));
  expect((await check({ 'a.ts': source('2') })).verified).toEqual(['read']);
});

test('a function reading a class field needs the range to hold at stores', async () => {
  const source = (value: number) => `import type { uint8 } from '@verifyscript/core';
export class Byte { n: uint8 = 1; }
export function put(p: Byte) { p.n = ${value}; }
/** @ensures result <= 255 */
export function read(p: Byte): number { return p.n; }`;
  expect((await check({ 'a.ts': source(300) })).problems).toContainEqual(contains('can break the range'));
  expect((await check({ 'a.ts': source(1) })).verified).toEqual(['read']);
});

test.each([
  ["for (const k of ['e']) s[k] = null;", true],
  ["for (const k of ['e','n']) s[k] = null;", false],
  ["for (let k of ['e']) { k = 'n'; s[k] = null; }", false],
  ['const p: Record<string, null> = { e: null }; Object.assign(s, p);', true],
  ['const p: Record<string, null> = { n: null }; Object.assign(s, p);', false],
  ['const p: Record<string, null> = { e: null }; p.n = null; Object.assign(s, p);', false],
  ['const p: Record<string, null> = { ...{ n: null } }; Object.assign(s, p);', false],
])('checks the possible keys of a dictionary write in %s', async (body, valid) => {
  const text = `export class Box {
  n = 1;
  /** @ensures result <= 0 || result > 0 || result !== result */
  read(): number { return this.n; }
}
export function change(s: Box) { ${body} }`;
  const result = await check({ 'a.ts': text });
  expect(result.verified, JSON.stringify(result.problems)).toEqual(valid ? ['Box.read'] : []);
  if (!valid) expect(result.problems).toContainEqual(contains('Field n is given a value'));
});

test.each([true, false])(
  'a numeric field is independent of the same name on the other side of the class (static %s)',
  async (isStatic) => {
    const source = (value: number) => `import type { uint8 } from '@verifyscript/core';
export class Byte {
  ${isStatic ? 'static ' : ''}n: uint8 = ${value};
  ${isStatic ? '' : 'static '}n: number = 300;
}
type Same<T> = { [K in keyof T]: T[K] };
/** @ensures result <= 255 */
export function read(p: Same<${isStatic ? 'typeof ' : ''}Byte>): number { return p.n; }`;
    expect((await check({ 'a.ts': source(300) })).problems).toContainEqual(contains('can break the range'));
    expect((await check({ 'a.ts': source(1) })).verified).toEqual(['read']);
  },
);

test.each(['name: string;', 'bad(): string { return null; }'])(
  'only a reader of a field typed by a class with %s depends on it',
  async (member) => {
    const run = (result: string) =>
      check({
        'a.ts': `export class A { ${member} }`,
        'b.ts': `import { A } from './a.js';
    export class B {
      other: A | undefined;
      /** @ensures result === 1 */
      one(): number { return ${result}; }
    }`,
      });
    expect(await run('1')).toMatchObject({ verified: ['B.one'], problems: [] });
    const field = member.startsWith('name') ? 'name' : 'bad()';
    const reader = await run('this.other ? this.other.' + field + '.length : 1');
    expect(reader.verified).toEqual([]);
    expect(reader.problems).toContainEqual(contains(member.startsWith('name') ? 'TS2564' : 'TS2322'));
  },
);
test.each([
  'bad(): string { const value: string = null; return value; }',
  'bad(flag = true): string { return flag ? "ok" : null; }',
])('a wrong value confined to %s leaves independent proofs intact', async (member) => {
  const run = (value: string) =>
    check({
      'a.ts': `export class A {
    ${member}
    /** @ensures result === 1 */
    one(): number { return ${value}; }
  }`,
    });
  expect(await run('1')).toMatchObject({ verified: ['A.one'], problems: [] });
  expect((await run('this.bad().length')).problems).toContainEqual(contains('TS2322'));
});
test('PixiJS methods independent of a mismatched observer or a destroyed buffer', async () => {
  const source = `interface Observer<T> { _onUpdate: (point?: T) => void }
export class Transform {
  observer: Observer<Transform>;
  _rotation: number = 0;
  constructor({ observer }: { observer: { _onUpdate: (transform: Transform) => void } }) {
    this.observer = observer;
  }
  update(): void { this.observer?._onUpdate(this); }
  /** @ensures Object.is(result, this._rotation) */
  get rotation(): number { return this._rotation; }
}
export class UboBatch {
  data: Float32Array = new Float32Array(32);
  index: number = 0;
  destroy(): void { this.data = null; }
  size(): number { return this.data.length; }
  /** @ensures start: this.index === 0 */
  clear(): void { this.index = 0; }
}
class Buffer {
  data: Float32Array;
  constructor(options: { data: Float32Array }) { this.data = options.data; }
}
export function upload(batch: UboBatch, sync: (data: Float32Array) => void): void {
  const buffer = new Buffer({ data: batch.data });
  sync(buffer.data);
}`;
  // The setting of PixiJS. With null checks, the errors here give fields a wrong value that other code passes on.
  const report = await check({ 'pixi.ts': source }, true, { strictNullChecks: false });
  expect(report.problems).toEqual([]);
  expect(report.verified).toEqual(['Transform.get.rotation', 'UboBatch.clear']);
});

test.each([
  '  /** @ensures Object.is(result, this.index) */\n  get value(): number { return this.index; }',
  '  /** @ensures this.index === 0 */\n  clear(): void { this.index = 0; }',
])('a type error on the same field still blocks %s', async (member) => {
  const code = `export class Batch {
    index: number = 0;
    destroy(): void { this.index = null; }
${member}
  }`;
  const report = await check({ 'batch.ts': code });
  expect(report.verified).toEqual([]);
  expect(report.problems).toContainEqual(contains('TS2322'));
});

test('a reader outside the class depends on a rejected store even if a reset verifies', async () => {
  const code = `export class Batch {
    index: number = 0;
    data: string = "";
    destroy(): void { this.data = null; }
    /** @ensures this.index === 0 */
    clear(): void { this.index = 0; }
  }
  /** @ensures result >= 0 */
  export function read(batch: Batch): number { return batch.data.length; }`;
  const report = await check({ 'batch.ts': code });
  expect(report.verified).toEqual(['Batch.clear']);
  expect(report.problems).toContainEqual(contains('TS2322'));
});

test('a getter that a file without contracts stores is no data field', async () => {
  const stored = (literal: string) => ({
    'a.ts': `type Size = { width: number };
export class Box {
  size: Size = { width: 1 };
  /** @ensures result === true */
  same(): boolean { return Object.is(this.size.width, this.size.width); }
}
`,
    'main.ts': `import { Box } from './a';\nconst box = new Box();\nbox.size = ${literal};\nbox.same();\n`,
  });
  const run = async (literal: string) => {
    const { files, skipped, compilerOptions } = loadProject([], { project: project(stored(literal)) });
    return verify(files, { compilerOptions, contractsOnly: true, otherFiles: skipped });
  };
  const getter = await run("Object.freeze({ get width() { return Math.random(); }, unit: 'px' })");
  expect(getter.verified).toEqual([]);
  expect(getter.diagnostics.map((d) => d.message)).toEqual([contains('Field size.width can be a getter or a setter')]);
  expect((await run("Object.freeze({ width: 2, unit: 'px' })")).verified).toEqual(['Box.same']);
});
