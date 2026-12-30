import { expect, test } from 'vitest';
import { checker } from './adversarial-helpers.js';

const check = checker('verifyscript-whole-number-arrays-');
const run = async (code: string) => {
  const { verified, diagnostics } = await check(`import type { int } from '@verifyscript/core';\n${code}`, {}, 'ts');
  return { verified, messages: diagnostics.map((d) => d.message) };
};

test('an array that starts with integers gets any number', async () => {
  const report = await run(`
    /** @ensures result === 0.5 */
    export function pushed(): number { const a = [1]; a.push(0.5); return a[1]!; }
    /** @ensures Object.is(result, x) */
    export function parameter(x: number): number { const a = [1]; a.push(x); return a[1]!; }
    /** @ensures Object.is(result, c ? x : 2) */
    export function chosen(c: boolean, x: number): number { const a = [1]; a.push(c ? x : 2); return a[1]!; }
    /** @ensures result === 0.5 */
    export function stored(): number { const a = [1, 2]; a[0] = 0.5; return a[0]!; }
    /** @ensures result === 0.5 */
    export function replaced(): number { let a = [1]; a = [2, 0.5]; return a[1]!; }
    /** @ensures result === 0.5 */
    export function literal(): number { const a = [1, 0.5]; return a[1]!; }
    /** @ensures Object.is(result, x) */
    export function chained(x: number): number { const a = [1]; const b = [2]; b.push(x); a.push(b[1]!); return a[1]!; }
    /** @ensures Object.is(result, x) */
    export function shadowed(x: number): number { const a = [1]; { const a = [2]; a.push(x); return a[1]!; } }
    /** @ensures result === 0.5 */
    export function spread(): number { const a = [1]; const b = [0.5]; const c = [...a, ...b]; return c[1]!; }
    /** @ensures result.length === 2 && result[0] === 1 && result[1] === 2 */
    export function returned(): number[] { const a = [1]; a.push(2); return a; }
    /** @ensures result.length === 1 && result[0] === 1 */
    export function sliced(): number[] { const a = [3, 1]; const b = a.slice(1); return b; }
    /** @ensures result.length === 3 && result[0]! <= result[1]! */
    export function sorted(): number[] { const a = [3, 1]; a.push(0.5); a.sort((x, y) => x - y); return a; }
    /** @ensures result[0]! <= result[1]! */
    export function sortedValue(): number[] { const a = [3, 1]; return a.sort((x, y) => x - y); }
    /** @ensures result === 0.5 */
    export function row(): number { const a = [[1, 2]]; a.push([0.5, 1]); return a[1]![0]!; }
    export class Box {
      /** @ensures Object.is(result, x) */
      method(x: number): number { const a = [1]; a.push(x); return a[1]!; }
    }
  `);
  expect(report.messages).toEqual([]);
  expect(report.verified).toHaveLength(15);
});

test('a field of new objects that starts at an integer gets any number', async () => {
  const report = await run(`
    /** @ensures Object.is(result, x) */
    export function nested(x: number): number { const a = [{ p: { v: 1 } }]; a.push({ p: { v: x } }); return a[1]!.p.v; }
    /** @requires xs.length === 3
     * @ensures Object.is(result, xs[2]!) */
    export function otherField(xs: readonly number[], x: number): number {
      const a = [{ v: 1, id: 1 }];
      a.push({ v: x, id: 2 });
      return xs[a[1]!.id]!;
    }
    /** @ensures Object.is(result, x) */
    export function spread(x: number): number { const a = [{ v: 1 }]; const b = [...a, { v: x }]; return b[1]!.v; }
    /** @ensures result.length === 2 && Object.is(result[1]!.v, x) */
    export function returned(x: number): { v: number }[] { const a = [{ v: 1 }]; a.push({ v: x }); return a; }
    /** @ensures result.length === 2 && result[1]!.v === 2 */
    export function integers(): { v: number }[] { const a = [{ v: 1 }]; a.push({ v: 2 }); return a; }
  `);
  expect(report).toEqual({ verified: ['nested', 'otherField', 'spread', 'returned', 'integers'], messages: [] });
});

