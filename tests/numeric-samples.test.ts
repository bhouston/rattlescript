import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
import { numbersWithin } from '../packages/ir/src/generated-inputs.js';
import { boundedSamples, numericSample } from '../packages/ir/src/numeric-samples.js';
import type { Expr, Fn } from '../packages/ir/src/ir.js';

const directory = mkdtempSync(join(tmpdir(), 'numeric-samples-'));
afterAll(() => rmSync(directory, { force: true, recursive: true }));

test('checks a nonfinite endpoint against the original lerp obligation', async () => {
  const path = join(directory, 'lerp.ts');
  writeFileSync(
    path,
    `/**
 * @requires 0 <= a && a <= b && 0 <= t && t <= 1
 * @ensures a <= result && result <= b
 */
export function lerp(a:number,b:number,t:number):number{return a+(b-a)*t;}`,
  );
  const { diagnostics } = await verify([path]);
  expect(diagnostics[0]?.counterexample).toEqual({ a: '0', b: 'Infinity', t: '0', $result: 'NaN' });
});

test('tries equal inputs and respects the denominator guard', async () => {
  const path = join(directory, 'percent.ts');
  writeFileSync(
    path,
    `/**
 * @requires 0 <= part && part <= whole && whole > 0
 * @ensures result >= 0 && result <= 100
 */
export function percent(part:number,whole:number):number{return part/whole*100;}`,
  );
  const { diagnostics } = await verify([path]);
  expect(diagnostics[0]?.counterexample).toEqual({ part: 'Infinity', whole: 'Infinity', $result: 'NaN' });
});

test('seeded samples reach an open interval and skip unsupported expressions', () => {
  const loc = { file: 'probe', line: 1, column: 1 };
  const x: Expr = { kind: 'var', name: 'x', loc };
  const literal = (value: number): Expr => ({ kind: 'literal', value, loc });
  const bin = (op: string, left: Expr, right: Expr): Expr => ({ kind: 'binary', op, left, right, loc });
  const fn: Fn = {
    name: 'probe',
    loc,
    lemma: false,
    spec: false,
    params: [{ name: 'x', sort: 'float64' }],
    sort: 'float64',
    requires: [bin('&&', bin('>', x, literal(0.1)), bin('<', x, literal(0.9)))],
    body: [{ kind: 'return', expr: bin('-', x, literal(1)), loc }],
    ensures: [{ result: 'r', expr: bin('>=', { kind: 'var', name: 'r', loc }, literal(0)) }],
  };
  expect(numericSample(fn)).toBeUndefined();
  const [sample] = boundedSamples(fn, loc);
  expect(sample?.row[0]).toBeGreaterThan(0.1);
  expect(sample?.row[0]).toBeLessThan(0.9);
  expect(boundedSamples(fn, loc)).toEqual([sample]);
  expect(boundedSamples(fn, { ...loc, line: 2 })).toEqual([]);
  expect(boundedSamples({ ...fn, requires: [bin('%', x, x)] }, loc)).toEqual([]);
});

test('draws numbers inside limits, also between parameters', () => {
  const names = ['c', 'b', 'a', 'i'];
  const limits = [
    { left: 'a', op: '<', right: 'b' },
    { left: 'c', op: '>=', right: 'b' },
    { left: 'c', op: '<', right: 10 },
    { left: 0, op: '<', right: 'a' },
    { left: 'i', op: '>', right: 'a' },
    { left: 'i', op: '<=', right: 12.5 },
  ];
  const draw = numbersWithin(names, limits, new Set(['i']), 7);
  const rows = Array.from({ length: 500 }, draw);
  for (const [c, b, a, i] of rows as [number, number, number, number][]) {
    expect(0 < a && a < b && b <= c && c < 10 && a < i && i <= 12).toBe(true);
    expect(Number.isInteger(i)).toBe(true);
  }
  // The values next to a strict limit, with others that differ
  expect(rows.filter(([c]) => c === 9.999999999999998).length).toBeGreaterThan(10);
  expect(rows.some(([, , a]) => a === Number.MIN_VALUE)).toBe(true);
  expect(new Set(rows.map(([c]) => c)).size).toBeGreaterThan(300);
  const again = numbersWithin(names, limits, new Set(['i']), 7);
  expect(Array.from({ length: 500 }, again)).toEqual(rows);
});

