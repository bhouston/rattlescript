import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { literal } from '../packages/core/src/regression.js';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-counterexamples-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let index = 0;
async function model(code: string) {
  const path = join(dir, ++index + '.vts');
  writeFileSync(path, code);
  const { diagnostics } = await verify([path]);
  expect(diagnostics).toHaveLength(1);
  return diagnostics[0]!;
}
const cells = (text: string) => JSON.parse(text) as number[];

test('a sum overflow shows the element and the running total', async () => {
  const d = await model(`export function sum(xs: readonly int[]): int {
    let total = 0;
    let i = 0;
    while (i < xs.length)
      invariant 0 <= i && i <= xs.length;
      decreases xs.length - i;
    { total = total + xs[i]; i = i + 1; }
    return total;
  }`);
  expect(d).toMatchObject({ message: 'Unsafe integer arithmetic', abstract: true });
  const xs = cells(d.counterexample!.xs!);
  expect(xs).toHaveLength(Number(d.counterexample!['xs.length']));
  const i = Number(d.counterexample!['i (iteration start)']);
  const sum = BigInt(d.counterexample!['total (iteration start)']!) + BigInt(xs[i]!);
  expect(sum > BigInt(Number.MAX_SAFE_INTEGER) || sum < BigInt(Number.MIN_SAFE_INTEGER)).toBe(true);
});

test('an out-of-bounds read shows the whole short array as a concrete model', async () => {
  const d = await model(`export function second(xs: readonly int[]): int
    requires xs.length > 0;
  { return xs[0] + xs[1]; }`);
  expect(d).toMatchObject({ message: 'Array index out of bounds', counterexample: { 'xs.length': '1' } });
  expect(cells(d.counterexample!.xs!)).toHaveLength(1);
  expect(d.abstract).toBeUndefined();
});

test('a long array lists only the cells read on the failing path', async () => {
  const d = await model(`export function at(xs: readonly bigint[]): bigint
    requires xs.length > 100;
    ensures result < 5n;
  { return xs[50]; }`);
  expect(d).toMatchObject({ message: 'Postcondition failed', abstract: true });
  expect(Object.keys(d.counterexample!)).toEqual(['xs.length', 'xs[50]', '$result']);
  expect(d.counterexample!['xs[50]']).toBe(d.counterexample!.$result);
});

test('an invariant failure shows the state before and after the arbitrary iteration', async () => {
  const d = await model(`export function count(n: int): int
    requires n >= 0 && n <= 1000;
  {
    let i = 0;
    let k = 0;
    while (i < n)
      invariant 0 <= i && i <= n && k === i;
      decreases n - i;
    { i = i + 1; k = k + 2; }
    return k;
  }`);
  expect(d).toMatchObject({ message: 'Loop invariant not preserved', abstract: true });
  const c = d.counterexample!;
  expect(c['k (iteration start)']).toBe(c['i (iteration start)']);
  expect(Number(c['i (iteration end)'])).toBe(Number(c['i (iteration start)']) + 1);
  expect(Number(c['k (iteration end)'])).toBe(Number(c['k (iteration start)']) + 2);
});

test('a measure failure shows a state that enters the loop', async () => {
  const d = await model(`export function up(n: int): int
    requires n >= 0;
  {
    let i = 0;
    while (i < n)
      invariant 0 <= i && i <= n;
      decreases i;
    { i = i + 1; }
    return i;
  }`);
  expect(d.message).toBe('Loop measure did not strictly decrease');
  const c = d.counterexample!;
  expect(Number(c['i (iteration start)'])).toBeLessThan(Number(c.n));
  expect(Number(c['i (iteration end)'])).toBeGreaterThanOrEqual(Number(c['i (iteration start)']));
});

test('a long array caps the listed cells with an ellipsis', async () => {
  const reads = Array.from({ length: 10 }, (_, k) => `xs[${k}]`).join(' + ');
  const d = await model(`export function total(xs: readonly bigint[]): bigint
    requires xs.length > 100;
    ensures result !== 7n;
  { return ${reads}; }`);
  expect(Object.keys(d.counterexample!).filter((key) => key.startsWith('xs['))).toHaveLength(9);
  expect(d.counterexample!['xs[…]']).toBe('…');
});

test('array literals in models replay element by element', () => {
  const strings = ['a, b', 'c"d', 'back\\slash'];
  expect(
    literal(
      'string[]',
      JSON.stringify(strings),
      strings.map((s) => JSON.stringify(s)),
    ),
  ).toBe('[' + strings.map((s) => JSON.stringify(s)).join(', ') + ']');
  expect(literal('float64[]', '[-0, Infinity]', ['-0', 'Infinity'])).toBe('[-0, Infinity]');
  expect(literal('string[]', '["partial"]')).toBeUndefined();
  expect(literal('bigint[]', '[1, -2]', ['1', '-2'])).toBe('[1n, -2n]');
  expect(literal('number[]', '[]', [])).toBe('[]');
  expect(literal('number[]', '[1.5, NaN]', ['1.5', 'NaN'])).toBe('[1.5, NaN]');
  expect(literal('number[]', '1')).toBeUndefined();
  expect(literal('bigint[]', '[x]', ['x'])).toBeUndefined();
});

test('loop state omits mutable local arrays', async () => {
  const d = await model(`export function fill(n: int): int
    requires n >= 0 && n <= 4;
  {
    const ys = [0, 0, 0, 0];
    let i = 0;
    while (i < n)
      invariant 0 <= i && i <= n && ys.length === 4;
      decreases i;
    { ys[i] = i; i = i + 1; }
    return i;
  }`);
  expect(d.message).toBe('Loop measure did not strictly decrease');
  expect(Object.keys(d.counterexample!)).toEqual(['n', 'i (iteration start)', 'i (iteration end)']);
});

test('a result that depends on a search of an array does not end the run', async () => {
  const d = await model(`export function pick(x: number | null, y: number, z: number, xs: readonly number[]): number
    ensures z === result;
  { return xs.includes(z) ? z : y; }`);
  expect(d.message).toBe('Postcondition failed');
  expect(d.counterexample!.$result).toMatch(/^(?:unknown|-?[\d.e+-]+|NaN)$/);
});

test('an approximate operation without a fresh symbol still marks the model as abstract', async () => {
  const d = await model(`export function normalized(s: string): string
    ensures result === "a";
  { return s.normalize(); }`);
  expect(d).toMatchObject({ message: 'Postcondition failed', abstract: true });
  expect(d.counterexample).toHaveProperty('s');
});