test('claims that hold only for integers fail for such an array', async () => {
  const report = await run(`
    /** @ensures Number.isInteger(result) */
    export function whole(x: number): number { const a = [1]; a.push(x); return a[1]!; }
    /** @ensures !Object.is(result, -0) */
    export function negative(x: number): number { const a = [1]; a.push(x); return a[1]!; }
    /** @ensures result === result */
    export function none(x: number): number { const a = [{ v: 1 }]; a.push({ v: x }); return a[1]!.v; }
    /** @ensures result === 0 */
    export function rounded(): number { const a = [1]; a[0] = 0.5; return a[0]!; }
    /** @ensures result === 7 */
    export function snapshot(): number { const a = [1]; const b = [...a, 0.5]; a[0] = 7; return b[0]!; }
    /** @ensures result[1] === 1 */
    export function returned(): number[] { const a = [1]; a.push(2); return a; }
    /** @ensures result[0] === 3 */
    export function sorted(): number[] { const a = [3, 1]; return a.sort((x, y) => x - y); }
    /** @ensures result === 1 */
    export function row(): number { const a = [[1, 2]]; a.push([0.5, 1]); return a[1]![0]!; }
  `);
  expect(report.verified).toEqual([]);
  expect(report.messages).toHaveLength(8);
  for (const message of report.messages) expect(message).toMatch(/^Postcondition failed/);
});

test('code that needs an integer still gets a proven one', async () => {
  const valid = await run(`
    /** @requires Number.isSafeInteger(x) && x >= 0 && x < ys.length
     * @ensures true */
    export function index(x: number, ys: readonly number[]): number { const a = [0]; a.push(x); return ys[a[1]!]!; }
    /** @ensures result === 1 */
    export function remainder(): number { const a = [7]; a.push(2); return a[0]! % a[1]!; }
  `);
  expect(valid).toEqual({ verified: ['index', 'remainder'], messages: [] });
  const invalid = await run(`
    /** @requires ys.length === 5
     * @ensures true */
    export function index(x: number, ys: readonly number[]): number { const a = [0]; a.push(x); return ys[a[1]!]!; }
    /** @ensures true */
    export function declared(x: number): number { const a: int[] = [1]; a.push(x); return a[1]!; }
    /** @ensures true */
    export function field(x: number): number { const a: { v: int }[] = [{ v: 1 }]; a.push({ v: x }); return a[1]!.v; }
  `);
  expect(invalid.verified).toEqual([]);
  expect(invalid.messages).toHaveLength(3);
  for (const message of invalid.messages) expect(message).toMatch(/^Conversion to int requires a safe integer/);
});

test('a function that returns its array cannot get one that still changes', async () => {
  const report = await run(`
    /** @ensures result.length === xs.length */
    export function same(xs: readonly { v: number }[]): readonly { v: number }[] { return xs; }
    /** @ensures result === 1 */
    export function alias(): number { const a = [{ v: 1 }]; const b = same(a); a.push({ v: 2 }); return b.length; }
  `);
  expect(report.verified).toEqual(['same']);
  expect(report.messages).toEqual([
    'A mutable local array cannot be passed to a function that returns an array. Pass a copy made with slice',
  ]);
});

test.each([
  ['strings', 'xs: readonly string[]', 'const x = xs[i]!;', 'Array index out of bounds'],
  ['a changed array', 'xs: string[]', "xs[i] = 'a';", 'Type invariant failed: array index in bounds'],
  ['bytes', 'xs: Uint8Array', 'const x = xs[i]!;', 'Read out of bounds: indexed read'],
  ['a text', 'xs: string', 'const x: string = xs[i]!;', undefined],
])('an integer from 0 to the length of %s is an index', async (_, params, body, message) => {
  const within = 'Number.isInteger(i) && 0 <= i && i < xs.length';
  const code = (requires: string, ensures = 'true') => `/** @requires ${requires}
    * @ensures ${ensures} */
    export function f(${params}, i: number): number { ${body} return i; }`;
  expect(await run(code(within, 'result === i'))).toEqual({
    verified: ['f'],
    messages: [],
  });
  expect(await run(code(within, '!Object.is(result, -0)'))).toEqual({
    verified: [],
    messages: ['Postcondition failed'],
  });
  if (!message) return;
  for (const requires of [
    'Number.isInteger(i) && 0 <= i && i <= xs.length',
    '-1 <= i && Number.isInteger(i) && i < xs.length',
  ])
    expect(await run(code(requires))).toEqual({ verified: [], messages: [message] });
});