test('finds a violation that needs one number at its limit and random others', async () => {
  const path = join(directory, 'limits.js');
  const parameters = `/** @param {number} a
 * @param {number} b
 * @param {number} t
 * @returns {number}
 * @requires 0 <= a && a <= b && b <= 1000 && 0 <= t && t <= 1`;
  writeFileSync(
    path,
    `${parameters}
 * @ensures result >= 0
 * @ensures result <= b */
export function steps(a, b, t) {
  if (t < 0.25) return a;
  const d = b - a;
  let r = d * t;
  r = a + r;
  return r;
}
${parameters}
 * @ensures a <= result && result <= b */
export function clamped(a, b, t) { return Math.min(b, Math.max(a, a + (b - a) * t)); }`,
  );
  const { verified, diagnostics } = await verify([path]);
  expect(verified).toEqual(['clamped']);
  expect(diagnostics).toMatchObject([{ message: 'Postcondition failed', line: 7, counterexample: { t: '1' } }]);
  const { a, b, t, $result } = Object.fromEntries(
    Object.entries(diagnostics[0]!.counterexample!).map(([name, value]) => [name, Number(value)]),
  ) as Record<'a' | 'b' | 't' | '$result', number>;
  expect(diagnostics[0]!.abstract).toBeUndefined();
  expect(a + (b - a) * t).toBe($result);
  expect($result).toBeGreaterThan(b);
}, 120_000);

test('narrows a sum and a scaled parameter, then checks the original rounded expressions', () => {
  const loc = { file: 'bounds', line: 1, column: 1 };
  const literal = (value: number): Expr => ({ kind: 'literal', value, loc });
  const variable = (name: string): Expr => ({ kind: 'var', name, loc });
  const bin = (op: string, left: Expr, right: Expr): Expr => ({ kind: 'binary', op, left, right, loc });
  const a = variable('a'),
    b = variable('b');
  const fn: Fn = {
    name: 'bounds',
    loc,
    lemma: false,
    spec: false,
    params: [
      { name: 'a', sort: 'float64' },
      { name: 'b', sort: 'float64' },
    ],
    sort: 'float64',
    requires: [
      bin('<', { kind: 'math', method: 'abs', args: [a], loc }, literal(1)),
      bin('>', a, literal(0.99)),
      bin('<=', bin('+', a, b), literal(10)),
      bin('>=', bin('*', b, literal(2)), literal(18)),
    ],
    body: [{ kind: 'return', expr: b, loc }],
    ensures: [{ result: 'r', expr: bin('<', variable('r'), literal(9)) }],
  };
  const [x, y] = boundedSamples(fn, loc)[0]!.row as number[];
  expect(x > 0.99 && Math.abs(x) < 1 && x + y <= 10 && y * 2 >= 18).toBe(true);
  expect(boundedSamples({ ...fn, requires: [...fn.requires, bin('>', b, literal(20))] }, loc)).toEqual([]);
});

test.each(['ceil', 'floor'] as const)('rounding a logarithm with %s has a reproducible counterexample', async (op) => {
  const path = join(directory, op + '.ts');
  writeFileSync(
    path,
    `/** @ensures target: result ${op === 'ceil' ? '>=' : '<='} x
 * @requires x >= 1 && x <= 2147483648 */
export function power(x: number) { return 2 ** Math.${op}(Math.log2(x)); }`,
  );
  const { diagnostics } = await verify([path]);
  expect(diagnostics).toMatchObject([
    { line: 1, clause: 'target', message: expect.stringMatching(/^Postcondition failed/) },
  ]);
  const { x, $result } = diagnostics[0]!.counterexample!;
  expect(Number(x)).toBeGreaterThanOrEqual(1);
  expect(Number(x)).toBeLessThanOrEqual(2147483648);
  const actual = 2 ** Math[op](Math.log2(Number(x)));
  expect(Number($result)).toBe(actual);
  expect(op === 'ceil' ? actual < Number(x) : actual > Number(x)).toBe(true);
});

test('rounding the log of a number at least one gives a power of at least one', async () => {
  const path = join(directory, 'positive.ts');
  writeFileSync(
    path,
    `/** @ensures target: result >= 1
 * @requires x >= 1 && x <= 2147483648 */
export function power(x: number) { return 2 ** Math.ceil(Math.log2(x)); }`,
  );
  const { diagnostics, verified } = await verify([path]);
  expect(diagnostics).toEqual([]);
  expect(verified).toEqual(['power']);
});
