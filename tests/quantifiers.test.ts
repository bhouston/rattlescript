import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { exists, forall } from '../packages/core/src/annotations.js';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'rattlescript-quantifiers-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function check(source: string) {
  const file = join(dir, 'quantified.rts');
  writeFileSync(file, source);
  return verify([file], { numericMode: 'safe-integer' });
}

test('uses half-open intervals including empty and reversed ranges', async () => {
  const report = await check(`
    function bounds(n: number): number
      ensures forall(n, n, i => i !== i);
      ensures !exists(1, 0, i => i === i);
      ensures forall(-2, 1, i => i < 1 && i >= -2);
      ensures exists(-2, 1, i => i === 0);
    { return n; }`);
  expect(report.diagnostics).toEqual([]);
}, 30_000);

test('proves a quantified loop invariant for the visited prefix', async () => {
  const report = await check(`
    function scan(xs: readonly bigint[]): number
      ensures forall(0, result, j => xs[j] === 0n);
    {
      let i = 0;
      while (i < xs.length && xs[i] === 0n)
        invariant 0 <= i && i <= xs.length;
        invariant forall(0, i, j => xs[j] === 0n);
        decreases xs.length - i;
      {
        i = i + 1;
      }
      return i;
    }`);
  expect(report.diagnostics).toEqual([]);
});

test('nests binders and expands specifications under an outer variable', async () => {
  const report = await check(`
    spec function below(i: number, n: number): boolean {
      return exists(0, n, j => i === j);
    }
    function check(n: number): number
      ensures forall(0, n, i => below(i, n));
    { return n; }`);
  expect(report.diagnostics).toEqual([]);
});

test('keeps safe array element semantics under forall and exists', async () => {
  const report = await check(`
    function bounded(xs: readonly number[]): number
      ensures forall(0, xs.length, i => xs[i] <= 9007199254740991);
      ensures !exists(0, xs.length, i => xs[i] < -9007199254740991);
    { return xs.length; }`);
  expect(report.diagnostics).toEqual([]);
});

test('instantiates a quantified precondition at a symbolic index', async () => {
  const report = await check(`
    function pick(xs: readonly number[], i: number): number
      requires 0 <= i && i < xs.length;
      requires forall(0, xs.length, k => xs[k] >= 0);
      ensures result >= 0;
    { return xs[i]; }`);
  expect(report.diagnostics).toEqual([]);
});

test.each([
  ['forall(0, 1, i => i > 0)', 'Postcondition failed'],
  ['exists(0, 1, i => i === 1)', 'Postcondition failed'],
  ['exists(0, 2, i => i === 0 || xs[i] === 0n)', 'Array index out of bounds'],
  ['forall(0, 2, i => exists(0, i, j => xs[j] === 0n))', 'Array index out of bounds'],
  ['forall(0, 2, i => i + 9007199254740991 > 0)', 'Unsafe integer arithmetic'],
  ['exists(0, 1, i => 1n / 0n === 0n)', 'Division by zero'],
])('checks predicate and definedness in %s', async (predicate, message) => {
  const report = await check(`
    function bad(xs: readonly bigint[]): bigint
      ensures ${predicate};
    { return 0n; }`);
  expect(report.diagnostics[0]?.message).toBe(message);
});

test('honors short-circuit guards inside empty and nonempty ranges', async () => {
  const report = await check(`
    function guards(xs: readonly bigint[]): bigint
      ensures forall(0, 0, i => 1n / 0n === 0n);
      ensures forall(0, 1, i => i >= xs.length || xs[i] === xs[i]);
    { return 0n; }`);
  expect(report.diagnostics).toEqual([]);
});

test('fails closed when nested quantifier depth exceeds the budget', async () => {
  let formula = 'true';
  for (let i = 0; i < 9; i++) formula = `forall(0, 1, x${i} => ${formula})`;
  const report = await check(`
    function deep(): boolean
      ensures ${formula};
    { return true; }`);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]?.message).toBe('Quantifier budget exceeded');
});

test('counts repeated spec expansions against the quantifier budget', async () => {
  const clauses = Array.from({ length: 65 }, () => 'ensures yes();').join('\n');
  const report = await check(`
    spec function yes(): boolean {return forall(0, 1, i => i === 0);}
    function repeated(): boolean
      ${clauses}
    {return true;}`);
  expect(report.verified).not.toContain('repeated');
  expect(report.diagnostics[0]?.message).toBe('Quantifier budget exceeded');
});

