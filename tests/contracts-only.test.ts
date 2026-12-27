import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { loadProject } from '../packages/core/src/project.js';
import { verify, verifyWithEvidence } from '../packages/core/src/verify.js';

const root = mkdtempSync(join(tmpdir(), 'rattlescript-contracts-only-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let id = 0;

function project(files: Record<string, string>) {
  const dir = join(root, String(++id));
  mkdirSync(dir);
  const compilerOptions = { target: 'es2022', module: 'esnext', moduleResolution: 'bundler', allowJs: true, types: [] };
  writeFileSync(join(dir, 'tsconfig.json'), JSON.stringify({ compilerOptions, include: ['*'] }));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return dir;
}

async function check(files: Record<string, string>, contractsOnly = true) {
  const dir = project(files);
  const { files: paths, compilerOptions } = loadProject([], { project: dir });
  const report = await verify(paths, { compilerOptions, contractsOnly });
  return {
    verified: report.verified.toSorted(),
    problems: report.diagnostics.map((d) => `${d.file.slice(dir.length + 1)}:${d.line} ${d.message}`),
    without: report.withoutContract,
    calls: report.uncheckedCalls?.map((c) => `${c.file.slice(dir.length + 1)}:${c.line} ${c.name}`),
  };
}

const contains = (text: string) => expect.stringContaining(text);
const one = '/** @ensures result === 1 */\nexport function one(): number { return 1; }\n';
// Not supported, so a check of it reports a problem.
const broken = 'export function* broken(): Generator<number> { yield 1; }\n';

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
  expect(all).toEqual({ verified: ['one'], problems: [contains('generator function')], without: undefined });
}, 60000);

