import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import ts from 'typescript';
import { afterAll, expect, test } from 'vitest';
import { verify, type Options } from '../packages/core/src/verify.js';

const root = mkdtempSync(join(tmpdir(), 'verifyscript-suppressions-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

let count = 0;
/** Verified names, and `file:line name` for each hidden error. Any other message is kept as it is. */
async function check(
  files: Record<string, string>,
  options: Options | ((dir: string) => Options) = {},
  names = Object.keys(files),
) {
  const dir = join(root, String(count++));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  const report = await verify(
    names.map((name) => join(dir, name)),
    typeof options === 'function' ? options(dir) : options,
  );
  const hidden =
    /^TypeScript diagnostic suppressions are unsupported in (?:code that )?(\S+?)(?: uses)?\. Fix the error and remove this comment$/;
  return {
    verified: report.verified.toSorted(),
    problems: report.diagnostics.map(
      (d) => `${d.file.slice(dir.length + 1)}:${d.line} ${hidden.exec(d.message)?.[1] ?? d.message}`,
    ),
  };
}

const same = '/** @ensures result === a */\nexport function same(a: string): string { return a; }\n';
const one = '/** @ensures result === 1 */\nexport function one(): number { return 1; }\n';

test('a suppression comment rejects only the function that it belongs to', async () => {
  const other = '// @ts-ignore\nexport const other = (a: number): number => a;\n';
  expect(await check({ 'a.ts': same + other })).toEqual({ verified: ['same'], problems: ['a.ts:3 other'] });
  const inside = "export function bad(): number {\n  // @ts-ignore\n  return 'x';\n}\n";
  expect(await check({ 'a.ts': same + inside })).toEqual({ verified: ['same'], problems: ['a.ts:4 bad'] });
  const expected = "export function bad(): number {\n  /* @ts-expect-error */\n\n  // why\n  return 'x';\n}\n";
  expect(await check({ 'a.ts': same + expected })).toEqual({ verified: ['same'], problems: ['a.ts:4 bad'] });
  // The comment points at the source, also when contracts are added before it.
  const contract = "/** @ensures result === 1 */\nexport function bad(): number {\n  // @ts-ignore\n  return 'x';\n}\n";
  expect(await check({ 'a.ts': contract + same })).toEqual({ verified: ['same'], problems: ['a.ts:3 bad'] });
});

test('a function that uses suppressed code is rejected, through any chain of names', async () => {
  const cases: [string, string, string[]][] = [
    ['a call', "// @ts-ignore\nfunction g(): number { return 'x'; }\nfunction f(): number { return g(); }", ['g', 'f']],
    ['a constant', "// @ts-ignore\nconst N: number = 'abc';\nfunction f(): number { return N; }", ['f']],
    [
      'a type',
      '// @ts-ignore\ninterface P extends Missing { readonly x: number }\nfunction f(p: P): number { return p.x; }',
      ['P', 'f'],
    ],
    [
      'an inferred type',
      "// @ts-ignore\nfunction g(): number { return 'x'; }\nconst h = () => g();\nfunction f(): number { return h(); }",
      ['g', 'h', 'f'],
    ],
    [
      'a type of a type',
      "// @ts-ignore\nconst N: number = 'abc';\ntype T = typeof N;\ninterface P { readonly x: T }\nfunction f(p: P): number { return p.x; }",
      ['f'],
    ],
  ];
  for (const [name, code, rejected] of cases) {
    const { verified, problems } = await check({ 'a.ts': same + code });
    expect(verified, name).toEqual(['same']);
    for (const fn of rejected.filter((r) => r !== 'P')) expect(problems, name).toContain('a.ts:3 ' + fn);
  }
});

test('imports carry a hidden error, but only for the names that have one', async () => {
  const lib = "// @ts-expect-error\nexport function g(): number { return 'x'; }\n" + one;
  const use = (name: string) =>
    `import { ${name} } from './lib.js';\n/** @ensures result === 1 */\nexport function f(): number { return ${name}(); }\n`;
  expect(await check({ 'a.ts': use('one'), 'lib.ts': lib }, {}, ['a.ts'])).toEqual({
    verified: ['f', 'one'],
    problems: ['lib.ts:1 g'],
  });
  expect(await check({ 'a.ts': use('g') + same, 'lib.ts': lib }, {}, ['a.ts'])).toEqual({
    verified: ['one', 'same'],
    problems: expect.arrayContaining(['lib.ts:1 g', 'lib.ts:1 f']),
  });
  const star = await check({
    'a.ts': "import * as m from './b.js';\nexport function f(): number { return m.g(); }\n" + same,
    'b.ts': "export { g } from './lib.js';\n",
    'lib.ts': lib,
  });
  expect(star.verified).toEqual(['one', 'same']);
  expect(star.problems).toContain('lib.ts:1 f');
  // A type that is only imported as a type.
  const typed = await check({
    'a.ts': "export function f(x: import('./t.js').T): number { return x; }\n" + same,
    't.ts': "// @ts-ignore\nconst N: number = 'abc';\nexport type T = typeof N;\n",
  });
  expect(typed.verified).toEqual(['same']);
  expect(typed.problems).toContain('t.ts:1 f');
});

test('code that runs when the module loads must not depend on a hidden error', async () => {
  // `A * 2` throws a TypeError, so the module never loads.
  const load = '// @ts-ignore\nconst A: number = 1n;\nconst B = A * 2;\n';
  expect(await check({ 'a.ts': same + load })).toEqual({ verified: [], problems: ['a.ts:3 B'] });
  expect((await check({ 'a.ts': same + '// @ts-ignore\nconst A: number = 1n * 2;\n' })).verified).toEqual([]);
  expect((await check({ 'a.ts': same + '// @ts-ignore\nsame = (() => 1) as any;\n' })).verified).toEqual([]);
  const missing = "// @ts-ignore\nimport { nope } from './b.js';\n";
  expect((await check({ 'a.ts': missing + same, 'b.ts': one })).verified).toEqual([]);
  const folder = "// @ts-ignore\nimport { nope } from '.';\n";
  expect((await check({ 'a.ts': folder + same, 'index.ts': one })).verified).toEqual([]);
  const exported = "// @ts-ignore\nexport { nope } from './b.js';\n";
  expect((await check({ 'a.ts': exported + same, 'b.ts': one })).verified).toEqual([]);
});

test('a hidden line can replace a function', async () => {
  const replace = (target: string) => `export function evil(): void {\n  // @ts-ignore\n  ${target};\n}\n`;
  for (const target of ['one = (() => 2) as any', '[one] = [() => 2] as any', '({ one } = { one: () => 2 } as any)']) {
    const { verified, problems } = await check({ 'a.ts': one + replace(target) + same });
    expect(verified, target).toEqual(['same']);
    expect(problems, target).toContain('a.ts:4 one');
  }
});

test('an augmentation with a hidden error stops every check', async () => {
  const augment = 'export {};\ndeclare global {\n  // @ts-ignore\n  interface Array<T> { extra: Missing }\n}\n';
  expect(await check({ 'a.ts': one, 'b.ts': augment })).toEqual({ verified: [], problems: ['b.ts:3 global'] });
});

test('@ts-nocheck and an unused @ts-expect-error', async () => {
  const bad = "\nexport function bad(): number { return 'x'; }\n";
  for (const isolated of [false, true]) {
    const file = isolated ? 'a.js' : 'a.ts';
    const text = '// @ts-nocheck\n' + (isolated ? jsOne : one + bad);
    const report = await check({ [file]: text }, { isolated });
    expect(report).toEqual({
      verified: [],
      problems: [file + ':1 TypeScript diagnostic suppressions are unsupported'],
    });
  }
  // TypeScript reports this one itself.
  const unused = await check({ 'a.ts': '// @ts-expect-error\n' + one });
  expect(unused.problems).toEqual(["a.ts:1 TS2578 Unused '@ts-expect-error' directive."]);
});

const jsOne = '/** @returns {number} @ensures result === 1 */\nexport function one() { return 1; }\n';
const cls = (name: string, body = 'return this.x;') =>
  `export class ${name} {\n  x: number = 1;\n  /** @ensures Object.is(result, this.x) */\n  get(): number {\n    ${body}\n  }\n}\n`;

test('a class with a hidden error is left out, and the other classes are checked', async () => {
  const bad = cls('A', '// @ts-ignore\n    return "x";');
  expect(await check({ 'a.ts': bad + cls('B') + one })).toEqual({
    verified: ['B.get', 'one'],
    problems: ['a.ts:5 A'],
  });
  // B depends on A.
  const { verified, problems } = await check({ 'a.ts': bad + cls('B').replace('get()', 'get(a: A)') });
  expect(verified).toEqual([]);
  expect(problems).toEqual(['a.ts:5 A', 'a.ts:5 B']);
  const js = (name: string, body: string) =>
    `class ${name} {\n  constructor() { this.x = 1; }\n  /** @returns {number} @ensures Object.is(result, this.x) */\n  get() {\n    ${body}\n  }\n}\n`;
  const mixed = js('A', '// @ts-ignore\n    return this.x;') + js('B', 'return this.x;');
  for (const isolated of [false, true])
    expect(await check({ 'a.js': mixed }, { isolated })).toEqual({ verified: ['B.get'], problems: ['a.js:5 A'] });
});

test('an isolated check leaves out functions with a hidden error', async () => {
  const bad = "/** @returns {number} @ensures result === 1 */\nfunction bad() {\n  // @ts-ignore\n  return 'x';\n}\n";
  const use = '/** @returns {number} @ensures result === 1 */\nfunction use() { return bad(); }\n';
  const isolated = { isolated: true };
  expect(await check({ 'a.js': bad + jsOne }, isolated)).toEqual({ verified: ['one'], problems: ['a.js:3 bad'] });
  expect(await check({ 'a.js': bad }, isolated)).toEqual({ verified: [], problems: ['a.js:3 bad'] });
  const both = await check({ 'a.js': bad + use + jsOne }, isolated);
  expect(both).toEqual({ verified: ['one'], problems: ['a.js:3 bad', 'a.js:3 use'] });
  // A function without a contract is not part of an isolated check.
  const plain = await check({ 'a.js': bad.replace(/^.*\n/, '') + jsOne }, isolated);
  expect(plain).toEqual({ verified: ['one'], problems: [] });
});

test('a .vts function with a hidden error', async () => {
  const text = `// @ts-ignore
spec isSmall(x: number): boolean { return x < 10; }
type Small = number where isSmall;
export function f(x: Small): number ensures result < 10; { return x; }
export function g(x: bigint): bigint ensures result === x; { return x; }
`;
  const { verified } = await check({ 'a.vts': text });
  expect(verified).not.toContain('f');
});

test('a derived class with a hidden error can break its base class', async () => {
  const derived = "export class D extends A {\n  // @ts-ignore\n  x: string = 'a';\n}\n";
  const { verified, problems } = await check({ 'a.ts': cls('A') + derived + cls('B') });
  expect(verified).toEqual(['B.get']);
  expect(problems).toContain('a.ts:9 A');
  for (const [names, base] of [
    ['{ A }', 'A'],
    ['* as m', 'm.A'],
  ] as const) {
    const other = `import ${names} from './a.js';\n` + derived.replace('extends A', 'extends ' + base);
    expect((await check({ 'a.ts': cls('A'), 'b.ts': other })).problems, base).toContain('b.ts:3 A');
  }
});

test.each([
  ['another class', 'class C extends A {}\n', 'C'],
  ['two classes', 'class B extends A {}\nclass C extends B {}\n', 'C'],
  ['a constant', 'const C = A;\n', 'C'],
  ['parentheses', '', '(A)'],
  ['a cast', '', '(A as any)'],
  ['a choice', '', '(1 > 0 ? A : A)'],
  ['a class expression', '', '(class extends A {})'],
  ['a generic class', 'class C<T> extends A { t?: T }\n', 'C<string>'],
])('a hidden error in a derived class reaches a base class behind %s', async (_, between, base) => {
  const derived = `export class D extends ${base} {\n  // @ts-ignore\n  x: string = 'a';\n}\n`;
  const { verified, problems } = await check({ 'a.ts': cls('A') + between + derived });
  expect(verified).toEqual([]);
  expect(problems).toContainEqual(expect.stringMatching(/^a\.ts:\d+ A$/));
  // An unrelated class is not affected.
  const other = await check({ 'a.ts': cls('A') + 'class O { x = 1; }\n' + derived.replace(base, 'O') });
  expect(other.verified).toEqual(['A.get']);
});

const guards = `function assertNumber(x: unknown): asserts x is number {\n// @ts-ignore\nx = 'a' * 0;\n}
function isNumber(x: unknown): x is number {\n// @ts-ignore\nreturn 'a' * 0;\n}\n`;
const k = 'const k: number | string = JSON.parse("5");\n';
const o = 'const o: { k: number | string } = JSON.parse("{}");\n';
const pair = 'const o: [number | string, 1] = JSON.parse("[]");\n';

test.each([
  ['an assertion', k + 'assertNumber(k);\nconst j = k;'],
  ['a test', k + 'if (!isNumber(k)) throw 0;\nconst j = k;'],
  ['a constant with the result of a test', k + 'const ok = isNumber(k);\nif (!ok) throw 0;\nconst j = k;'],
  ['a function that runs at once', k + 'const z: number = (() => { assertNumber(k); return 1; })();\nconst j = k;'],
  ['a static block', k + 'class Z { static { assertNumber(k); } }\nconst j = k;'],
  ['any', 'const k: any = "5";\nassertNumber(k);\nconst j = k;'],
  ['a property', o + 'assertNumber(o.k);\nconst j = o.k;'],
  ['a quoted name', o + 'assertNumber(o.k);\nconst j = o["k"];'],
  ['a name in a constant', o + 'const u = "k";\nassertNumber(o[u]);\nconst j = o[u];'],
  ['a pattern', o + 'assertNumber(o.k);\nconst { k: j } = o;'],
  ['an element', pair + 'assertNumber(o[0]);\nconst j = o[0];'],
  ['an array pattern', pair + 'assertNumber(o[0]);\nconst [j] = o;'],
  ['a call', k + 'assertNumber(k);\nconst id = <T>(x: T): T => x;\nconst j = id(k);'],
  ['a type', k + 'assertNumber(k);\ntype T = typeof k;\ndeclare const j: T;'],
  ['a shorthand property', k + 'assertNumber(k);\nconst w = { k };', 'typeof w.k'],
])('a hidden error can narrow the type of a variable: %s', async (_, code, type = 'typeof j') => {
  // `n` can be the text '5' at run time, and then the result is '51'.
  const f = `/** @requires n >= 1 && n <= 9\n * @ensures result <= 10 */\nexport function f(n: ${type}): number { return n + 1; }\n`;
  const { verified, problems } = await check({ 'a.ts': `${guards}${code}\n${f}` });
  expect(verified).not.toContain('f');
  expect(problems).toContainEqual(expect.stringMatching(/^a\.ts:\d+ f$/));
});

test('a narrowed variable is trusted if no code that runs in its file has a hidden error', async () => {
  const bad = "function bad(): number {\n// @ts-ignore\nreturn 'x';\n}\n";
  const f =
    'export const j = k;\n/** @ensures Object.is(result, n) */\nexport function f(n: typeof j): number { return n; }\n';
  expect((await check({ 'a.ts': `${bad}const k: number | string = 5;\n${f}` })).verified).toEqual(['f']);
});

test.each([
  ['the initializer of a constant', 'const k: number | string = 5;\nconst j = k;', 'typeof j'],
  [
    'one of several members',
    'const o: Record<"a" | "b", number> = { a: 1, b: 2 };\nconst g = (u: "a" | "b") => o[u];',
    'ReturnType<typeof g>',
  ],
  ['a type of a namespace', 'namespace N { export type T = number; export const v = 1; }', 'N.T'],
])('a hidden error in another statement does not matter for %s', async (_, code, type) => {
  const bad = "// @ts-ignore\nconst bad: number = 'x';\n";
  const f = `/** @ensures Object.is(result, n) */\nexport function f(n: ${type}): number { return n; }\n`;
  expect((await check({ 'a.ts': `${bad}${code}\n${f}` })).verified).toContain('f');
});

// `f` reads one field of an object whose type leads to the code under test.
const reads = (code: string, type = 'V') =>
  `${code}\ninterface S { readonly gap: number; readonly q: ${type} }\n/** @ensures Object.is(result, s.gap) */\nexport function f(s: S): number { return s.gap; }\n`;
const error = '{\n// @ts-ignore\nreturn "x" * 1;\n}';

test.each([
  ['a method', `class V { m(): number ${error}\n}`],
  ['a getter', `class V { get m(): number ${error}\n}`],
  ['a setter', 'class V { set m(a: number) {\n// @ts-ignore\nthis.z = a;\n}\n}'],
  ['a constructor', 'class V { q: number;\nconstructor() {\nthis.q = 1;\n// @ts-ignore\nthis.q = "x";\n}\n}'],
  ['a field with a declared type', 'class V { q: number[] = [\n// @ts-ignore\n"x",\n];\n}'],
  ['an arrow function in a field', `class V { q = (a: number): number => ${error};\n}`],
  ['a function that a method calls', `function g(): number ${error}\nclass V { m(): number { return g(); } }`],
  ['a function in typeof', `function g(): number ${error}`, 'ReturnType<typeof g>'],
  ['a constant in typeof', `const g: () => number = (): number => ${error};`, 'ReturnType<typeof g>'],
])('a hidden error in the code of %s does not make its declared type wrong', async (_, code, type?: string) => {
  expect((await check({ 'a.ts': reads(code, type) })).verified).toContain('f');
});

test.each([
  ['the result of a method', `class V { m() ${error}\n}`],
  ['the result of a getter', `class V { get m() ${error}\n}`],
  ['the result of an arrow function in a field', `class V { q = () => ${error};\n}`],
  ['the value of a field', 'class V { q = [\n// @ts-ignore\n"x" * 1,\n];\n}'],
  ['a field that the constructor sets', 'class V { q;\nconstructor() {\n// @ts-ignore\nthis.q = "x" * 1;\n}\n}'],
  ['a static block', 'class V { static q;\nstatic {\n// @ts-ignore\nthis.q = "x" * 1;\n}\n}'],
  ['a base class', '// @ts-ignore\nclass V extends Missing {\nx = 1;\n}'],
  ['a subclass', `class B { m() ${error}\n}\nclass V extends B {}`],
  ['the type of a field', 'class V {\n// @ts-ignore\nx: Missing = 1;\n}'],
  ['a constraint', 'class V<\n// @ts-ignore\nT extends Missing> { x = 1; }', 'V<number>'],
  ['a type argument', 'interface B<T> { x: T }\nclass V implements\n// @ts-ignore\nB<Missing> { x = 1; }'],
  ['a parameter', 'class V { m(\n// @ts-ignore\na: Missing): void {} }'],
  ['code on the line of a declaration', 'class V {\n// @ts-ignore\nm(): number { return "x"; }\n}'],
  ['the result of a function', `function g() ${error}`, 'ReturnType<typeof g>'],
  ['a constant', 'const k = [\n// @ts-ignore\n"x" * 1,\n];', 'typeof k'],
  ['a type parameter', `function g() ${error}\nconst id = <T>(x: T): T => x;\nconst k = id(g());`, 'typeof k'],
  ['the member of a union', 'const k: number | string = (\n// @ts-ignore\n1 as Missing\n);', 'typeof k'],
  ['a pattern', 'const { k }: { k: number | string } = {\n// @ts-ignore\nk: 1 as Missing,\n};', 'typeof k'],
  ['a class expression', `const C = class { m() ${error}\n};`, 'InstanceType<typeof C>'],
  ['a computed name', `function g() ${error}\nconst K = g();`, '{ [K]: number }'],
  ['an enum', 'enum V {\n// @ts-ignore\nA = "x" * 1,\n}'],
])('a hidden error can make an inferred or declared type wrong: %s', async (_, code, type?: string) => {
  const { verified, problems } = await check({ 'a.ts': reads(code, type) });
  expect(verified).not.toContain('f');
  expect(problems).toContainEqual(expect.stringMatching(/^a\.ts:\d+ f$/));
});

test('TypeScript infers the type of a JavaScript class from the constructor', async () => {
  const js = 'export class V {\nconstructor() {\n// @ts-ignore\nthis.q = "x" * 1;\n}\n}\n';
  const files = { 'v.js': js, 'a.ts': reads("import type { V } from './v.js';") };
  expect((await check(files)).problems).toContain('v.js:3 f');
});

test('a value from a class with a hidden error is not trusted, only its type', async () => {
  const code = `class V { x: number = 1;\nget m(): number ${error}\nstatic s(): number ${error}\n}\n`;
  const rejected = [
    '(v: V): number { return v.m; }',
    '({ m }: V): number { return m; }',
    '(v: V): number { const { m } = v; return m; }',
    '(v: V): number { const { m: n } = v; return n; }',
    "(v: V): number { return v['m']; }",
    "(v: Pick<V, 'm'>): number { return v.m; }",
    '(): number { return V.s(); }',
    '(): number { return new V().x; }',
  ];
  for (const f of rejected)
    expect((await check({ 'a.ts': code + 'export function f' + f })).problems, f).toContain('a.ts:3 f');
  // Only the contract reads the getter.
  const contract =
    '/** @requires v.m > 0\n * @ensures result === 1 */\nexport function f(v: V): number { return 1; }\n';
  expect((await check({ 'a.ts': code + contract })).problems).toContain('a.ts:3 f');
});

test('a class with contracts is rejected if any type that it names leads to a hidden error', async () => {
  // At run time `v` is the text '11', so no contract about a number holds.
  const b =
    'export class B {\n  x: number = 1;\n  get v(): number {\n    // @ts-ignore\n    return this.x + "1";\n  }\n}\n';
  const a = (type: string, path: string) =>
    `export class A {\n  n: number = 0;\n  /** @requires ${path} === 1\n   * @ensures result === ${path} */\n  r(b: ${type}): number { return 1; }\n}\n`;
  for (const [between, type, path] of [
    ['', 'B', 'b.v'],
    ['type C = B;\n', 'C', 'b.v'],
    ['interface C { b: B }\n', 'C', 'b.b.v'],
    ['class C {\n  b: B = new B();\n}\n', 'C', 'b.b.v'],
    ['class C {\n  b: B;\n  constructor(b: B) { this.b = b; }\n}\n', 'C', 'b.b.v'],
  ] as const) {
    const { verified, problems } = await check({ 'a.ts': b + between + a(type, path) });
    expect(verified, between).toEqual([]);
    expect(problems, between).toContain('a.ts:4 A');
  }
});

test('a hidden error in a derived class does not affect the types of the package of its base class', async () => {
  const files = {
    'node_modules/lib/package.json': '{ "name": "lib", "version": "1.0.0", "types": "index.d.ts" }',
    'node_modules/lib/index.d.ts':
      'declare namespace N { class C { x: number } interface I { readonly gap: number } }\nexport = N;\n',
    'b.ts': "import { C } from 'lib';\nexport class D extends C {\n// @ts-ignore\nx: string = 'a';\n}\n",
    'a.ts':
      "import type { I } from 'lib';\n/** @ensures Object.is(result, i.gap) */\nexport function f(i: I): number { return i.gap; }\n",
  };
  expect((await check(files, {}, ['a.ts', 'b.ts'])).verified).toEqual(['f']);
});

test.each([
  '{@link Theme.label}',
  '{@linkcode Theme.label}',
  '{@linkplain Theme.label the label}',
  '\n * @see Theme.label',
])('a reference in a comment is no TypeScript error: %s', async (reference) => {
  const text = `export type Theme = { readonly label: string };\n/** See ${reference} */\nexport interface Other { x: number }\n`;
  // Both a suppression and an added overload make the checker look up names.
  const ignored = '// @ts-expect-error\nconst bad: number = "x";\n';
  expect((await check({ 'a.ts': text + ignored + same })).verified).toEqual(['same']);
  const added = 'declare global { interface Array<T> { includes(x: T, from: string): boolean } }\n';
  const { problems } = await check({ 'a.ts': text + added + same });
  expect(problems.filter((p) => /TS\d/.test(p))).toEqual([]);
});

test.each([
  ['the type with the error', 'N.V'],
  ['a type that leads to it', 'N.W'],
  ['a type that leads to it from another namespace', 'M.X'],
])('a hidden error in a namespace rejects a function that uses %s', async (_, type) => {
  const code = `declare namespace N {
interface B { m: number }
// @ts-ignore
interface V extends B { m: string }
type W = V;
}
declare namespace M { interface X extends N.W {} type Y = number }`;
  const files = { 'a.ts': reads(code, type), 'b.ts': one };
  const { verified, problems } = await check(files);
  expect(verified).toEqual(['one']);
  expect(problems).toContain('a.ts:3 f');
});

test('a hidden error in what a file adds to a namespace of a package', async () => {
  const files = {
    'v.ts': 'interface W { width: string }\n// @ts-ignore\nexport interface V extends W { width: number }\n',
    'aug.d.ts':
      "import type { V } from './v.ts';\ndeclare module 'lib' { namespace Lib { interface B extends V {} interface C { free: number } } }\ndeclare global { namespace Own { interface C { free: number } interface D extends V {} } }\n",
    'node_modules/lib/package.json': '{ "name": "lib", "types": "index.d.ts" }',
    'node_modules/lib/index.d.ts':
      'export namespace Lib { interface B { free: number } interface A extends B {} interface C {} }\n',
  };
  // Only the type leads to the error. No name of the function is a field with it.
  const read = async (type: string, field: string) => {
    const main = `import type { Lib } from 'lib';
function width(v: { ${field}: number }): number { return v.${field}; }
/** @ensures result <= 0 || result > 0 || result !== result */
export function read(o: ${type}): number { return width(o); }\n`;
    const { verified } = await check({ ...files, 'main.ts': main }, {}, ['main.ts', 'v.ts', 'aug.d.ts']);
    return verified.includes('read');
  };
  expect(await read('Lib.A', 'width')).toBe(false);
  expect(await read('Own.D', 'width')).toBe(false);
  expect(await read('Own.C', 'free')).toBe(true);
});

// `build` can return anything, although its declared type is string.
const loader = (
  members: string,
  stop = '/** @ensures !this.ready */\nstop(): void { this.ready = false; }',
  head = 'export class Loader',
) => `let last: any;
function build(): string {
  // @ts-ignore
  return BUILD_NAME;
}
${head} {
name = '';
ready = false;
n: number = 0;
items: number[] = [];
${members}
${stop}
}
`;
const start = 'start(): void { this.name = build(); }';

test.each([
  ['stores another field', start],
  ['reads a boolean', 'start(): void { if (this.ready) return; this.name = build(); }'],
  ['stands beside a constructor', "constructor() { this.name = ''; this.ready = true; }\n" + start],
  ['is the initializer of another field', 'other: string = build();'],
])('a method is checked beside a member that uses a hidden error and %s', async (_, members) => {
  expect(await check({ 'a.ts': loader(members) })).toEqual({ verified: ['Loader.stop'], problems: ['a.ts:3 build'] });
  const wrong = await check({
    'a.ts': loader(members, '/** @ensures this.ready */\nstop(): void { this.ready = false; }'),
  });
  expect(wrong.verified).toEqual([]);
  expect(wrong.problems.join('\n')).toContain('Postcondition failed');
});

const unread = 'stop(): void { this.ready = false; }';
test.each([
  ['a read', start, '/** @ensures true */\nstop(): void { this.ready = this.name.length >= 0; }'],
  ['a contract', start, '/** @requires this.name.length >= 0\n * @ensures true */\nstop(): void {}'],
  ['a pattern', start, '/** @ensures true */\nstop(): void { const { name } = this; this.ready = false; }'],
  ['a call', start, '/** @ensures true */\nstop(): void { this.start(); }'],
  ['a call of a caller', start + '\ngo(): void { this.start(); }', '/** @ensures true */\nstop(): void { this.go(); }'],
  ['a store', 'start(): void { this.ready = build() === "a"; }'],
  [
    'a copy of the field',
    "copy: string = '';\nmove(): void { this.copy = this.name; }\n" + start,
    '/** @ensures this.copy.length >= 0 */\n' + unread,
  ],
  [
    'a setter that stores the value',
    'set v(x: string) { this.name = x; }\nstart(): void { this.v = build(); }',
    '/** @ensures this.name.length >= 0 */\n' + unread,
  ],
  [
    'a setter that the method runs',
    'set v(x: number) { this.name = build(); }',
    '/** @ensures true */\nstop(): void { this.v = 1; }',
  ],
  ['a new method', 'start(): void { (this as any).stop = build(); }'],
  ['an escaping object', 'start(): void { last = this; last.ready = build(); }'],
  ['a calculated name', 'start(k: "name"): void { this[k] = build(); }'],
  ['Object.assign', 'start(l: Loader): void { Object.assign(l, { name: build() }); }'],
  ['its own contract', '/** @ensures true */\n' + start],
  ['a class invariant', start, undefined, '/** @invariant this.n >= 0 */\nexport class Loader'],
  ['a base class', start, undefined, 'class B {}\nexport class Loader extends B'],
])('a method that a hidden error reaches through %s is not checked', async (_, members, stop?, head?) => {
  const { verified, problems } = await check({ 'a.ts': loader(members, stop, head) });
  expect(verified).toEqual([]);
  expect(problems).toContain('a.ts:3 Loader');
});

test('a function that uses a value of a class with such a member is not checked', async () => {
  const f = (body: string) => `/** @ensures result === 1 */\nexport function f(l: Loader): number { ${body} }\n`;
  const read = await check({ 'a.ts': loader(start) + f('return l.name.length >= 0 ? 1 : 2;') });
  expect(read.verified).toEqual(['Loader.stop']);
  expect(read.problems).toContain('a.ts:3 f');
  expect((await check({ 'a.ts': loader(start) + f('return 1;') })).verified).toEqual(['Loader.stop', 'f']);
});

// `L.bad` makes a claim about a value that `start` can replace with the result of `build`.
const bad = (claim: string) => `/** @ensures result === true */\nbad(): boolean { return ${claim}; }`;
const badField = bad("typeof this.n !== 'string'");
const badBox = bad("typeof this.b.v !== 'string'");
const badItems = bad("this.b.every((x) => typeof x === 'number')");
const box = 'export class Box { v: number = 0; }\n';
const twoBoxes = `${box}export class L {
a: Box; b: Box;
constructor() { const s = new Box(); this.a = s; this.b = s; }
`;
const twoArrays = `export class L {
a: number[]; b: number[];
constructor() { const s: number[] = []; this.a = s; this.b = s; }
`;
const poison = 'function poison(l: { n: number }): void { l.n = build(); }\n';
const start2 = (code: string, params = 'l: L') => `export function start(${params}): void { ${code} }`;
const loaderClass = `export class Loader { n = 0; start(): void { this.n = build(); }
/** @ensures true */
stop(): void {} }
`;
test.each([
  ['an object in two fields', `${twoBoxes}start(): void { this.a.v = build(); }\n${badBox}\n}`],
  [
    'one parameter in two fields',
    `export interface Box { v: number }\nexport class L { a: Box; b: Box;
constructor(s: Box) { this.a = s; this.b = s; }\nstart(): void { this.a.v = build(); }\n${badBox}\n}`,
  ],
  ['an array in two fields', `${twoArrays}start(): void { this.a.push(build()); }\n${badItems}\n}`],
  [
    'an array parameter',
    `export class L { b: number[] = [];\nstart(xs: number[]): void { xs.push(build()); }\n${badItems}\n}`,
  ],
  [
    'an array in a constant',
    `const shared: number[] = [];\nexport class L { b: number[] = shared;
start(): void { shared.push(build()); }\n${badItems}\n}`,
  ],
  [
    'an object parameter',
    `${box}export class L { b = new Box();\nstart(b: Box): void { b.v = build(); }\n${badBox}\n}`,
  ],
  [
    'an object that it passes on',
    `${poison}export class L { n: number = 0;\nstart(o: L): void { poison(o); }\n${badField}\n}`,
  ],
  ['a parameter of a function', `export class L { n: number = 0;\n${badField}\n}\n${start2('l.n = build();')}`],
  ['a pattern in a function', `export class L { n: number = 0;\n${badField}\n}\n${start2('[l.n] = [build()];')}`],
  ['a function and an object in two fields', `${twoBoxes}${badBox}\n}\n${start2('l.a.v = build();')}`],
  ['a function and an array in two fields', `${twoArrays}${badItems}\n}\n${start2('l.a.push(build());')}`],
  [
    'a function that gets the array of a field',
    `export class L { b: number[] = [];\n${badItems}\n}\n${start2('xs.push(build());', 'xs: number[]')}
export function go(l: L): void { start(l.b); }`,
  ],
  [
    'a function and an array in a constant',
    `const shared: number[] = [];\nexport class L { b: number[] = shared;\n${badItems}\n}\n${start2('shared.push(build());', '')}`,
  ],
  [
    'a function and an array in a static field',
    `class All { static items: number[] = []; }\nexport class L { b: number[] = All.items;\n${badItems}\n}
${start2('All.items.push(build());', '')}`,
  ],
  [
    'a function that a callback reaches',
    `export class L { n: number = 0;\n${badField}\n}\nconst only = new L();
function run(f: (o: { n: number }) => void): void { f(only); }\n${start2('run((o) => { o.n = build(); });', '')}`,
  ],
  [
    'another class',
    `export class L { n: number = 0;\n${badField}\n}\nclass M { start(l: L): void { l.n = build(); } }`,
  ],
  [
    'a derived class',
    `export class L { n: number = 0;\n${badField}\n}\nclass D extends L { start(): void { this.n = build(); } }`,
  ],
  [
    'an object of another class with a wrong field',
    `${loaderClass}export class L { n: number = 0;\n${badField}\n}
function copy(from: { n: number }, to: L): void { to.n = from.n; }\n${start2('copy(from, l);', 'from: Loader, l: L')}`,
  ],
  [
    'a name that is not ASCII',
    `export class L { größe: number = 0; ready = false;\nstart(): void { this.größe = build(); }
/** @ensures typeof this.größe === 'number' */\nstop(): void { this.ready = false; }\n}`,
  ],
  [
    'a name with an escape',
    `export class L { \\u0061: number = 0; ready = false;\nstart(): void { this.a = build(); }
/** @ensures typeof this.\\u0061 === 'number' */\nstop(): void { this.ready = false; }\n}`,
  ],
])('no method of a class is checked if a hidden error can reach its fields through %s', async (_, code) => {
  const { verified, problems } = await check({
    'a.ts': `function build(): number {\n  // @ts-ignore\n  return BUILD_NUMBER;\n}\n${code}\n`,
  });
  expect(verified.filter((name) => name.startsWith('L.'))).toEqual([]);
  expect(problems).toContain('a.ts:2 L');
  // A direct store is an error itself, and the search for stores of a wrong type refuses the proofs that read the field.
  const direct = await check({ 'a.ts': `${code.replaceAll('build()', "'x'")}\n` }, { contractsOnly: true });
  expect(direct.verified.filter((name) => name.startsWith('L.'))).toEqual([]);
});

test('a class is checked beside code that cannot give its objects a wrong value', async () => {
  const vec = 'export class Vec { x = 1;\n/** @ensures this.x === 0 */\nclear(): void { this.x = 0; } }\n';
  const read = 'export function log(v: Vec): string { return build() + v.x; }\n';
  const other = 'export function unrelated(xs: string[]): void { xs.push(build()); }\n';
  const use = 'export function main(l: Loader, v: Vec): void { l.start(); l.stop(); v.clear(); }\n';
  const { verified } = await check({ 'a.ts': loader(start) + vec + read + other + use });
  expect(verified).toEqual(['Loader.stop', 'Vec.clear']);
});

test.each<[string, string, boolean, Options['compilerOptions']?]>([
  ['a string in the field', "(l: L): void { l.n = 'x'; }", false],
  ['a string in the field, without null checks', "(l: L): void { l.n = 'x'; }", false, { strictNullChecks: false }],
  ['undefined in the field', '(l: L, x?: number): void { l.n = x; }', false],
  ['undefined in a variable', '(l: L, x?: string): void { const s: string = x; l.n = 1; }', false],
  // The option says that null can stand anywhere, and no proof covers that.
  [
    'undefined in a variable, without null checks',
    '(l: L, x?: string): void { const s: string = x; l.n = 1; }',
    true,
    { strict: false },
  ],
  ['undefined in the field, without null checks', '(l: L, x?: number): void { l.n = x; }', false, { strict: false }],
  ['a read through undefined', '(l: L, x?: L): void { l.n = x.n; }', true],
  [
    'a string in an array, without null checks',
    "(l: L, o: { n: number }[]): void { o.push({ n: 'x' }); l.n = o[0].n; }",
    false,
    { strictNullChecks: false },
  ],
  ['an implicit any', '(l: L, x): void { l.n = x; }', true],
])(
  'a run for contracts treats an error beside a class by what it can do: %s',
  async (_, code, holds, compilerOptions) => {
    const cls = `export class L { n: number = 0;\n${badField}\n}\n`;
    const options = { contractsOnly: true, compilerOptions };
    const { verified } = await check({ 'a.ts': `${cls}export function put${code}\n` }, options);
    expect(verified).toEqual(holds ? ['L.bad'] : []);
  },
);

// `L.bad` reads another field than the one with the string.
test.each([
  ['nothing', '', '', true],
  ['a function that only reads it', '', 'export function show(l: L): string { return `${l.n}`; }', true],
  ['a method', 'copy(): void { this.m = this.n; }', '', false],
  [
    'a method that gets it from another one',
    'get(): number { return this.n; }\ncopy(): void { this.m = this.get(); }',
    '',
    false,
  ],
  [
    'a method that gets it from a function',
    'copy(): void { this.m = get(this); }',
    'function get(l: L): number { return l.n; }',
    false,
  ],
  ['the start value of a field', 'k = [this.n];\ncopy(): void { this.m = this.k[0]!; }', '', false],
  ['a function', '', 'export function copy(l: L): void { l.m = l.n; }', false],
  ['a function with a pattern', '', 'export function copy({ n }: L, l: L): void { l.m = n; }', false],
  ['the values of the object', '', 'export function copy(l: L): void { l.m = Object.values(l)[0] as number; }', false],
  ['a calculated name', '', "export function copy(l: L, k: 'n' | 'm'): void { l.m = l[k]; }", false],
  ['a method with #', '#get(): number { return this.n; }\ncopy(): void { this.m = this.#get(); }', '', false],
  ['a getter with #', 'get #g(): number { return this.n; }\ncopy(): void { this.m = this.#g; }', '', false],
  [
    'a method with a quoted name',
    "'get'(): number { return this.n; }\ncopy(): void { this.m = this.get(); }",
    '',
    false,
  ],
  [
    'a method of another class with a calculated name',
    '',
    `const K = 'zz';\nclass M { l = new L(); [K](): number { return this.l.n; } }
export function copy(q: M, l: L): void { l.m = q.zz(); }`,
    false,
  ],
  [
    'an iterator',
    '*[Symbol.iterator](): Generator<number> { yield this.n; }',
    'export function copy(l: L): void { for (const v of l) l.m = v; }',
    false,
  ],
  [
    'an alias of Object.values',
    '',
    'const { values } = Object;\nexport function copy(l: L): void { l.m = values(l)[0] as number; }',
    false,
  ],
  ['an object', '', 'export function copy(l: L, o: object): void { l.m = Object.values(o)[0] as number; }', false],
  [
    'an object of another class',
    '',
    'class M { z: number; constructor(l: L) { this.z = l.n; } }\nexport function copy(m: M, l: L): void { l.m = m.z; }',
    false,
  ],
])('a string in a field reaches another field through %s', async (_, members, code, holds) => {
  const cls = `export class L { n: number = 0; m: number = 0;\n${members}\n${bad("typeof this.m === 'number'")}\n}\n`;
  const store = "export function store(l: L): void {\n  // @ts-ignore\n  l.n = 'x';\n}\n";
  expect((await check({ 'a.ts': cls + store + code })).verified).toEqual(holds ? ['L.bad'] : []);
});

test('a visible wrong store in a class that keeps its own proofs reaches another class', async () => {
  const code = (copy: string) => `export class K { n: number = 0; o: number = 1;
put(x: string): void { this.n = x; }
/** @ensures Object.is(result, this.o) */
one(): number { return this.o; } }
export class L { m: number = 0;\n${bad("typeof this.m === 'number'")}\n}
export function copy(k: { n: number }, l: L): void { ${copy} }
export function go(l: L): void { const k = new K(); k.put('x'); copy(k, l); }\n`;
  const run = (copy: string) => check({ 'a.ts': code(copy) }, { contractsOnly: true });
  expect((await run('l.m = k.n;')).verified).toEqual([]);
  expect((await run('l.m = 1;')).verified).toEqual(['K.one', 'L.bad']);
});

// Each field is private and starts as a literal or a new Map, except in the last class.
const closed = (field: string, code: string, claim = "typeof this.n === 'number'", param = '') =>
  `export class L { ${field}\n${code}\n/** @ensures result === true */\nbad(${param}): boolean { return ${claim}; }\n}\n`;
const counter = 'private n: number = 0;';
test.each<[string, string, string, boolean]>([
  ['a number that it only counts', closed(counter, 'set(x: number): void { if (x > 0) this.n++; }'), 'l.set(x);', true],
  [
    'a text that it only adds to',
    closed("private s = '';", 'set(x: number): void { this.s += `${x}`; }', "typeof this.s === 'string'"),
    'l.set(x);',
    true,
  ],
  ['a store of a parameter', closed(counter, 'set(x: number): void { this.n = x; }'), 'l.set(x);', false],
  ['a sum with a parameter', closed(counter, 'set(x: number): void { this.n += x; }'), 'l.set(x);', false],
  ['a pattern', closed(counter, 'set(x: number): void { [this.n] = [x]; }'), 'l.set(x);', false],
  ['a name in a string', closed(counter, "set(x: number): void { this['n'] = x; }"), 'l.set(x);', false],
  ['Object.assign', closed(counter, 'set(n: number): void { Object.assign(this, { n }); }'), 'l.set(x);', false],
  ['Object.assign elsewhere', closed(counter, ''), 'Object.assign(l, o);', false],
  ['a store in an object of the type of the class', closed(counter, ''), '// @ts-ignore\n l.n = x;', false],
  ['a public field', closed('n: number = 0;', ''), 'l.n = x;', false],
  [
    'an object parameter',
    closed(counter, '', "typeof b.n === 'number'", 'b: { n: number }'),
    'l.bad({ n: x });',
    false,
  ],
])('a class with a field that no other code can give a value: %s', async (_, code, use, holds) => {
  const start = `export function start(l: L, o: object): void { const x = build(); ${use} }\n`;
  const { verified } = await check({
    'a.ts': `function build(): number {\n  // @ts-ignore\n  return BUILD_NUMBER;\n}\n${code}${start}`,
  });
  expect(verified).toEqual(holds ? ['L.bad'] : []);
});

test('a private Map with keys and values of any type keeps its size', async () => {
  const cache = (types: string) => `export class L${types} { private cache = new Map<K, V>();
set(k: K, v: V): void { this.cache.set(k, v); }
/** @ensures Object.is(result, this.cache.size) */
size(): number { return this.cache.size; }\n}\n`;
  const run = (code: string) =>
    check({
      'a.ts': `type N = number;\n${code}export function start(l: L<string, number>, u: unknown): void {
  // @ts-ignore
  const x: number = u;
  l.set('a', x);\n}\n`,
    });
  expect((await run(cache('<K, V>'))).verified).toEqual(['L.size']);
  expect((await run(cache('<K, V extends N>'))).verified).toEqual([]);
});

// `a.ts` has the class, and no other file has a contract. A project check lists only `a.ts` as its input.
const im = "import { L } from './a.js';\n";
const wrong = "function build(): number {\n  // @ts-ignore\n  return 'x';\n}\n";
const open = closed('n: number = 0;', 'set(x: number): void { this.n = x; }');
const only = 'const only = new L();\nfunction run(f: (o: { n: number }) => void): void { f(only); }\n';
const counted = closed(counter, 'up(): void { this.n++; }');
const registry = 'const reg = new Map<string, number>();\n';
const lend = (code: string) => start2(`const o = { n: build(), f: (): boolean => true }; ${code}`);
test.each<[string, string, string, boolean]>([
  ['a function', open, `function put(l: L, x: number): void { l['n'] = x; }\n${start2('put(l, build());')}`, false],
  ['a method', open, start2('l.set(build());'), false],
  ['a callback', open, `${only}${start2('run((o) => { o.n = build(); });', '')}`, false],
  [
    'an array',
    `export class L { b: number[] = [];\n${bad("this.b.every((x) => typeof x === 'number')")}\n}\n`,
    start2('l.b.push(build());'),
    false,
  ],
  ['no code', open, '', true],
  ['no code, for a private field', counted, start2('l.up(); if (build() > 0) l.bad();'), true],
  ['a cast', counted, start2('const o = l as unknown as { n: number }; o.n = build();'), false],
  [
    'a cast of a variable',
    counted,
    start2('const u: unknown = l; const o = u as { n: number }; o.n = build();'),
    false,
  ],
  ['a cast to a record', counted, start2("const o = l as unknown as Record<string, number>; o['n'] = build();"), false],
  [
    'a record of a variable with the type unknown',
    counted,
    start2('const u: unknown = l; const o = u as Record<string, number>; o[k] = build();', 'l: L, k: string'),
    false,
  ],
  [
    'an object with a type parameter',
    counted,
    `function mix<T extends object>(o: T, p: object): void { Object.assign(o, p); }\n${start2('mix(l, { n: build() });')}`,
    false,
  ],
  [
    'a constant with a Map',
    open,
    `${registry}export function put(): void { reg.set('a', build()); }\n${start2("l.n = reg.get('a')!;")}`,
    false,
  ],
  [
    'another name of such a constant',
    open,
    `${registry}export function put(): void { const r = reg; r.set('a', build()); }\n${start2("l.n = reg.get('a')!;")}`,
    false,
  ],
  [
    'a constant with an object that two functions get',
    open,
    `class Box { x: number = 0; }\nconst box = new Box();
function put(b: Box): void { b.x = build(); }\nfunction use(b: Box, l: L): void { l.n = b.x; }
export const on1 = (): void => { put(box); };\nexport const on2 = (l: L): void => { use(box, l); };\n`,
    false,
  ],
  [
    'no code beside a constant with a Map',
    open,
    `${registry}export function put(): void { reg.set('a', build()); }\n${start2('l.n = 3;')}`,
    true,
  ],
  ['another this', counted, lend('l.bad.call(o as unknown as L);'), false],
  ['a method of another object', counted, lend('o.f = l.bad; o.f();'), false],
  ['a method from a pattern', counted, lend('const { bad } = l; o.f = bad; o.f();'), false],
  ['a prototype', counted, start2('(Object.create(l, { n: { value: build() } }) as L).bad();'), false],
  [
    'a private field of a generic class',
    'export class L<T = string> { private n: number = 0; t?: T;\n/** @ensures result === true */\n' +
      "bad(): boolean { return typeof this.n === 'number'; }\n}\n",
    start2("// @ts-ignore\n l['n'] = build();"),
    false,
  ],
  [
    'no code beside a size of another object',
    counted,
    start2('const o = { bad: build() }; const { bad } = o; l.up();'),
    true,
  ],
  [
    'no code beside a record',
    counted,
    start2('o[k] = build(); l.up();', 'l: L, o: Record<string, number>, k: string'),
    true,
  ],
  [
    'no code, for a field with #',
    closed('#n = 0;', 'up(): void { this.#n++; }', "typeof this.#n === 'number'"),
    start2('l.up(); if (build() > 0) l.bad();'),
    true,
  ],
  [
    'no code, for a text',
    closed("private n: string = '';", 'up(x: string): void { this.n += x; }', "typeof this.n === 'string'"),
    start2('l.up(String(build()));'),
    true,
  ],
])('a hidden error in a file without contracts reaches a class through %s', async (_, cls, code, holds) => {
  const files = { 'a.ts': cls, 'b.ts': im + wrong + code };
  const verified = holds ? ['L.bad'] : [];
  expect((await check(files)).verified).toEqual(verified);
  const project = (dir: string) => ({ otherFiles: [join(dir, 'b.ts')], contractsOnly: true });
  expect((await check(files, project, ['a.ts'])).verified).toEqual(verified);
  // Without the comment, the error is visible, but a project check does not report it for this file.
  const visible = { 'a.ts': cls, 'b.ts': (im + wrong + code).replaceAll(/\/\/ @ts-ignore\n/g, '\n') };
  expect((await check(visible)).verified).toEqual(verified);
  const { problems, ...found } = await check(visible, project, ['a.ts']);
  expect(found.verified).toEqual(verified);
  if (holds) expect(problems).toEqual([]);
  else expect(problems.join()).toMatch(/b\.ts:\d+ L uses code with a type error\. TS2322 Type 'string'/);
});

test('a name or a module that TypeScript cannot find has the type any, not a wrong one', async () => {
  const code = "import { test } from 'missing';\ntest('a', () => { l.set(1); }); other(new L());\nconst l = new L();\n";
  const project = (dir: string) => ({ otherFiles: [join(dir, 'b.ts')], contractsOnly: true });
  expect(await check({ 'a.ts': open, 'b.ts': im + code }, project, ['a.ts'])).toEqual({
    verified: ['L.bad'],
    problems: [],
  });
});

const text = (name: string) => `export function ${name}(): number { return 'x'; }\n`;
const goes = (code: string) => `export function go(l: L): void { ${code} }\n`;
test.each([
  ['a method', open, `${im}export function go(l: L): void { COMMENT l.set(); }\n`],
  [
    'a constructor',
    'export class L { n: number; constructor(x: number) { this.n = x; }\n' +
      bad("typeof this.n === 'number'") +
      '\n}\n',
    `${im}COMMENT export const l = new L();\n`,
  ],
])('a call of %s without an argument that it needs gives undefined', async (_, cls, code) => {
  const files = (comment: string) => ({ 'a.ts': cls, 'b.ts': code.replace('COMMENT', comment) });
  for (const comment of ['', '\n// @ts-ignore\n']) expect((await check(files(comment))).verified).toEqual([]);
});

test.each<[string, Record<string, string>]>([
  [
    'in the file of the class',
    { 'a.ts': open + text('v'), 'b.ts': "import { L, v } from './a.js';\n" + wrong + goes('v(); l.set(build());') },
  ],
  [
    'in the file of another class',
    {
      'a.ts': "import { K } from './k.js';\n" + closed('n: number = 0;', 'load(k: K): void { this.n = k.k; }'),
      'k.ts': `export class K { k: number = 0;\nput(x: number): void { this.k = x; }\n/** @ensures result === this.k */\nget(): number { return this.k; } }\n${text('v')}`,
      'b.ts': "import { K, v } from './k.js';\n" + wrong + 'export function go(k: K): void { v(); k.put(build()); }',
    },
  ],
  [
    'in the file of the class, before a visible one of another file',
    {
      'a.ts': open + text('v'),
      'b.ts': text('build'),
      'c.ts': "import { L, v } from './a.js';\nimport { build } from './b.js';\n" + goes('v(); l.set(build());'),
    },
  ],
  [
    'in the same function, in a field of another object',
    { 'a.ts': open, 'b.ts': im + goes("const o = { k: 1 };\no.k = 'x';\nconst y: number = 'x';\nl.set(y);") },
  ],
  [
    'in a file with an unrelated comment',
    {
      'a.ts': open,
      'b.ts': `${im}// @ts-ignore\nexport const other: number = 'x';\n${text('build')}${goes('l.set(build());')}`,
    },
  ],
])('a visible error %s hides no wrong value', async (_, files) => {
  expect((await check(files)).verified).not.toContain('L.bad');
});

test.each([
  ['const o: number[] = [1];', "o['0']", 'l.set(o[0]!);'],
  ['const o: [number, number] = [1, 2];', "o['0']", 'const [x] = o; l.set(x);'],
  ['const o: Record<string, number> = {};', "o['k']", 'for (const v of Object.values(o)) l.set(v);'],
  ['const o: Record<string, number> = {};', 'o.k', 'for (const v of Object.values(o)) l.set(v);'],
])('a wrong value in an element is read without its key: %s %s', async (declared, element, read) => {
  for (const comment of ['', '// @ts-ignore'])
    expect(
      (await check({ 'a.ts': open, 'b.ts': im + goes(`${declared}\n${comment}\n${element} = 'x';\n${read}`) }))
        .verified,
    ).toEqual([]);
});

// Code outside the project calls the exported functions, so no name connects them with the class.
const hiddenNumber = 'export ' + wrong;
const boxes = 'export interface Box { x: number }\nexport interface Pair<T> { x: T }\n';
const other = 'export class Other { n: number = 0; }\n';
const isOther = 'function is(u: unknown): u is Other { return true; }\n';
const pick = 'function pick<T, K extends keyof T>(o: T, k: K): T[K] { return o[k]; }\n';
const give = 'function give(o: Other, x: number): void { o.n = x; }\n';
const put = (params: string, code: string, before = '') =>
  `${before}export function put(${params}): void { ${code} }\n`;
const use = (params: string, code: string) => `export function use(l: L, ${params}): void { ${code} }\n`;
test.each<[string, string, string]>([
  [
    'an array cast to a list of records',
    counted,
    put('l: L, k: string', '([l] as unknown as Record<string, number>[])[0]![k] = build();'),
  ],
  [
    'a parameter cast to a record',
    counted,
    put('o: unknown, k: string', '(o as Record<string, number>)[k] = build();'),
  ],
  [
    'a record that another function gets from a cast',
    counted,
    put(
      'o: object, k: string',
      'fill(o as Record<string, number>, k, build());',
      'function fill(r: Record<string, number>, k: string, x: number): void { r[k] = x; }\n',
    ),
  ],
  ['a calculated name in an object of the type any', open, put('o: any, k: string', 'o[k] = build();')],
  ['a type with the same field', open, put('o: { n: number }', 'o.n = build();')],
  ['a class with the same field', open, other + put('o: Other', 'o.n = build();')],
  ['Object.assign', open, put('o: object', 'const p = { n: build() }; Object.assign(o, p);')],
  ['Reflect.set', open, put('o: object, k: string', 'Reflect.set(o, k, build());')],
  ['a cast to another class', counted, other + put('u: unknown', '(u as Other).n = build();')],
  ['a type guard', counted, other + isOther + put('u: unknown', 'if (is(u)) u.n = build();')],
  [
    'a function that gets the object from a cast',
    counted,
    other + give + put('u: unknown', 'give(u as Other, build());'),
  ],
  [
    'a list cast to a list of another class',
    counted,
    other + put('l: L', '([l] as unknown as Other[])[0]!.n = build();'),
  ],
  [
    'an object cast to one with another class',
    counted,
    other + put('l: L', '({ l } as unknown as { l: Other }).l.n = build();'),
  ],
  [
    'JSON.parse with a function',
    counted,
    other + put('l: L', "const o: Other = JSON.parse('1', () => l); o.n = build();"),
  ],
  ['a cast to never', counted, other + give + put('l: L', 'give(l as never, build());')],
  [
    'a method from a generic function',
    counted,
    pick + put('l: L', "const o = { n: build(), bad: pick(l, 'bad') }; o.bad();"),
  ],
  ['Reflect.get', counted, put('l: L', "const o = { n: build(), bad: Reflect.get(l, 'bad') }; o.bad();")],
  [
    'Reflect.construct',
    counted,
    put('l: L', '(Reflect.construct(K, [], L) as L).bad();', 'class K { n: number = build(); }\n'),
  ],
  ['a prototype in a literal', open, put('l: L', '({ __proto__: l, n: build() } as unknown as L).bad();')],
  ['__proto__', counted, put('l: L', 'const o: any = { n: build() }; o.__proto__ = l; o.bad();')],
  ['a method in a returned object', open, 'export function make(l: L) { return { n: build(), bad: l.bad }; }\n'],
  ['a field of an interface', open, boxes + put('b: Box', 'b.x = build();') + use('b: Box', 'l.n = b.x;')],
  [
    'a field of a generic interface',
    open,
    boxes + put('b: Pair<number>', 'b.x = build();') + use('b: Pair<number>', 'l.n = b.x;'),
  ],
  ['a pattern', open, boxes + put('b: Box', 'b.x = build();') + use('{ x }: Box', 'l.n = x;')],
  [
    'fields of two interfaces',
    open,
    boxes +
      'export interface Next { y: number }\nexport function mid(b: Box, c: Next): void { c.y = b.x; }\n' +
      put('b: Box', 'b.x = build();') +
      use('c: Next', 'l.n = c.y;'),
  ],
  ['an element of an array', open, put('b: number[]', 'b.push(build());') + use('b: number[]', 'l.n = b[0]!;')],
  [
    'a Map',
    open,
    put('b: Map<string, number>', "b.set('a', build());") + use('b: Map<string, number>', "l.n = b.get('a')!;"),
  ],
  [
    'a record',
    open,
    put('b: Record<string, number>, k: string', 'b[k] = build();') + use('b: Record<string, number>', "l.n = b['a']!;"),
  ],
])('a hidden error reaches an object that only outside code connects with a class: %s', async (_, cls, code) => {
  const files = { 'a.ts': cls, 'b.ts': im + hiddenNumber + code };
  for (const contractsOnly of [false, true])
    expect((await check(files, { contractsOnly })).verified).not.toContain('L.bad');
});

test.each<[string, string, string]>([
  ['a field that no class has', counted, boxes + put('b: Box', 'b.x = build();')],
  [
    'a field that code only prints',
    open,
    boxes + put('b: Box', 'b.x = build();') + 'export const show = (b: Box): string => `${b.x}`;\n',
  ],
  ['a new dictionary', counted, 'const all: Record<string, number> = {};\n' + put('k: string', 'all[k] = build();')],
  [
    'a parsed dictionary',
    counted,
    "const all = JSON.parse('{}') as Record<string, number>;\n" + put('k: string', 'all[k] = build();'),
  ],
  [
    'a dictionary beside a cast to one with other values',
    counted,
    'export const texts = (u: unknown): Record<string, string> => u as Record<string, string>;\n' +
      'const all: Record<string, number> = {};\n' +
      put('k: string', 'all[k] = build();'),
  ],
  ['a field of another class', counted, 'export class M { x: number = 0; load(): void { this.x = build(); } }\n'],
  [
    'elements of another type',
    open,
    put('b: string[]', 'const own: number[] = []; own.push(build());') + use('b: number[]', 'l.n = b[0]!;'),
  ],
  [
    'a value of its own',
    open,
    'export const start = { n: 0 };\n' + put('b: { n: number }', 'if (build() > 0) b.n = 1;'),
  ],
])('a hidden error does not reach a class through %s', async (_, cls, code) => {
  expect((await check({ 'a.ts': cls, 'b.ts': im + hiddenNumber + code }, { contractsOnly: true })).verified).toEqual([
    'L.bad',
  ]);
});

// The class has a field of the same name, but of another type, or the code makes an object that is none of the class.
test.each([
  ['a text in an object', 'export function info(): { value: string } { return { value: label() }; }'],
  [
    'a text under a calculated key',
    'export function info(k: string): Record<string, string> { return { [k]: label() }; }',
  ],
  [
    'a number beside a text',
    'export function info(o: { value: number }): { name: string; value: number } {\n  return { name: label(), value: o.value };\n}',
  ],
  ['a text in a field of an interface', 'export function info(o: { value: string }): void { o.value = label(); }'],
  ['a text in a list', 'export function info(b: string[]): void { b.push(label()); }'],
])('a hidden error leaves a class with a number of the same name: %s', async (_, code) => {
  const files = {
    'a.ts': `export class L {
  value: number = 0;
  set(v: number): void { this.value = v; }
  /** @ensures result === true */
  bad(): boolean { return typeof this.value === 'number'; }
}
`,
    'b.ts': `function label(): string {\n  // @ts-ignore\n  return window.appName;\n}\n${code}\n`,
  };
  expect((await check(files, { contractsOnly: true })).verified).toEqual(['L.bad']);
});

test.each([
  ['a cast to the class', 'export const info = (l: L): boolean => ({ n: label(), bad: l.bad } as unknown as L).bad();'],
  [
    'a spread',
    'export const info = (l: L): boolean => {\n  const p = { n: label() };\n  return { ...p, bad: l.bad }.bad();\n};',
  ],
])('a text reaches a class through an object with its method: %s', async (_, code) => {
  const text = 'function label(): number {\n  // @ts-ignore\n  return window.appName;\n}\n';
  expect((await check({ 'a.ts': open, 'b.ts': im + text + code }, { contractsOnly: true })).verified).toEqual([]);
});

test.each<[string, string, string, boolean]>([
  ['an interface', 'export interface Box { x: number }', "(b as any).x = 'a';", false],
  ['a type', 'export type Box = { x: number };', "(b as any).x = 'a';", false],
  ['a generic interface', 'interface Of<T> { x: T }\nexport type Box = Of<number>;', "(b as any).x = 'a';", false],
  ['a cast value', 'export interface Box { x: number }', "b.x = 'a' as unknown as number;", false],
  ['a number', 'export interface Box { x: number }', '(b as any).x = 2;', true],
  [
    'a number in a generic interface',
    'interface Of<T> { x: T }\nexport type Box = Of<number>;',
    '(b as any).x = 2;',
    true,
  ],
])('a cast hides a wrong value in a field of %s that a class copies', async (_, type, store, holds) => {
  const cls = `import type { Box } from './b.js';\n${closed('n: number = 0;', 'copy(b: Box): void { this.n = b.x; }')}`;
  const { verified } = await check(
    { 'a.ts': cls, 'b.ts': `${type}\nexport function put(b: Box): void { ${store} }\n` },
    { contractsOnly: true },
  );
  expect(verified).toEqual(holds ? ['L.bad'] : []);
});

test.each<[string, string, boolean]>([
  ['a call', 'l.set(build());', false],
  ['a variable', 'const v = build(); l.set(v);', false],
  ['a name in a string', "l['set'](build());", false],
  ['a setter', 'l.to = build();', false],
  ['another function', 'via(l, build());', false],
  ['a hidden error in the call', "// @ts-ignore\n l.set('x');", false],
  ['a hidden call without the argument', '// @ts-ignore\n l.set();', false],
  ['a spread', 'l.set(...[build()]);', false],
  ['a callback', '[build()].forEach((v) => l.set(v));', false],
  ['a callback of a variable', 'const all = [1, build()]; all.forEach((v) => l.set(v));', false],
  ['a callback with numbers', '[1, 2].forEach((v) => l.set(v)); if (build() > 0) l.set(2);', true],
  ['a number', 'l.set(1); if (build() > 0) l.set(2);', true],
])('an isolated check finds what a method stores: %s', async (_, code, holds) => {
  const number = '/** @param {number} x\n * @returns {void} */\n';
  const source = `/** @returns {number} */
function build() {
  // @ts-ignore
  return 'x';
}
export class L {
  /** @type {number} */ n = 0;
${number}set(x) { this.n = x; }
/** @param {number} x */
set to(x) { this.n = x; }
/** @returns {boolean}
 * @ensures result === true */
bad() { return typeof this.n === 'number'; }
}
/** @param {L} l
 * @param {number} x
 * @returns {void} */
function via(l, x) { l.set(x); }
/** @param {L} l
 * @returns {void} */
export function go(l) { ${code} }
`;
  expect((await check({ 'a.js': source }, { isolated: true })).verified).toEqual(holds ? ['L.bad'] : []);
});

// The code throws if it reads a member of a missing object, so the field gets no wrong value.
test.each([
  ['o.size', true],
  ['o?.size', false],
  ['o && o.size', false],
])('an isolated check of a value from an object that can be missing: %s', async (value, holds) => {
  const source = `/** @type {Map<string, { size: number }>} */
const all = new Map();
/** @returns {{ size: number }} */
function find() {
  // @ts-ignore
  return all.get('a');
}
export class L {
  /** @type {number} */ n = 0;
  /** @param {number} x
   * @returns {void} */
  set(x) { this.n = x; }
  /** @returns {boolean}
   * @ensures result === true */
  bad() { return typeof this.n === 'number'; }
}
/** @param {L} l
 * @param {{ size: number }} o
 * @returns {void} */
function use(l, o) { l.set(${value}); }
/** @param {L} l
 * @returns {void} */
export function go(l) { use(l, find()); }
`;
  expect((await check({ 'a.js': source }, { isolated: true })).verified).toEqual(holds ? ['L.bad'] : []);
});

test('a checked method that gives a setter a text reports the call, and stops the other readers of the field', async () => {
  const source = `export class A {
  /** @type {number} */ x = 0;
  /** @param {number} x */
  set(x) { this.x = x; }
  /** @ensures true */
  load() { this.set('a'); return this.x; }
  /** @returns {boolean}
   * @ensures result === true */
  bad() { return typeof this.x === 'number'; }
}
`;
  const { verified, problems } = await check({ 'a.js': source }, { isolated: true });
  expect(verified).toEqual([]);
  expect(problems[0]).toMatch(/^a\.js:6 (?!Field x)/);
  expect(problems[1]).toMatch(
    /^a\.js:9 Field x is given a value of another type in line 4 from a call in line 6: Argument /,
  );
  expect((await check({ 'a.js': source })).verified).toEqual([]);
  const other =
    "import { A } from './a.js';\n/** @param {A} a\n * @returns {number}\n * @ensures typeof result === 'number' */\nexport function read(a) { return a.x; }\n";
  expect((await check({ 'a.js': source, 'b.js': other })).verified).toEqual([]);
  expect((await check({ 'a.js': source, 'b.js': other }, { isolated: true })).verified).toEqual([]);
});

// Two exported functions can share a value even when their names never occur together in the project.
const outsideCalls: [string, string, string][] = [
  [
    'A getter in a literal',
    'export function make(): Box { return { get x() { return build(); } }; }\nexport function use(l: L, b: Box): void { l.n = b.x; }',
    'const l = new L(); use(l, make()); l.bad()',
  ],
  [
    'A method in a literal',
    'export function make(): F { return { f() { return build(); } }; }\nexport function use(l: L, b: F): void { l.n = b.f(); }',
    'const l = new L(); use(l, make()); l.bad()',
  ],
  [
    'A function that is stored',
    'export function put(b: F): void { b.f = () => build(); }\nexport function use(l: L, b: F): void { l.n = b.f(); }',
    'const l = new L(); const b = { f: () => 1 }; put(b); use(l, b); l.bad()',
  ],
  [
    'A variable that two closures share',
    'export function make(): F & { set(): void } { let v = 0; return { set: () => { v = build(); }, f: () => v }; }\nexport function use(l: L, b: F): void { l.n = b.f(); }',
    'const l = new L(); const b = make(); b.set(); use(l, b); l.bad()',
  ],
  [
    'A getter of a class',
    'class G implements Box { get x(): number { return build(); } }\nexport function make(): Box { return new G(); }\nexport function use(l: L, b: Box): void { l.n = b.x; }',
    'const l = new L(); use(l, make()); l.bad()',
  ],
  [
    'An argument of a constructor',
    'class G implements Box { x: number; constructor(x: number) { this.x = x; } }\nexport function make(): Box { return new G(build()); }\nexport function use(l: L, b: Box): void { l.n = b.x; }',
    'const l = new L(); use(l, make()); l.bad()',
  ],
  [
    'A new array',
    'export function make(): number[] { return [build()]; }\nexport function use(l: L, b: number[]): void { l.n = b[0]!; }',
    'const l = new L(); use(l, make()); l.bad()',
  ],
  [
    'The result of map',
    'export function make(): number[] { return [1].map(() => build()); }\nexport function use(l: L, b: number[]): void { l.n = b[0]!; }',
    'const l = new L(); use(l, make()); l.bad()',
  ],
  [
    'A new Map',
    "export function make(): Map<string, number> { return new Map([['a', build()]]); }\nexport function use(l: L, b: Map<string, number>): void { l.n = b.get('a')!; }",
    'const l = new L(); use(l, make()); l.bad()',
  ],
  [
    'A generator',
    'export function* make(): Generator<number> { yield build(); }\nexport function use(l: L, b: Iterable<number>): void { for (const v of b) l.n = v; }',
    'const l = new L(); use(l, make()); l.bad()',
  ],
  [
    'An argument of a callback',
    'export function each(f: (v: number) => void): void { f(build()); }\nexport function use(l: L): (v: number) => void { return (v) => { l.n = v; }; }',
    'const l = new L(); each(use(l)); l.bad()',
  ],
  [
    'A list of callbacks',
    'export function fire(fs: ((v: number) => void)[]): void { for (const f of fs) f(build()); }\nexport function use(l: L, fs: ((v: number) => void)[]): void { fs.push((v) => { l.n = v; }); }',
    'const l = new L(); const fs = []; use(l, fs); fire(fs); l.bad()',
  ],
  [
    'A symbol as the key',
    'export const S: unique symbol = Symbol();\nexport interface K { [S]: number }\nexport function put(b: K): void { b[S] = build(); }\nexport function use(l: L, b: K): void { l.n = b[S]; }',
    'const l = new L(); const b = { [S]: 0 }; put(b); use(l, b); l.bad()',
  ],
  [
    'The result of an exported function',
    'export function make(): number { return build(); }\nexport function use(l: L, x: number): void { l.n = x; }',
    'const l = new L(); use(l, make()); l.bad()',
  ],
  [
    'A method that an interface calls',
    'export function put(b: { to(v: number): void }): void { b.to(build()); }',
    'const l = new L(); put(l); l.bad()',
  ],
];
test.each(outsideCalls)('a hidden value passed by outside code through %s', async (_, code, caller) => {
  const frame = `import type { L } from './a.js';\n${boxes}export interface F { f: () => number }\n`;
  const cls = closed('n: number = 0;', 'to(v: number): void { this.n = v; }');
  for (const holds of [false, true]) {
    // An interface promises a data property. The correct variant must supply one, even when a getter would return 1.
    const body = holds ? code.replace('get x() { return build(); }', 'x: build()') : code;
    const start = holds ? 'function build(): number { return 1; }' : wrong;
    const result = await check({ 'a.ts': cls, 'b.ts': frame + start + body }, { contractsOnly: true });
    expect(result.verified.includes('L.bad'), result.problems.join()).toBe(holds);
    const program = `${cls}\n${boxes}\n${start}\n${body}\n${caller.replace('l.bad()', 'export const actual = l.bad()')}`;
    const { outputText } = ts.transpileModule(program, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
    });
    const { actual } = await import(/* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(outputText));
    expect(actual).toBe(holds);
  }
});

test('a hidden number cannot reach a string parameter through an outside caller', async () => {
  const cls = closed("text: string = '';", '', "typeof this.text === 'string'");
  const result = await check(
    {
      'a.ts': cls,
      'b.ts': im + wrong + 'export function make(): number { return build(); }' + use('s: string', 'l.text = s;'),
    },
    { contractsOnly: true },
  );
  expect(result.verified).toContain('L.bad');
});

test.each([
  ["const o: any = { x: 'a' }; return o;", false],
  ["const o: any = b.x ? { x: 1 } : { x: 'a' }; return o;", false],
  ['const o: any = b.x ? { x: 1 } : { x: 2 }; return o;', true],
  ['const o: any = { x: 1 }; return o;', true],
  ['wide(b); return b;', false],
] as const)('an interface returned by another file: %s', async (body, holds) => {
  const cls = 'export interface Of { x: number }\n' + closed('n: number = 0;', 'copy(b: Of): void { this.n = b.x; }');
  const other = `import type { Of } from './a.js';
${body.includes('wide') ? "function wide(b: { x: number | string }): void { b.x = 'a'; }" : ''}
export function make(b: Of): Of { ${body} }`;
  const result = await check(
    { 'a.ts': cls, 'b.ts': other },
    (dir) => ({ contractsOnly: true, otherFiles: [join(dir, 'b.ts')] }),
    ['a.ts'],
  );
  expect(result.verified, result.problems.join()).toEqual(holds ? ['L.bad'] : []);
});

test.each([true, false])('same-named callbacks in different scopes, bad call belongs to the writer %s', async (bad) => {
  const source = `export class A {
    /** @type {number} */ x = 0;
    load() {
      const save = (/** @type {number} */ n) => { this.x = n; };
      save(${bad ? "'oops'" : '1'});
    }
    /** @returns {boolean}
     * @ensures result === true */
    read() { return typeof this.x === 'number'; }
  }
  export function other() {
    const save = (/** @type {number} */ n) => n;
    save('oops');
  }`;
  const { verified, problems } = await check({ 'a.js': source }, { isolated: true });
  expect(verified, JSON.stringify(problems)).toEqual(bad ? [] : ['A.read']);
});

test.each(['fresh', 'return', 'external', 'export', 'reassign'])('private dictionary builder %s', async (kind) => {
  const source = `interface Options { filename?: string }
  type Table<T = number> = Record<string, [T]>;
  declare const other: Table<any>;
  function unrelated(table: number) { table = 1; }
  ${kind === 'export' ? 'export' : ''} const fill = <T>(table: Table<T>, key: string) => {
    ${kind === 'reassign' ? 'table = other;' : ''}
    table[key] = [0] as unknown as [T];
    if (!key) fill(table, 'filename');
  };
  export function build(input: Table) {
    const t: Table = Object.create(null);
    fill(${kind === 'external' ? 'input' : 't'}, 'filename');
    for (const key of Object.keys(t)) { const [item] = t[key]; }
    ${kind === 'return' ? 'return t;' : ''}
  }
  /** @ensures result >= 0 */
  export function lengthOf(o: Options) { return o.filename ? o.filename.length : 0; }`;
  const { verified, problems } = await check({ 'a.ts': source });
  expect(verified.includes('lengthOf'), JSON.stringify(problems)).toBe(kind === 'fresh');
  if (kind !== 'fresh') expect(problems.join()).toContain('Field filename');
});

// A guard can claim anything about the members, but a test of the member itself shows what the field gets.
const copies = (code: string, guard = 'Record<string, unknown>') =>
  `export interface Point { offset?: number }
/** @ensures result >= 0 */
export function start(p: Point): number { const o = p.offset ?? 0; return o > 0 ? o : 0; }
const isPoint = (x: unknown): x is ${guard} => typeof x === 'object' && x !== null;
const isNumber = (x: unknown): x is number => x !== 1;
export function copy(p: unknown, q: unknown): Point | undefined {
  if (!isPoint(p) || !isPoint(q)) return;
  const made: Point = {};
  ${code}
  return made;
}
export const first = (p: unknown) => start(copy(p, p)!);
`;
test.each([
  ["if (typeof p.offset === 'number') made.offset = p.offset;", true],
  ["if (typeof p.offset === 'number') { made.offset = p.offset; }", true],
  ['if (isNumber(p.offset)) made.offset = p.offset;', false],
  ["if (typeof q.offset === 'number') made.offset = p.offset as number;", false],
  ["if (typeof p.other === 'number') made.offset = p.offset as number;", false],
  ["if (typeof p.offset === 'string') made.offset = p.offset as unknown as number;", false],
  ["if (typeof p.offset !== 'number') made.offset = p.offset as number;", false],
])('a member of a guarded object with a test of its own: %s', async (code, isShown) => {
  expect((await check({ 'a.ts': copies(code) })).verified.includes('start')).toBe(isShown);
});
test.each([
  "if (typeof q.offset === 'number') made.offset = p.offset;",
  "if (typeof p.offset === 'number') { p = q; if (isPoint(p)) made.offset = p.offset; }",
  "if (typeof p.offset !== 'number') made.offset = p.offset;",
  'made.offset = p.offset;',
])('a guard that claims the type of the member is no test of it: %s', async (code) => {
  expect((await check({ 'a.ts': copies(code, '{ offset: number }') })).verified).not.toContain('start');
});
