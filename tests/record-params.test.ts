import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { compile, verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-record-params-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let count = 0;
function save(source: string, ext = 'vts') {
  const path = join(dir, `case${count++}.${ext}`);
  writeFileSync(path, source);
  return path;
}
const load = (js: string) => import(/* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(js));
const points = readFileSync('examples/native/points.vts', 'utf8').replaceAll('\r\n', '\n');

test('record parameters, nested records and record arguments verify', async () => {
  const report = await verify(['examples/native/points.vts']);
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toEqual(['small', 'width', 'dot', 'lengthSquared', 'span']);
});

test('a missing precondition on a nested field has a counterexample', async () => {
  const report = await verify([save(points.replace('  requires box.min.x <= box.max.x;\n', ''))]);
  const failure = report.diagnostics.find((d) => d.message === 'Postcondition failed');
  expect(failure).toBeDefined();
  const model = failure!.counterexample!;
  expect(Number(model['box.min.x'])).toBeGreaterThan(Number(model['box.max.x']));
});

test('a caller must establish the callee precondition on literal fields', async () => {
  const report = await verify([save(points.replace('requires 0 <= n && n <= 1000;', 'requires 0 <= n;'))]);
  expect(report.diagnostics).toMatchObject([{ message: 'Precondition failed calling width' }]);
});

const scalar = `
interface Point { readonly x: int; readonly y: float64; readonly name: string }
export function shift(p: Point, d: { readonly by: bigint; readonly on: boolean }): int
  requires p.x >= 0 && p.x <= 100 && p.y >= 0;
  requires !d.on || p.name.length > 0;
  ensures result >= p.x;
{
  return d.on ? p.x + 1 : p.x;
}`;

test('shorthand fields and shorthand record arguments are lowered by name', async () => {
  const source = `
interface Point { readonly x: int; readonly y: int }
function g(a: Point, b: { readonly p: Point; readonly n: int }): int
  requires -9 < a.x && a.x < 9 && -9 < b.p.y && b.p.y < 9 && -9 < b.n && b.n < 9;
  ensures result === a.x + b.p.y + b.n;
{
  return a.x + b.p.y + b.n;
}
export function f(p: Point, x: int): int
  requires -9 < p.x && p.x < 9 && -9 < p.y && p.y < 9 && 0 <= x && x < 9;
  ensures result === p.x + p.y + x;
{
  const y = x;
  return g({ x, y: 0 }, { p, n: y });
}`;
  const report = await verify([save(source)]);
  expect(report.diagnostics).toMatchObject([{ message: 'Postcondition failed' }]);
  const fixed = await verify([save(source.replace('g({ x, y: 0 }, { p, n: y })', 'g({ x: p.x, y: 0 }, { p, n: y })'))]);
  expect(fixed).toEqual({ verified: ['g', 'f'], diagnostics: [] });
});

test('nested records pass through and imported interfaces resolve', async () => {
  save(
    "import type { int } from '@verifyscript/core';\nexport interface Point { readonly x: int; readonly y: int }",
    'ts',
  );
  const point = join(dir, `case${count - 1}.ts`);
  const source = `import type { int } from '@verifyscript/core';
import type { Point } from './${basename(point).replace('.ts', '.js')}';
type Box = { readonly min: Point; readonly max: Point };
function width(b: Box): int {
  requires(0 <= b.min.x && b.min.x <= b.max.x && b.max.x <= 100);
  ensures((result: int) => result >= 0 && result <= 100);
  return b.max.x - b.min.x;
}
export function wider(b: Box): int {
  requires(0 <= b.min.x && b.min.x <= b.max.x && b.max.x <= 100);
  ensures((result: int) => result >= 1);
  return width(b) + 1;
}`;
  const file = save("import { ensures, requires } from '@verifyscript/core';\n" + source, 'ts');
  expect(await verify([file])).toEqual({ verified: ['width', 'wider'], diagnostics: [] });
});

test('checked exports accept only own data properties of the declared type', async () => {
  const result = await compile([save(scalar)], { checkedExports: true });
  expect(result.diagnostics).toEqual([]);
  const { javascript, declarations } = result.outputs[0];
  expect(declarations).toContain('readonly x: number');
  const { shift } = await load(javascript);
  const d = { by: 1n, on: true };
  expect(shift({ x: 3, y: 0, name: 'a' }, d)).toBe(4);
  const invalid = [
    [null, d],
    [{ x: 3, y: 0 }, d],
    [{ x: 3.5, y: 0, name: 'a' }, d],
    [
      {
        get x() {
          return 3;
        },
        y: 0,
        name: 'a',
      },
      d,
    ],
    [Object.assign(Object.create({ x: 3 }), { y: 0, name: 'a' }), d],
    [
      { x: 3, y: 0, name: 'a' },
      { by: 1, on: true },
    ],
    [{ x: 3, y: 0, name: 'a' }, 7],
    [{ x: 3, y: 0n, name: 'a' }, d],
  ];
  for (const [p, q] of invalid) expect(() => shift(p, q)).toThrow(/invalid argument/);
  expect(() => shift({ x: 3, y: 0, name: '' }, d)).toThrow(/precondition failed/);
});

test('checked exports check nested records before their fields', async () => {
  const source = `
type Box = { readonly min: { readonly x: number }; readonly max: { readonly x: number } };
export function width(b: Box): number
  requires 0 <= b.min.x && b.min.x <= b.max.x && b.max.x <= 100;
{
  return b.max.x - b.min.x;
}`;
  const result = await compile([save(source)], { checkedExports: true });
  expect(result.diagnostics).toEqual([]);
  const { width } = await load(result.outputs[0].javascript);
  expect(width({ min: { x: 1 }, max: { x: 4 } })).toBe(3);
  expect(() => width({ min: null, max: { x: 4 } })).toThrow(/invalid argument b.min/);
  expect(() =>
    width({
      min: { x: 1 },
      get max() {
        return { x: 4 };
      },
    }),
  ).toThrow(/invalid argument b.max/);
});

test('JSDoc typedefs and TypeScript interfaces work as record parameters', async () => {
  const js = save(
    `/** @typedef {{ readonly x: int, readonly y: int }} Point */
/**
 * @param {Point} p
 * @returns {int}
 * @requires 0 <= p.x && p.x <= 10 && 0 <= p.y && p.y <= 10
 * @ensures result <= 20
 */
export function sum(p) {
  return p.x + p.y;
}
/**
 * @param {int} n
 * @returns {int}
 * @requires 0 <= n && n <= 10
 * @ensures result <= 20
 */
export function twice(n) {
  return sum({ x: n, y: n });
}`,
    'js',
  );
  const ts = save(
    `import { ensures, requires, type int } from '@verifyscript/core';
export interface Point { readonly x: int; readonly y: int }
export function sum(p: Point): int {
  requires(0 <= p.x && p.x <= 10 && 0 <= p.y && p.y <= 10);
  ensures((result: int) => result <= 19);
  return p.x + p.y;
}`,
    'ts',
  );
  expect(await verify([js])).toEqual({ verified: ['sum', 'twice'], diagnostics: [] });
  const report = await verify([ts]);
  expect(report.diagnostics).toMatchObject([{ message: 'Postcondition failed' }]);
  const model = report.diagnostics[0].counterexample!;
  expect(Number(model['p.x']) + Number(model['p.y'])).toBeGreaterThan(19);
});

test.each([
  ['optional record', '{ readonly x?: { readonly y: number } }', 'p.x!.y', 'p.x can be undefined'],
  ['array of index signatures', '{ readonly [k: string]: number }[]', '1', 'Index signatures are unsupported here'],
  ['__proto__ key', '{ readonly __proto__: number }', 'p.__proto__', 'other than __proto__'],
  ['empty record', '{}', '1', 'at least one field'],
])('rejects a record parameter with %s', async (_, type, value, message) => {
  const report = await verify([save(`export function f(p: ${type}): number { return ${value}; }`)]);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.map((d) => d.message).join('\n')).toContain(message);
});

test('assumes a range-refined record field on input and checks it at calls', async () => {
  const file = save(
    `/** @typedef {{ readonly x: NonNegativeInteger, readonly at: { readonly share: NormalizedFloat } }} P */
/** @param {P} p
 * @returns {int}
 * @ensures result >= 0 && p.at.share <= 1
 */
export function f(p) { return p.x; }
/** @param {P} p
 * @returns {int}
 * @ensures result >= 1
 */
export function strict(p) { return p.x; }
/** @returns {int} */
export function good() { return f({ x: 3, at: { share: 0.5 } }); }
/** @param {int} x
 * @returns {int}
 */
export function negative(x) { return f({ x, at: { share: 0.5 } }); }
/** @param {number} share
 * @returns {int}
 */
export function wide(share) { return f({ x: 3, at: { share } }); }
/** @param {{ readonly x: int, readonly at: { readonly share: number } }} q
 * @returns {int}
 */
export function forwarded(q) { return f(q); }
`,
    'js',
  );
  const report = await verify([file]);
  expect(report.verified).toEqual(['f', 'good']);
  expect(report.diagnostics.map((d) => [d.message, d.line])).toEqual([
    ['Postcondition failed', 9],
    ['Precondition failed calling f', 17],
    ['Precondition failed calling f', 21],
    ['Precondition failed calling f', 25],
  ]);
  expect(report.diagnostics[0]).toMatchObject({ counterexample: { 'p.x': '0', $result: '0' } });
});

test.each([
  ['a mutable destructuring pattern', 'let {x} = p; return x;', 'Names for the fields of an object must be const'],
  ['missing literal field', 'return g({ x: 1 });', 'TS2345'],
  ['extra literal field', 'return g({ x: 1, y: 2, z: 3 });', 'TS2353'],
  ['spread argument', 'return g({ ...p });', 'Expected a named data field'],
  ['record of another shape', 'return g(r);', 'TS2345'],
  ['computed literal key', "return g({ ['x']: 1, y: 2 });", 'Expected a named data field'],
  ['binary64 field for an int field', 'return g(w);', 'Record argument needs field x of type number'],
])('rejects %s', async (_, body, message) => {
  const source = `type P = { readonly x: int; readonly y: int };
function g(p: P): number requires -9 < p.x && p.x < 9; { return p.x; }
function h(): P { return { x: 1, y: 2 }; }
export function f(p: P, r: { readonly x: number }, w: { readonly x: float64; readonly y: float64 }): number requires -9 < p.x && p.x < 9 && -9 < r.x && r.x < 9; { ${body} }`;
  const report = await verify([save(source)]);
  expect(report.verified).not.toContain('f');
  expect(report.diagnostics.map((d) => d.message).join('\n')).toContain(message);
});

test('a scalar that is read from a field can be compared', async () => {
  const source = `type P = { readonly name: string; readonly at: { readonly tag: string } };
/** @ensures result === (p.name.length === 0) */
export function empty(p: P): boolean { return p.name.length === 0; }
/** @ensures result === (p.at.tag.length !== p.name.length) */
export function differ(p: P): boolean { return p.at.tag.length !== p.name.length; }
/** @requires ps.length > 0
 * @ensures result === (3 === ps[0].name.length) */
export function first(ps: readonly P[]): boolean { return ps[0].name.length === 3; }
export function initial(p: P): boolean { return p.name !== '' && p.name[0] === 'x'; }
/** @ensures result */
export function wrong(p: P): boolean { return p.name.length === 0; }`;
  const report = await verify([save(source, 'ts')]);
  expect(report.verified).toEqual(['empty', 'differ', 'first', 'initial']);
  expect(report.diagnostics.map((d) => d.message)).toEqual(['Postcondition failed']);
});

test('a record call used as an argument still has to satisfy the precondition', async () => {
  const report = await verify([
    save(`type P = { readonly x: int; readonly y: int };
function g(p: P): number requires -9 < p.x && p.x < 9; { return p.x; }
function h(): P { return { x: 1, y: 2 }; }
function outside(): P { return { x: 12, y: 2 }; }
export function f(): number { return g(h()); }
export function bad(): number { return g(outside()); }`),
  ]);
  expect(report.verified).toContain('f');
  expect(report.verified).not.toContain('bad');
  expect(report.diagnostics.map((d) => d.message).join(' ')).toMatch(/precondition/i);
});

test('two empty parameter patterns keep their own field types and evaluate both arguments', async () => {
  const source = `export function zero({}: {a: bigint}, {}: {a: boolean}): bigint
    ensures result === 0n;
    {return 0n;}
    export function run(n: bigint): bigint
    ensures result === 0n;
    {return zero({a: n}, {a: true});}`;
  const report = await verify([save(source)]);
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toEqual(['zero', 'run']);
  expect((await verify([save(source.replace('a: true', 'a: 1n / n === 1n'))])).diagnostics[0]?.message).toContain(
    'Division by zero',
  );
});

test('checked exports guard unread arrays and optional records, including their numeric ranges', async () => {
  const file = save(
    `import type { uint8 } from '@verifyscript/core';
/** @ensures result >= 0 */
export function g(o: { readonly xs: readonly uint8[]; readonly ys?: readonly uint8[] }): number {
  return o.xs.length;
}
/** @ensures result === o.a */
export function f(o: { readonly a: uint8; readonly d?: { readonly e: uint8 } | null }): number {
  return o.a;
}
/** @ensures result === 1 */
export function required(o: { readonly ys: readonly { readonly n: uint8 }[] }): number {
  return 1;
}
/** @ensures result === 2 */
export function nested(o: { readonly data: { readonly xs: readonly uint8[] } }): number {
  return 2;
}`,
    'ts',
  );
  const result = await compile([file], { checkedExports: true });
  expect(result.diagnostics).toEqual([]);
  const { javascript, arrayScans } = result.outputs[0];
  const { g, f, required, nested } = await load(javascript);
  expect(g({ xs: [] })).toBe(0);
  expect(g({ xs: [1], ys: undefined })).toBe(1);
  expect(g({ xs: [], ys: [0, 255] })).toBe(0);
  for (const ys of [7, null, [300], Array(1)]) expect(() => g({ xs: [], ys })).toThrow(/invalid argument o.ys/);
  expect(() =>
    g({
      xs: [],
      get ys() {
        throw new Error('getter ran');
      },
    }),
  ).toThrow(/invalid argument o.ys/);
  expect(f({ a: 1 })).toBe(1);
  for (const d of [undefined, null, { e: 255 }]) expect(f({ a: 1, d })).toBe(1);
  for (const d of [7, {}, { e: 300 }]) expect(() => f({ a: 1, d })).toThrow(/invalid argument o.d/);
  expect(required({ ys: [{ n: 255 }] })).toBe(1);
  for (const o of [{}, { ys: 7 }, { ys: [{ n: -1 }] }]) expect(() => required(o)).toThrow(/invalid argument o.ys/);
  expect(nested({ data: { xs: [0] } })).toBe(2);
  for (const data of [{}, { xs: 7 }, { xs: [300] }])
    expect(() => nested({ data })).toThrow(/invalid argument o.data.xs/);
  expect(arrayScans).toEqual(['g.o.xs', 'g.o.ys', 'required.o.ys', 'nested.o.data.xs']);
});

test('a let can switch between object parameters in JavaScript', async () => {
  const source = `/** @typedef {{ size: number }} Item */
  /**
   * @param {Item} first
   * @param {Item} second
   * @param {boolean} useSecond
   * @returns {number}
   * @ensures target: useSecond || Object.is(result, first.size)
   * @ensures !useSecond || Object.is(result, second.size)
   */
  export function sizeOf(first, second, useSecond) {
    let item = first;
    if (useSecond) item = second;
    return item.size;
  }`;
  expect(await verify([save(source, 'js')])).toEqual({ verified: ['sizeOf'], diagnostics: [] });
  const wrong = source.replace('useSecond || Object.is(result, first.size)', 'Object.is(result, first.size)');
  const result = await verify([save(wrong, 'js')]);
  expect(result.diagnostics).toMatchObject([
    {
      clause: 'target',
      line: 7,
      message: 'Postcondition failed',
      counterexample: { useSecond: 'true' },
    },
  ]);
});

test('a saved record keeps the original parameter after reassignment', async () => {
  const source = `type T = { size: bigint };
  /** @ensures result === first.size + second.size */
  export function sum(first: T, second: T): bigint {
    let current = first;
    const saved = current;
    current = second;
    return saved.size + current.size;
  }`;
  expect(await verify([save(source, 'ts')])).toEqual({ verified: ['sum'], diagnostics: [] });
});

test('a native let can read a field of an object parameter', async () => {
  const source = `type P = { readonly x: int; readonly y: int };
  export function f(p: P): int ensures result === p.x; { let q = p; return q.x; }`;
  expect(await verify([save(source)])).toEqual({ verified: ['f'], diagnostics: [] });
});

test('quoted JavaScript fields work in a return and a parameter', async () => {
  const body = `/**
 * @param {number} start
 * @param {number} end
 * @returns {{ start: number, end: number }}
 * @ensures Object.is(result.start, start) && Object.is(result.end, end)
 */
export function view(start, end) {
  return { 'start': start, 'end': end };
}
/**
 * @param {{ 'accept-version': string }} headers
 * @returns {string}
 * @ensures result === headers['accept-version']
 */
export function versionOf(headers) {
  return headers['accept-version'];
}`;
  expect(await verify([save(body, 'js')])).toMatchObject({ verified: ['view', 'versionOf'], diagnostics: [] });
});

test.each(['__proto__', 'a.b'])('rejects unsafe quoted key %s', async (key) => {
  const source = `/** @ensures result === p['${key}'] */
 export function f(p:{'${key}':string}):string{return p['${key}'];}`;
  expect((await verify([save(source, 'ts')])).diagnostics).toMatchObject([
    { message: expect.stringContaining('plain field name') },
  ]);
});