test('a file in which no function has a contract is fine beside others, but not alone', async () => {
  const body =
    "import type { int } from '@rattlescript/core';\nexport const f = () => { const x: int = 1; return x; };\n";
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
const small = `import type { uint8 } from '@rattlescript/core';
export class Small {
  n: uint8 = 0;
  /** @ensures result <= 255 */
  get(): number { return this.n; }
}
`;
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
    'variable that can change',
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
  expect(await check({ 'a.ts': account })).toMatchObject({ problems: [], calls: ['a.ts:9 Account', 'a.ts:10 super'] });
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

test('a function that a problem of its own stops gets no second message', async () => {
  const bad = '/** @ensures result === */\nexport function bad(): number { return 1; }\n';
  const { problems } = await check({ 'a.ts': one + bad });
  expect(problems).toEqual([contains('a.ts:3 Expected'), contains('a.ts:2 one is not checked. A problem in a.ts:3 ')]);
}, 30000);

test('the evidence is that of a check of all functions', async () => {
  const dir = project({ 'a.ts': one + 'export function two(): number { return 2; }\n' });
  const { files, compilerOptions } = loadProject([], { project: dir });
  const { evidence } = await verifyWithEvidence(files, { compilerOptions, contractsOnly: true });
  const all = await verifyWithEvidence(files, { compilerOptions });
  expect(evidence).toEqual(all.evidence.filter(({ name }) => name === 'one'));
}, 30000);

test.each([
  ['extends another class', 'class B {}\nexport class C extends B {'],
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

test('a global variable stops only the functions that use it', async () => {
  const shape = "export class Shape {\n  size(): number {\n    return 'a';\n  }\n}\n";
  const hook = (code: string) =>
    `import { Shape } from './shape';\nexport const s = Shape;\ndeclare global { ${code} }\n`;
  const use =
    "import { s } from './hook';\nexport const shape = () => s;\n" +
    '/** @ensures result === 1 */\nexport function use(hook: typeof HOOK): number { return 1; }\n';
  const verified = async (code: string) =>
    (await check({ 'a.ts': one, 'b.ts': use, 'shape.ts': shape, 'hook.ts': hook(code) })).verified;
  // Its type is known, so naming it is fine. The value of a class with an error is not.
  expect(await verified('var HOOK: undefined | ((shape: Shape) => void)')).toEqual(['one', 'use']);
  expect(await verified('var HOOK: typeof s')).toEqual(['one']);
  expect(await verified("var HOOK: number; interface Array<T> { shape: ReturnType<Shape['size']> & Missing }")).toEqual(
    [],
  );
  // An error in the block itself can be about a built-in.
  expect(await verified('var HOOK: Missing')).toEqual([]);
}, 60000);

test.each([
  ['a variable', 'var HOOK: Size;', 'typeof HOOK'],
  ['a property of globalThis', 'var HOOK: Size;', "(typeof globalThis)['HOOK']"],
  ['a constant', 'const HOOK: Size;', 'typeof HOOK'],
  ['a function', 'function hook(): Size;', 'ReturnType<typeof hook>'],
  ['a namespace', 'namespace NS { var HOOK: Size; }', 'typeof NS.HOOK'],
  ['a class', 'class Hook { size: Size; }', "Hook['size']"],
  ['an alias of a variable', 'var HOOK: Size; type Hook = typeof HOOK;', 'Hook'],
  ['an alias in another file', 'var HOOK: Size;', "import('./other').Hook"],
  ['an inferred type in another file', 'var HOOK: Size;', "typeof import('./other').hook"],
  ['another block', 'var HOOK: Size;', 'typeof OTHER'],
  ['an interface', 'interface Array<T> { size: Size; }', "number[]['size']"],
  [
    'an interface with the type of a variable',
    'var HOOK: Size; interface Array<T> { size: typeof HOOK }',
    "number[]['size']",
  ],
])(
  'code that gets a wrong type from the global scope through %s is refused',
  async (_, block, type) => {
    // The project loads a file only if another one imports it.
    const files = (size: string) => ({
      'shape.ts': `export class Shape {\n  ${size}\n}\n`,
      'hook.ts': `import { Shape } from './shape';\nexport const one = 1;\ndeclare global {\n  ${block.replaceAll('Size;', "ReturnType<Shape['size']>;")}\n}\n`,
      'other.ts': /OTHER|other/.test(type)
        ? 'export const two = 2;\ndeclare global {\n  var OTHER: typeof HOOK;\n}\nexport type Hook = typeof HOOK;\nexport const hook = HOOK;\n'
        : 'export const two = 2;\n',
      'use.ts': `import { one } from './hook';\nimport { two } from './other';\nexport const sum = () => one + two;\n/** @ensures result === 1 */\nexport function use(size: ${type}): number { return 1; }\n`,
    });
    expect(await check(files('size(): number { return 1; }'))).toMatchObject({ verified: ['use'], problems: [] });
    for (const size of [
      "size(): number { return 'a'; }",
      'size() { return missing; }',
      'size(): Missing { return 1; }',
    ])
      expect((await check(files(size))).verified).toEqual([]);
  },
  60000,
);

const globalFiles = (size: string, block: string, pre: string, parameter: string, ambient = 'export {};') => ({
  'shape.ts': `export class Shape {\n  ${size}\n}\n`,
  'hook.ts': `import { Shape } from './shape';\nexport const one = 1;\ndeclare global {\n  ${block}\n}\n`,
  'ambient.d.ts': `${ambient}\n`,
  'other.ts': "import './hook';\nexport type Other = (typeof globalThis)[`HOO${'K'}`];\n",
  'use.ts': `import { one } from './hook';\n${pre}\nexport const sum = () => one;\n/** @ensures typeof result === 'number' */\nexport function use(x: ${parameter}): number { return x; }\n`,
});
const hookSize = "var HOOK: ReturnType<Shape['size']>;";

test.each([
  ['a key behind an alias', '(typeof globalThis)[K]', "type K = 'HOOK';"],
  ['a template as the key', "(typeof globalThis)[`HOO${'K'}`]", ''],
  ['a filtered key', '(typeof globalThis)[Extract<keyof typeof globalThis, `HOO${string}`>]', ''],
  ['a generic key', "At<'HOOK'>", 'type At<K extends keyof typeof globalThis> = (typeof globalThis)[K];'],
  ['a mapped type', "{ [K in 'HOOK']: (typeof globalThis)[K] }['HOOK']", ''],
  ['an inferred type', 'G', 'type G = typeof globalThis extends { HOOK: infer X } ? X : never;'],
  ['a generic type', 'At<typeof globalThis>', "type At<X extends { HOOK: unknown }> = X['HOOK'];"],
  [
    'a generic function',
    'typeof v',
    'function pick<X>(g: { HOOK: X }): X { return g.HOOK; }\nexport const v = pick(globalThis);',
  ],
  ['a spread', "(typeof v)['HOOK']", 'const v = { ...globalThis };'],
  ['the rest of a pattern', "(typeof v)['HOOK']", 'const { one: _, ...v } = { one, ...globalThis };'],
  ['window', 'G', 'type G = typeof window extends { HOOK: infer X } ? X : never;'],
  ['window.window', "(typeof w)[`HOO${'K'}`]", 'const w = window.window;'],
  ['self', "(typeof self)[`HOO${'K'}`]", ''],
  [
    'the window of a document',
    'G',
    "type G = NonNullable<Document['defaultView']> extends { HOOK: infer X } ? X : never;",
  ],
  ['a template key of the window of a document', "NonNullable<Document['defaultView']>[`HOO${'K'}`]", ''],
  [
    'an inferred window',
    'G',
    "type W<T> = T extends { defaultView: infer X } ? NonNullable<X> : never;\ntype G = W<Document> extends infer X extends object ? X[`HOO${'K'}` & keyof X] : never;",
  ],
  [
    'every member of a document',
    'View[Extract<keyof View, `HOO${string}`>]',
    'type View = Extract<Document[keyof Document], Window>;',
  ],
  [
    'every member of an element and of its document',
    "At<Extract<At<HTMLElement>, Document>>[`HOO${'K'}`]",
    'type At<T> = Extract<T[keyof T], Window | Document>;',
  ],
  [
    'an interface that extends the one of a document',
    "Extract<Own[keyof Own], Window>[`HOO${'K'}`]",
    'interface Own extends Document { own: number }',
  ],
  [
    'a mapped type of a document',
    'G',
    "type M = { [K in keyof Document as `x${K}`]: Document[K] };\ntype G = NonNullable<M[`xdefault${'View'}`]>[`HOO${'K'}`];",
  ],
  [
    'an inferred member with a computed name',
    'G',
    "type G = Document extends Record<`default${'View'}`, infer X> ? NonNullable<X>[`HOO${'K'}` & keyof NonNullable<X>] : never;",
  ],
  [
    'the keys of a constant',
    'View[keyof typeof keys]',
    'const keys = { HOOK: 1 };\ntype View = Extract<Document[keyof Document], Window>;',
  ],
  [
    'the values of a copied document',
    'typeof v',
    "const w = Object.values({ ...document }).find((x) => x instanceof Window)!;\nconst v = w[`HOO${'K'}` as const];",
  ],
  ['an alias in another file', 'Other', "import type { Other } from './other';"],
  [
    'an interface',
    "number[]['hook']",
    '',
    `${hookSize} interface Array<T> { hook: (typeof globalThis)[\`HOO\${'K'}\`]; }`,
  ],
  [
    'an inferred type in an interface',
    "number[]['hook']",
    '',
    `${hookSize} type G = typeof globalThis extends { HOOK: infer X } ? X : never; interface Array<T> { hook: G; }`,
  ],
  [
    'a declaration file',
    'typeof OTHER',
    '',
    hookSize,
    'declare var OTHER: typeof globalThis extends { HOOK: infer X } ? X : never;',
  ],
  [
    'a variable of a declaration file',
    "(typeof globalThis)[`HOO${'K'}`]",
    '',
    'var OTHER: number;',
    "declare var HOOK: ReturnType<import('./shape').Shape['size']>;",
  ],
])(
  'code that gets the type of a global variable without its name through %s is refused',
  async (_, parameter, pre, block = hookSize, ambient?: string) => {
    const files = (size: string) => globalFiles(size, block, pre, parameter, ambient);
    expect(await check(files('size(): number { return 1; }'))).toMatchObject({ verified: ['use'], problems: [] });
    for (const size of ["size(): number { return 'a'; }", 'size() { return missing; }'])
      expect((await check(files(size))).verified).toEqual([]);
  },
  60000,
);

test.each([
  ['globalThis', 'typeof v', 'const v = globalThis.OTHER;'],
  ['window', 'typeof v', 'const v = window.OTHER;'],
  ['a pattern', 'typeof v', 'const { OTHER: v } = globalThis;'],
  ['a type', 'typeof globalThis.OTHER', ''],
  ['a built-in', 'typeof v', 'const v = window.innerWidth;'],
  ['the keys of its own type', 'Own[keyof Own]', 'interface Own { a: number; b: number }'],
  ['an array', 'typeof v', 'const xs = [1, 2];\nconst v = xs[0]!;'],
  ['a record', 'typeof v', 'const r: Record<string, number> = {};\nconst k = String(1);\nconst v = r[k]!;'],
])(
  'code that reads another global variable through %s stays verified',
  async (_, parameter, pre) => {
    const files = globalFiles("size(): number { return 'a'; }", hookSize, pre, parameter, 'declare var OTHER: number;');
    expect((await check(files)).verified).toEqual(['use']);
  },
  60000,
);

test('rts check leaves functions without a contract out of a project, unless --all or a file asks for them', () => {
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
    expect(run(...args)).toMatchObject({ status: 1, stderr: contains('generator function') });
  writeFileSync(join(cwd, 'a.ts'), broken);
  expect(run()).toMatchObject({ status: 2, stdout: '', stderr: contains('No file with contracts') });
}, 60000);
