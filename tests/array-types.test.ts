// The ways to write the type of an array that a function takes or returns.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { compile, verify } from '../packages/core/src/verify.js';

const root = mkdtempSync(join(tmpdir(), 'verifyscript-array-types-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let count = 0;
/** Save a project and return the path of its first file. */
function save(files: Record<string, string>) {
  const dir = join(root, 'p' + count++);
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  return join(dir, Object.keys(files)[0]!);
}
async function check(files: Record<string, string> | string) {
  const { verified, diagnostics } = await verify([save(typeof files === 'string' ? { 'a.ts': files } : files)]);
  return { verified, messages: diagnostics.map((d) => d.message) };
}
const failed = { verified: [], messages: ['Postcondition failed'] };

const types = `import type { uint8 } from '@verifyscript/core';
type Row = readonly number[];
type Same = Row;
type Mutable = number[];
type Bytes = readonly uint8[];
type Pair = readonly [number, number];
type List<T> = readonly T[];
type Named = List<number>;
type Nullable<T> = readonly (T | null)[];
type Numbers<T = number> = readonly T[];
type Grid = readonly (readonly number[])[];
type Tree = readonly Tree[];
`;
const readonly = [
  '(readonly number[])',
  'Readonly<number[]>',
  'Readonly<Array<number>>',
  'Readonly<ReadonlyArray<number>>',
  'Row',
  'List<number>',
  'Numbers',
  'Named',
  'Same',
  '(Row)',
  'Readonly<Mutable>',
];

describe('readonly arrays', () => {
  test.each(readonly)('%s', async (type) => {
    const length = (post: string) =>
      check(`${types}/** @ensures ${post} */\nexport function f(xs: ${type}): number { return xs.length; }`);
    expect(await length('result === xs.length')).toEqual({ verified: ['f'], messages: [] });
    expect(await length('result !== xs.length')).toEqual(failed);
    const map = (post: string) =>
      check(`${types}/** @ensures ${post} */
export function f(xs: ${type}): ${type} { const ys: ${type} = xs.map((x) => x + 1); return ys; }`);
    expect(await map('result.length === xs.length')).toEqual({ verified: ['f'], messages: [] });
    expect(await map('result.length > xs.length')).toEqual(failed);
  });

  test.each(['Bytes', 'List<uint8>'])('%s elements keep their numeric type', async (type) => {
    const source = (max: number) => `${types}/** @requires xs.length > 0\n * @ensures result <= ${max} */
export function f(xs: ${type}): number { return xs[0]!; }`;
    expect(await check(source(255))).toEqual({ verified: ['f'], messages: [] });
    expect(await check(source(254))).toEqual(failed);
    expect((await check(`${types}export function f(n: number): ${type} { return [n]; }`)).verified).toEqual([]);
    const { outputs } = await compile([save({ 'a.ts': source(255) })], { checkedExports: true });
    const { f } = (await import('data:text/javascript,' + encodeURIComponent(outputs[0]!.javascript))) as {
      f: (xs: number[]) => number;
    };
    expect(f([255])).toBe(255);
    expect(() => f([256])).toThrow(TypeError);
  });

  test.each([
    ['type T = readonly { readonly a: number }[];', 'xs[0]!.a', 'number'],
    ['interface P { readonly a: string }\ntype T = Readonly<P[]>;', 'xs[0]!.a', 'string'],
    ["type T = readonly ('a' | 'b')[];", 'xs[0]!', 'string'],
    ['type T = readonly (bigint | null)[];', 'xs[0]', 'bigint | null'],
  ])('%s', async (type, value, result) => {
    const source = (post: string) => `${type}\n/** @requires xs.length > 0\n * @ensures ${post} */
export function f(xs: T): ${result} { return ${value}; }`;
    const same = result === 'number' ? `Object.is(result, ${value})` : `result === ${value}`;
    expect(await check(source(same))).toEqual({ verified: ['f'], messages: [] });
    expect(await check(source(`!(${same})`))).toEqual(failed);
  });
});

test.each(['(number[])', 'Mutable', '(Mutable)', 'Array<number>'])('%s is number[]', async (type) => {
  const sources = (array: string) =>
    [
      `(xs: ${array}): number { return xs.length; }`,
      `(xs: ${array}): number { xs[0] = 1; return 0; }`,
      `(xs: ${array}): number { xs.push(1); return 0; }`,
      `(xs: ${array}): number { const ys = xs; return ys.length; }`,
      `(xs: ${array}): readonly number[] { return xs; }`,
      `(): number { const r: ${array} = []; r.push(1); return r.length; }`,
      `(): number { const r: ${array} = [1]; const s = r; s.push(1); return r.length; }`,
    ].map((rest) => check(`${types}/** @ensures true */\nexport function f${rest}`));
  const plain = await Promise.all(sources('number[]'));
  expect(plain.map(({ verified }) => verified.length)).toEqual([1, 0, 0, 0, 1, 1, 0]);
  expect(await Promise.all(sources(type))).toEqual(plain);
  const { verified, messages } = await check(
    `${types}export function f(xs: readonly number[]): ${type} { return xs.map((x) => x); }`,
  );
  expect({ verified, messages }).toEqual({ verified: ['f'], messages: [] });
});

const expected = 'Expected bigint, number, boolean or string';
test('a generic array can default to unknown elements', async () => {
  const source = (post: string) => `type Data<T = unknown> = ReadonlyArray<T>;
/** @ensures ${post} */
export function count(values: Data): number { return values.length; }`;
  expect(await check(source('result === values.length'))).toEqual({ verified: ['count'], messages: [] });
  expect(await check(source('result !== values.length'))).toEqual(failed);
});

test.each([
  ['Nullable<number>', 'An alias with type parameters is unsupported here'],
  ['Readonly<Pair>', expected],
  ['Tree', `${expected}, found Tree, which is an array. Array parameters need elements that are scalars`],
])('%s is rejected', async (type, message) => {
  const { verified, messages } = await check(`${types}export function f(xs: ${type}): number { return 0; }`);
  expect(verified).toEqual([]);
  expect(messages).toEqual([expect.stringContaining(message)]);
});

test('Grid exposes its length and that of a row', async () => {
  const source = (value: string) => `${types}
  /** @ensures result === xs.length */
  export function f(xs:Grid):number{return ${value};}`;
  expect(await check(source('xs.length'))).toEqual({ verified: ['f'], messages: [] });
  expect(await check(source('0'))).toEqual(failed);
  expect(await check(source('xs.length > 0 ? xs[0].length : 0'))).toEqual(failed);
  expect((await check(source('xs[0].length'))).messages).toContain('Array index out of bounds');
});

test('a type of the project with the name Readonly is another type', async () => {
  const { verified, messages } = await check(
    'type Readonly<T> = T;\nexport function f(xs: Readonly<number[]>): number { return xs.length; }',
  );
  expect(verified).toEqual([]);
  expect(messages).toEqual([expect.stringContaining('found an array')]);
});

test('aliases of another file', async () => {
  const { verified, messages } = await check({
    'a.ts': `import type { Row, Mutable } from './b.js';
import type * as b from './b.js';
export function name(xs: Row): number { return xs.length; }
export function member(xs: b.Row): number { return xs.length; }
export function type(xs: import('./b.js').Row): number { return xs.length; }
export function write1(xs: Mutable): number { xs[0] = 1; return 1; }
export function write2(xs: b.Mutable): number { xs[0] = 1; return 1; }
export function write3(xs: import('./b.js').Mutable): number { xs[0] = 1; return 1; }`,
    'b.ts': 'export type Row = readonly number[];\nexport type Mutable = number[];',
  });
  expect(verified).toEqual(['name', 'member', 'type']);
  expect(messages).toEqual(
    Array.from({ length: 3 }, () => expect.stringContaining('Type invariant failed: array index in bounds')),
  );
});

test('the type of a value is not that of an alias with the same name', async () => {
  const source = (type: string) => ({
    'a.ts': `import type * as b from './b.js';
/** @requires xs.length > 0\n * @ensures result <= 255 */
export function f(xs: ${type}): number { return xs[0]!; }`,
    'b.ts': `import type { uint8 } from '@verifyscript/core';
export type Row = readonly uint8[];
export const Row = [300];`,
  });
  expect(await check(source('b.Row'))).toMatchObject({ verified: ['f'] });
  expect(await check(source("import('./b.js').Row"))).toMatchObject({ verified: ['f'] });
  expect((await check(source("typeof import('./b.js').Row"))).verified).toEqual([]);
  expect((await check(source('typeof b.Row'))).verified).toEqual([]);
});

test('JSDoc types', async () => {
  const { verified, messages } = await check({
    'a.js': `/** @typedef {readonly number[]} Row */
/** @typedef {number[]} Mutable */
/** @param {Row} xs @returns {Row} @ensures result.length === xs.length */
export function alias(xs) { return xs.map((x) => x); }
/** @param {(readonly number[])} xs @returns {(readonly number[])} */
export function parentheses(xs) { return xs; }
/** @param {Readonly<Array<number>>} xs @returns {Readonly<number[]>} */
export function utility(xs) { return xs; }
/** @param {import('./b.js').Row} xs @returns {number} */
export function imported(xs) { return xs.length; }
/** @param {Row} xs @returns {number} @ensures result === 1 */
export function wrong(xs) { return xs.length; }
/** @param {Mutable} xs @returns {number} */
export function write(xs) { xs[0] = 1; return 1; }
`,
    'b.js': '/** @typedef {readonly number[]} Row */\nexport {};\n',
  });
  expect(verified).toEqual(['alias', 'parentheses', 'utility', 'imported']);
  expect(messages.toSorted()).toEqual(['Postcondition failed', expect.stringContaining('array index in bounds')]);
});

test('a function of a package cannot take an array that it can change', async () => {
  const { verified, messages } = await check({
    'a.ts': `import { read, write, more } from 'dep';
/** @ensures result >= 0 */
export function f(xs: readonly number[]): number { return read(xs); }
/** @ensures result > 0 */
export function g(xs: readonly number[]): number { return read(xs); }
export function h(xs: number[]): number { return write(xs); }
export function i(xs: number[]): number { return more(xs); }`,
    'node_modules/dep/package.json': '{"name":"dep","version":"1.0.0","types":"index.d.ts","main":"index.js"}',
    'node_modules/dep/index.js': '',
    'node_modules/dep/index.d.ts': `type Row = readonly number[];
type Mutable = number[];
/** @ensures result >= 0 */
export declare function read(xs: Row): number;
/** @ensures result >= 0 */
export declare function write(xs: Mutable): number;
/** @ensures result >= 0 */
export declare function more(xs: (number[])): number;`,
  });
  expect(verified).toEqual(['f']);
  expect(messages.toSorted()).toEqual([
    expect.stringContaining("Cannot use more from 'dep': it can change the array xs"),
    expect.stringContaining("Cannot use write from 'dep': it can change the array xs"),
    'Postcondition failed',
  ]);
});

test.each([
  'type A = A;',
  'type A = (B); type B = A;',
  'type A = B | null; type B = A | { k: 1 };',
  'type A = Readonly<A>;',
  'type A = Readonly<Readonly<A>>;',
  'type A = Partial<A>;',
  "type A = Pick<A, 'x'>;",
  'type A = Readonly<B>; type B = A;',
  'type A = B; type B = C; type C = B;',
  'type A = readonly B[]; type B = B;',
  'type A = ReadonlyArray<B>; type B = Readonly<B>;',
])('%s in a package has no end', async (declaration) => {
  // TypeScript does not report errors in the declarations of a package.
  const { verified, messages } = await check({
    'a.ts': "import type { A } from 'dep';\nexport function f(xs: A): number { return 1; }",
    'node_modules/dep/package.json': '{"name":"dep","version":"1.0.0","types":"index.d.ts"}',
    'node_modules/dep/index.d.ts': declaration + '\nexport type { A };',
  });
  expect(verified).toEqual([]);
  expect(messages).toEqual([expect.not.stringContaining('Maximum call stack')]);
});

test('an alias has the numeric type of its elements in each numeric mode', async () => {
  // Only a safe integer is always equal to itself.
  const source = (type: string) =>
    save({
      'a.ts': `${types}/** @ensures n === n */\nexport function f(xs: ${type}, n: number): number { return 1; }`,
    });
  const run = async (type: string) => (await verify([source(type)], { numericMode: 'safe-integer' })).verified;
  for (const type of ['readonly number[]', 'Row']) expect(await run(type)).toEqual(['f']);
  for (const type of ['readonly uint8[]', 'Bytes', 'Readonly<Bytes>']) expect(await run(type)).toEqual([]);
});

test('native modules can declare, import and build an alias', async () => {
  const source = (post: string) => ({
    'a.vts': `import type { Row } from './b.vts';
export type Items = readonly { readonly a: bigint }[];
export function f(xs: Row): bigint
  ensures ${post};
{ return xs.length > 0 ? xs[0] : 0n; }
export function g(xs: Items): bigint { return 0n; }`,
    'b.vts': 'export type Row = readonly bigint[];',
  });
  const { diagnostics, outputs } = await compile([save(source('xs.length > 0 || result === 0n'))]);
  expect(diagnostics).toEqual([]);
  const { declarations } = outputs.find((o) => o.declarations.includes('function f'))!;
  expect(declarations).toContain('@param {readonly bigint[]} xs');
  expect(declarations).toContain('f(xs: Row): bigint');
  expect((await check(source('result === 0n'))).messages).toEqual(['Postcondition failed']);
  const tuple = 'type Pair = readonly [bigint, bigint];\nexport function f(x: bigint): bigint { return x; }';
  expect((await check({ 'a.vts': tuple })).messages).toEqual([
    expect.stringContaining('a type that is neither a record nor an alias of an array, bigint'),
  ]);
});

test('a tagged union by the name of another module', async () => {
  const source = (post: string) => ({
    'a.ts': `/** @ensures ${post} */
export function f(s: import('./b.js').Shape): number { return s.kind === 'dot' ? 0 : s.r; }`,
    'b.ts': "export type Shape = { readonly kind: 'dot' } | { readonly kind: 'circle'; readonly r: number };",
  });
  expect(await check(source("s.kind !== 'dot' || result === 0"))).toEqual({ verified: ['f'], messages: [] });
  expect(await check(source('result === 0'))).toEqual(failed);
});

describe('class methods', () => {
  type Method = (type: string) => { tags: string[]; result: string; code: string };
  const typescript = (type: string, method: Method) => {
    const { tags, result, code } = method(type);
    return {
      'a.ts': `import type { uint8 } from '@verifyscript/core';
import type { Bytes, Far } from './b.js';
type Row = readonly number[];
type Mutable = number[];
type Heap = Array<number>;
type Points = Array<Point>;
type Grid = readonly Row[];
export class Point { x: number = 0; }
export class A {
/** ${tags.join('\n * ')} */
m(xs: ${type}): ${result} { ${code} }
}`,
      'b.ts': `import type { uint8 as byte } from '@verifyscript/core';
export type Far = readonly number[];
export type Bytes = Readonly<byte[]>;
`,
    };
  };
  const javascript = (type: string, method: Method) => {
    const { tags, result, code } = method(type);
    return {
      'a.js': `/** @typedef {readonly number[]} Row */
/** @typedef {number[]} Mutable */
/** @typedef {Array<number>} Heap */
/** @typedef {Array<Point>} Points */
/** @typedef {readonly Row[]} Grid */
/** @typedef {Readonly<uint8[]>} Bytes */
/** @import { Far } from './b.js' */
export class Point { constructor() { /** @type {number} */ this.x = 0; } }
export class A {
/** ${[`@param {${type}} xs`, `@returns {${result}}`, ...tags].join('\n * ')} */
m(xs) { ${code} }
}`,
      'b.js': '/** @typedef {readonly number[]} Far */\nexport {};\n',
    };
  };
  const length =
    (post: string): Method =>
    () => ({ tags: [`@ensures ${post}`], result: 'number', code: 'return xs.length;' });
  const same =
    (post: string): Method =>
    (type) => ({ tags: [`@ensures ${post}`], result: type, code: 'return xs;' });
  const first =
    (post: string, before = ''): Method =>
    () => ({
      tags: ['@requires xs.length === 2', `@ensures ${post}`],
      result: 'number',
      code: before + 'return xs[0];',
    });
  const verified = { verified: ['A.m'], messages: [] };
  async function rejected(files: Record<string, string>, message: string) {
    const report = await check(files);
    expect(report.verified).toEqual([]);
    expect(report.messages).toEqual([expect.stringContaining(message)]);
  }

  describe.each([
    ['TypeScript', typescript],
    ['JavaScript', javascript],
  ])('%s', (_, files) => {
    test.each([
      'ReadonlyArray<number>',
      '(readonly number[])',
      'Readonly<number[]>',
      'Readonly<Array<number>>',
      'Row',
      'Readonly<Mutable>',
    ])('%s is readonly number[]', async (type) => {
      expect(await check(files(type, length('result === xs.length')))).toEqual(verified);
      expect(await check(files(type, length('result === 3')))).toEqual(failed);
      expect(await check(files(type, same('result.length === xs.length')))).toEqual(verified);
      expect(await check(files(type, same('result.length === 3')))).toEqual(failed);
    });

    test.each([
      ['number[]', [], '(number[])', 'Mutable'],
      // Only this names an array that a method can change.
      ['Array<number>', ['A.m'], '(Array<number>)', 'Heap'],
    ])('%s keeps its meaning', async (type, changes, ...others) => {
      const all = (text: string) =>
        Promise.all(
          [
            length('result === xs.length'),
            first('result === 5', 'xs[0] = 5; '),
            first('result === 4', 'xs[0] = 5; '),
            same('true'),
          ].map((method) => check(files(text, method))),
        );
      const plain = await all(type);
      expect(plain.slice(0, 3).map((report) => report.verified)).toEqual([['A.m'], changes, []]);
      for (const other of others) expect(await all(other)).toEqual(plain);
    });

    test('elements keep their numeric type', async () => {
      expect(await check(files('Bytes', first('result <= 255')))).toEqual(verified);
      expect(await check(files('Bytes', first('result <= 254')))).toEqual(failed);
    });

    test('an array of objects', async () => {
      const method =
        (post: string): Method =>
        () => ({
          tags: ['@requires xs.length === 2', '@requires xs[0] !== xs[1]', `@ensures ${post}`],
          result: 'number',
          code: 'xs[0].x = 1; xs[1].x = 2; return xs[0].x;',
        });
      expect(await check(files('Points', method('result === 1')))).toEqual(verified);
      expect(await check(files('Points', method('result === 2')))).toEqual(failed);
    });

    test.each([
      ['Grid', 'Arrays of Row are unsupported here'],
      ['Array<Row>', 'Objects need a class that can be found'],
      ['Row | null', 'Expected a parameter with a supported JSDoc type'],
      ['Mutable | null', 'Expected a parameter with a supported JSDoc type'],
    ])('%s is rejected', async (type, message) => {
      const method: Method = () => ({ tags: ['@ensures true'], result: 'number', code: 'return 1;' });
      await rejected(files(type, method), message);
    });

    test.each(['number[]', 'Mutable'])('%s is no result', async (type) => {
      await rejected(files(type, same('true')), 'Declare array results as readonly number[]');
    });
  });

  test('aliases of another file', async () => {
    for (const type of ['Far', "import('./b.js').Far"]) {
      expect(await check(typescript(type, same('result.length === xs.length')))).toEqual(verified);
      expect(await check(typescript(type, same('result.length === 3')))).toEqual(failed);
    }
    const message = 'If Far is an array type, write it out, such as readonly number[]';
    await rejected(javascript('Far', length('true')), message);
    await rejected(javascript("import('./b.js').Far", length('true')), 'Types of other files are unsupported here');
  });

  test('the advice of a message works', async () => {
    const field = (type: string, result = 'number', body = 'this.xs.length', post = 'result === this.xs.length') =>
      `type R = number[];
export class A {
  xs: ${type} = [];
  /** @ensures ${post} */
  m(): ${result} { return ${body}; }
}`;
    await rejected({ 'a.ts': field('R') }, 'write it out, such as number[]');
    expect(await check(field('number[]'))).toEqual(verified);
    const whole = (type: string, result: string) => field(type, result, 'this.xs', 'result.length === this.xs.length');
    await rejected({ 'a.ts': whole('number[]', 'number[]') }, 'or as Array<number> to return a field of that type');
    expect(await check(whole('Array<number>', 'Array<number>'))).toEqual(verified);
  });

  test.each(['Array<P>', 'P[]'])('an imported class as an element: %s', async (type) => {
    const method = `export class A {
  /** @requires ps.length === 1
   * @ensures Object.is(result, ps[0].x) */
  m(ps: ${type}): number { return ps[0].x; }
}`;
    const point = 'export class P {\n  x: number = 1;\n}\n';
    const files = (other: string) => ({ 'a.ts': `import { P } from './b.js';\n${method}`, 'b.ts': other });
    if (type === 'P[]')
      for (const all of [files(point), { 'a.ts': point + method }])
        await rejected(all, 'For objects of a class C, write Array<C>');
    else for (const code of [files(point), point + method]) expect(await check(code)).toEqual(verified);
    const derived = 'class Base {}\n' + point.replace('P', 'P extends Base');
    const report = await check(files(derived));
    // A base class changes nothing: the elements are still objects of P.
    if (type === 'P[]') expect(report.verified).toEqual([]);
    else expect(report).toEqual(verified);
    const wrong = files(derived);
    wrong['a.ts'] = wrong['a.ts'].replace('ps[0].x)', 'ps[0].x + 1)');
    expect((await check(wrong)).verified).toEqual([]);
  });

  const linked = `class Q { z: number = 0; }
class P { x: number = 0; q: Q | null = null; get(): number { return this.x; } }
`;
  const asserted = (requires: string, ensures: string, method: string) => `${linked}export class A {
  /** @requires ${requires}
   * @ensures ${ensures} */
  m${method}
}`;
  test.each([
    ['ps.length === 1', 'Object.is(result, ps[0].x)', '(ps: Array<P>): number { return ps[0]!.x; }'],
    ['ps.length === 1', 'Object.is(result, ps[0].x)', '(ps: Array<P>): number { return (ps[0]!).x; }'],
    ['ps.length === 1', 'Object.is(result, ps[0].x)', '(ps: Array<P>): number { return ps[0]!.get(); }'],
    ['ps.length === 1', 'Object.is(result, ps[0].x)', '(ps: Array<P>): number { const p = ps[0]!; return p.x; }'],
    ['ps.length === 1', 'Object.is(ps[0].x, 5)', '(ps: Array<P>): void { ps[0]!.x = 5; }'],
    ['xs.length === 1', 'Object.is(result, xs[0] + 1)', '(xs: readonly number[]): number { return xs[0]! + 1; }'],
    ['p.q !== null', 'Object.is(result, p.q.z)', '(p: P): number { return p.q!.z; }'],
  ])('a value with !: %s, %s, %s', async (requires, ensures, method) => {
    expect((await check(asserted(requires, ensures, method))).verified).toEqual(['A.m']);
  });

  test.each([
    ['ps.length === 1', 'Object.is(result, 5)', '(ps: Array<P>): number { return ps[0]!.x; }', 'Postcondition failed'],
    ['ps.length === 1', 'Object.is(ps[0].x, 6)', '(ps: Array<P>): void { ps[0]!.x = 5; }', 'Postcondition failed'],
    ['ps.length === 1', 'true', '(ps: Array<P>): number { return ps[1]!.x; }', 'Expected a constant index below'],
    ['p.x === 1', 'Object.is(result, p.q.z)', '(p: P): number { return p.q!.z; }', 'The object can be null'],
    ['p.x === 1', 'result', '(p: P): boolean { return p.q! !== null; }', 'Postcondition failed'],
  ])('a value with ! is no proof: %s, %s, %s', async (requires, ensures, method, message) => {
    const { verified, messages } = await check(asserted(requires, ensures, method));
    expect(verified).toEqual([]);
    expect(messages).toContainEqual(expect.stringContaining(message));
  });

  test('a non-null assertion cannot justify storing a nullable field', async () => {
    const code = (members: string) => `class Q { z: number = 0; }
export class A {
  g: Q | null = null;
  f: Q = new Q();
  ${members}
  /** @ensures Object.is(result, this.f.z) */
  m(): number { return this.f.z; }
}`;
    for (const members of [
      'set(): void { this.f = this.g!; }',
      'set(): void { const g = this.g!; this.f = g; }',
      'get() { return this.g!; }\n  set(): void { this.f = this.get(); }',
    ])
      expect((await check(code(members))).verified, members).not.toContain('A.m');
    expect((await check(code('set(): void { this.f = this.g ?? new Q(); }'))).verified).toContain('A.m');
    expect((await check(code('set(): void { this.f = this.g; }'))).verified).toEqual([]);
  });

  test('an alias of an array with elements that are unsupported', async () => {
    const code = (type: string) => `type T = Array<number | null>;
export class A {
  /** @ensures result === xs.length */
  m(xs: ${type}): number { return xs.length; }
}`;
    for (const type of ['T', 'Array<number | null>'])
      await rejected({ 'a.ts': code(type) }, 'Arrays of number | null are unsupported');
  });

  test('a typedef above a generic class does not name its type parameters', async () => {
    const code = (post: string, type = 'Ps') => ({
      'a.js': `export class P { constructor() { /** @type {number} */ this.v = 1; } }
/** @typedef {Array<P>} Ps */
/** @template P */
export class A {
  /** @param {${type}} ps
   * @returns {number}
   * @requires ps.length === 2
   * @ensures ${post} */
  m(ps) { return ps[0].v; }
}`,
    });
    expect(await check(code('Object.is(result, ps[0].v)'))).toEqual(verified);
    expect(await check(code('Object.is(result, ps[1].v)'))).toEqual(failed);
    const own = await check(code('true', 'Array<P>'));
    expect(own.verified).toEqual([]);
    expect(own.messages).toContainEqual(expect.stringContaining('Arrays of P are unsupported'));
  });

  test('parentheses around the elements mean nothing', async () => {
    const code = (post: string) => `import type { uint8 } from '@verifyscript/core';
export class A {
  /** @requires xs.length === 1
   * @ensures ${post} */
  m(xs: (uint8)[]): number { return xs[0]; }
}`;
    expect(await check(code('result <= 255'))).toEqual(verified);
    expect(await check(code('result <= 254'))).toEqual(failed);
  });

  test('an alias in a namespace names the types of the namespace', async () => {
    const { verified: proved } = await check(`export class P { x: number = 1; }
declare namespace N {
  interface P { get x(): number; set x(value: number); }
  type Ps = Array<P>;
}
export class A {
  /** @requires ps.length === 2
   * @ensures result === 7 */
  m(ps: N.Ps): number { ps[0].x = 7; return ps[0].x; }
}`);
    expect(proved).toEqual([]);
  });

  test('a name of the file is no numeric type', async () => {
    const files = javascript('Bytes', first('result <= 255'));
    await rejected({ ...files, 'a.js': `const uint8 = 5;\n${files['a.js']}` }, 'Shadowed numeric type uint8');
  });

  test.each([
    ['class', '<P>', ''],
    ['method', '', '<P>'],
  ])('an array alias still names the module class when a %s parameter hides it', async (_, cls, method) => {
    const code = (post: string, type = 'Ps') => `export class P { v: number = 1; }
type Ps = Array<P>;
export class A${cls} {
  /** @requires ps.length === 2
   * @ensures ${post} */
  m${method}(ps: ${type}): number { return ps[0].v; }
}`;
    expect(await check(code('Object.is(result, ps[0].v)'))).toEqual(verified);
    expect(await check(code('Object.is(result, ps[1].v)'))).toEqual(failed);
    await rejected(
      { 'a.ts': code('true', 'Array<P>').replace('return ps[0].v;', 'return ps.length;') },
      'Arrays of P are unsupported',
    );
  });

  test.each(['type uint8 = number;', 'class uint8 {}'])(
    'an imported numeric array alias is independent of %s',
    async (local) => {
      const code = (post: string, type = 'Bytes') => ({
        'a.ts': `import type { Bytes } from './b.js';
${local}
export class A {
  /** @requires xs.length === 1
   * @ensures ${post} */
  m(xs: ${type}): number { return xs[0]; }
}`,
        'b.ts': "import type { uint8 } from '@verifyscript/core'; export type Bytes = readonly uint8[];",
      });
      expect(await check(code('result <= 255'))).toEqual(verified);
      expect(await check(code('result <= 254'))).toEqual(failed);
      const direct = code('result <= 255', 'readonly uint8[]');
      expect((await check(direct)).verified).toEqual([]);
      const other = {
        ...code('result <= 255'),
        'b.ts': 'type uint8 = number; export type Bytes = readonly uint8[];',
      };
      expect((await check(other)).verified).toEqual([]);
    },
  );
});

test('a getter returns an array of a numeric literal union by reference', async () => {
  const source = `type Digit = 0 | 1 | 2;
  export class Digits {
    #values: Array<Digit> = [];
    /** @ensures result.length === this.#values.length */
    get values(): Array<Digit> { return this.#values; }
  }`;
  expect(await check(source)).toEqual({ verified: ['Digits.get.values'], messages: [] });
  expect(await check(source.replace('===', '!=='))).toEqual(failed);
  expect((await check(source.replace('0 | 1 | 2', "0 | 'x'"))).messages[0]).toContain(
    'Arrays of Digit are unsupported here',
  );
});