test('uses a quantified callee summary with the actual array argument', async () => {
  const report = await check(`
    function bound(xs: readonly number[]): number
      ensures forall(0, xs.length, i => xs[i] <= result);
    {return 9007199254740991;}
    function caller(data: readonly number[], i: number): number
      requires 0 <= i && i < data.length;
      ensures data[i] <= result;
    { return bound(data); }`);
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toEqual(['bound', 'caller']);
});

test('a negative-zero lower bound cannot strengthen the runtime precondition', async () => {
  const file = join(dir, 'positive.ts');
  writeFileSync(
    file,
    `
    import { requires, ensures, forall, type int } from '@rattlescript/core';
    export function positive(x: int): int {
      requires(forall(-0, 1, i => !Object.is(i, 0) || x > 0));
      ensures((result: int) => result > 0);
      return x;
    }`,
  );
  const x = -5;
  expect(forall(-0, 1, (i) => !Object.is(i, 0) || x > 0)).toBe(true);
  const report = await verify([file], { numericMode: 'safe-integer' });
  expect(report.verified).toEqual([]);
  expect(report.diagnostics).toMatchObject([{ message: 'Postcondition failed' }]);
});

test('a quantified index retains -0 only on the first iteration', async () => {
  const report = await check(`
    function good(start: int): int
      ensures forall(start, 1, i => i !== 0 || Object.is(i, -0) === Object.is(start, -0));
    {return start;}
    function bad(start: int): int
      ensures forall(start, 1, i => i !== 0 || Object.is(i, 0) === Object.is(start, -0));
    {return start;}`);
  expect(report.verified).toEqual(['good']);
  expect(report.diagnostics).toMatchObject([{ message: 'Postcondition failed' }]);
});

test.each(['-0', '0', '-1', '1'])('runtime and symbolic quantifiers agree from %s to 1', async (lower) => {
  const start = Number(lower);
  const all = forall(start, 1, (i) => i !== 0 || Object.is(i, -0));
  const some = exists(start, 1, (i) => Object.is(i, -0));
  const report = await check(`
    function literal(): int
      ensures forall(${lower}, 1, i => i !== 0 || Object.is(i, -0)) === ${all};
      ensures exists(${lower}, 1, i => Object.is(i, -0)) === ${some};
    {return 0;}
    function symbolic(start: int): int
      requires Object.is(start, ${lower});
      ensures forall(start, 1, i => i !== 0 || Object.is(i, -0)) === ${all};
      ensures exists(start, 1, i => Object.is(i, -0)) === ${some};
    {return start;}`);
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toEqual(['literal', 'symbolic']);
});

test('reports the signed-zero assertion that throws at runtime', async () => {
  const report = await check(`
    function checkZero(start: int): boolean {
      assert forall(start, 1, i => i !== 0 || Object.is(i, 0));
      return true;
    }`);
  expect(report.diagnostics).toMatchObject([{ message: 'Assertion failed', counterexample: { start: '-0' } }]);
});

test('a rule of all elements about floats has an example, in which the elements are one value', async () => {
  const file = join(dir, 'alike.ts');
  writeFileSync(
    file,
    `/** @requires items.length > 0 && items.every((i) => Number.isInteger(i.count) && i.count >= 1)
 * @ensures result >= 1 */
export function first(items: readonly { count: number }[]): number { return items[0]!.count; }
/** @requires xs.length >= 2 && xs.every((v) => Number.isInteger(v) && v >= 1)
 * @ensures result */
export function differ(xs: readonly number[]): boolean { return xs[0]! !== xs[1]!; }
/** @requires xs.length >= 2 && xs.every((v, i) => v === i)
 * @ensures xs[0] === xs[1] */
export function byIndex(xs: readonly number[]): number { return 1; }`,
  );
  const { verified, diagnostics } = await verify([file]);
  expect(verified).toEqual(['first']);
  // A rule that reads the index is not one rule for all elements, so this search does not use it.
  const found = diagnostics.map((d) => [d.line, d.message.startsWith('Postcondition failed')]);
  expect(found).toContainEqual([5, true]);
  const { xs } = diagnostics.find((d) => d.line === 5)!.counterexample!;
  const [a, b] = JSON.parse(xs!) as number[];
  expect(a).toBe(b);
  expect(Number.isInteger(a) && a! >= 1).toBe(true);
}, 120_000);
