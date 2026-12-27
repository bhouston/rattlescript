import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'rattle-float-product-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let count = 0;
async function check(body: string) {
  const file = join(dir, `input${count++}.ts`);
  writeFileSync(
    file,
    `import { ensures, requires, invariant, type int, type float64 } from '@rattlescript/core';\n${body}`,
  );
  return verify([file], { numericMode: 'mixed' });
}

test('floor of a normalized floating product stays in the integer range', async () => {
  const report = await check(`
    export function index(t: number, n: int): int {
      requires(0 <= t && t <= 1 && n >= 0 && n < 1000);
      ensures((r: int) => r >= 0 && r <= n);
      return Math.floor(t * n);
    }`);
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toEqual(['index']);
  const bad = await check(`export function wrong(t: number, n: int): float64 {
    requires(t === 1 && n === 10);
    ensures((r: float64) => r === 0);
    const index: int = Math.floor(t * n);
    const widened: float64 = index;
    return widened;
  }`);
  expect(bad.verified).toEqual([]);
  expect(bad.diagnostics.map((d) => d.message)).toContain('Postcondition failed');
}, 30_000);

test.each([
  ['2', '10', 'r <= 10'],
  ['-0.5', '10', 'r >= 0'],
  ['0.5', '-10', 'r >= 0'],
])(
  'does not extend the bound to t=%s, n=%s',
  async (t, n, claim) => {
    const report = await check(`export function invalid(n: int): int {
    requires(n === ${n}); ensures((r: int) => ${claim}); return Math.floor(${t} * n);
  }`);
    expect(report.verified).toEqual([]);
    expect(report.diagnostics.map((d) => d.message)).toContain('Postcondition failed');
  },
  30_000,
);

test.each(['NaN', 'Infinity', '-Infinity'])(
  'rejects narrowing the product of %s',
  async (value) => {
    const report = await check(
      `export function invalid(n: int): int { requires(n === 1); return Math.floor(${value} * n); }`,
    );
    expect(report.verified).toEqual([]);
    expect(report.diagnostics.map((d) => d.message)).toContain('Conversion to int requires a safe integer');
  },
  30_000,
);

test.each([
  ['-0', '1', '-0'],
  ['0', '1', '0'],
  ['0', '-0', '-0'],
  ['-0', '-0', '0'],
])(
  'preserves the zero sign for t=%s and n=%s',
  async (t, n, result) => {
    const report = await check(`export function signedZero(t: number, n: int): int {
    requires(Object.is(t, ${t}) && Object.is(n, ${n}));
    ensures((r: int) => Object.is(r, ${result})); return Math.floor(t * n);
  }`);
    expect(report.diagnostics).toEqual([]);
    expect(report.verified).toEqual(['signedZero']);
  },
  30_000,
);

test('does not prove stronger claims from the bounded abstraction', async () => {
  const report = await check(`export function invalid(t: number, n: int): int {
    requires(t === 1 && n === 10);
    ensures((r: int) => r === 0);
    return Math.floor(t * n);
  }`);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.map((d) => d.message)).toContain('Postcondition failed');
}, 30_000);

test('supports the complete nonnegative safe-integer interval and either factor order', async () => {
  const report = await check(`export function index(t: number, n: int): int {
    requires(0 <= t && t <= 1 && n >= 0);
    ensures((r: int) => 0 <= r && r <= n);
    return Math.floor(n * t);
  }`);
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toEqual(['index']);
}, 30_000);

test('the guarded bound handles positive subnormals and both zero signs', async () => {
  const report = await check(`export function index(n: int): int {
    requires(n >= 0); ensures((r: int) => r >= 0 && r <= n);
    return Math.floor(5e-324 * n);
  }`);
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toEqual(['index']);
}, 30_000);

test('an integer result can be promoted back to float without changing its bounds', async () => {
  const report = await check(`export function index(t: number, n: int): float64 {
    requires(0 <= t && t <= 1 && n >= 0);
    ensures((r: float64) => 0 <= r && r <= n);
    const index: int = Math.floor(t * n);
    const widened: float64 = index;
    return widened;
  }`);
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toEqual(['index']);
}, 30_000);

test('a repeated bounded product preserves a loop invariant', async () => {
  const report = await check(`export function index(t: number, n: int): int {
    requires(0 <= t && t <= 1 && n >= 0);
    ensures((r: int) => 0 <= r && r <= n);
    let result: int = 0;
    for (let i: int = 0; i < 2; i++) {
      invariant(i >= 0 && i <= 2 && result >= 0 && result <= n);
      result = Math.floor(t * n);
    }
    return result;
  }`);
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toEqual(['index']);
}, 30_000);

test('quantified callbacks do not prove a false bound outside the guarded domain', async () => {
  const report = await check(`export function invalid(xs: readonly number[], n: int): boolean {
    requires(xs.length > 0 && xs[0] === 2 && n === 1);
    ensures((r: boolean) => r);
    return xs.every(x => { const k: int = Math.floor(x * n); return k <= 1; });
  }`);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.map((d) => d.message)).toEqual([
    expect.stringMatching(
      /^((Inconclusive solver result for )?Conversion to int requires a safe integer(\. The solver gave up.*)?|Postcondition failed)$/,
    ),
  ]);
}, 30_000);

test('a product with a conditional of literals is one of two constants', async () => {
  const names = async (claim: string) =>
    (
      await check(`/** @ensures ${claim} */
export function limit(value: number): number {
  const sign = value < 0 ? -1 : value > 0 ? 1 : 0;
  return sign * 1.7976931348623157e308;
}`)
    ).verified;
  expect(await names('Number.isFinite(result)')).toEqual(['limit']);
  expect(await names('Object.is(result, 0) || Math.abs(result) === Number.MAX_VALUE')).toEqual(['limit']);
  expect(await names('result > 0')).toEqual([]);
  // NaN gives 0, never -0.
  expect(await names('Object.is(result, -0) || result !== 0')).toEqual([]);
}, 60_000);

test('a conditional of safe integers is compared and converted as an integer', async () => {
  const names = async (claim: string, tested = 'Number.isSafeInteger') =>
    (
      await check(`/** @trusted
 * @ensures implies(${tested}(value), ${tested}(result) && result === value) */
function toInteger(value: number): number { return value; }
/** @ensures ${claim} */
export function count(n?: int): int {
  const m = n === undefined ? 1 : toInteger(n);
  return m < 0 ? 0 : m;
}`)
    ).verified;
  expect(await names('result === (n === undefined ? 1 : Math.max(0, n))')).toEqual(['count']);
  expect(await names('result === (n === undefined ? 0 : Math.max(0, n))')).toEqual([]);
  // A finite number can have a fraction or be too large, so it is no int.
  expect(await names('result >= 0', 'Number.isNaN')).toEqual([]);
}, 60_000);

test('a chain of nested conditions stays fast', async () => {
  const steps = Array.from({ length: 18 }, (_, i) => `if (xs[${i}]! > 1) { if (y > 0) level = 1; }`).join('\n');
  const code = (claim: string) => `/** @requires xs.length === 18
 * @ensures ${claim} */
export function chain(xs: readonly int[], y: int): number {
  let level = 0;
  ${steps}
  return level * 0.5;
}`;
  expect((await check(code('result <= 1'))).verified).toEqual(['chain']);
  expect((await check(code('result <= 0'))).verified).toEqual([]);
}, 60_000);

test('the floor of a factor below 1 and a length is an index', async () => {
  const item = (index: string, requires = 'xs.length > 0') => `/** @requires ${requires}
 * @ensures true */
export function item(xs: readonly number[], t: number): number { return xs[${index}]; }`;
  const good = [
    item('Math.floor(Math.random() * xs.length)'),
    item('Math.floor(xs.length * Math.random())'),
    item('Math.floor(Math.random() * xs.length)', 'xs.length === 1'),
    item('Math.floor(t * xs.length)', 'xs.length > 0 && t >= 0 && t < 1'),
  ];
  for (const source of good) {
    const { verified, diagnostics } = await check(source);
    expect(diagnostics).toEqual([]);
    expect(verified).toEqual(['item']);
  }
  for (const [index, requires] of [
    ['Math.floor(t * xs.length)', 'xs.length === 0 && t === 0.5'],
    ['Math.floor(t * xs.length)', 'xs.length === 3 && t === 1'],
    ['Math.floor(t * xs.length)', 'xs.length === 3 && t === -0.5'],
    ['Math.floor(t * xs.length) + 1', 'xs.length === 4 && t === 0.75'],
    ['Math.floor(t * (xs.length + 1))', 'xs.length === 3 && t === 0.75'],
    ['Math.ceil(t * xs.length)', 'xs.length === 4 && t === 0.875'],
  ] as const) {
    const { verified, diagnostics } = await check(item(index, requires));
    expect(verified).toEqual([]);
    expect(diagnostics.map((d) => d.message).join()).toContain('Array index out of bounds');
  }
}, 120_000);

test('the bound below n holds at the ends of the range', async () => {
  const below = (t: string, claim: string) =>
    check(`/** @requires n >= 1 && ${t}
 * @ensures ${claim} */
export function below(t: number, n: int): int { return Math.floor(t * n); }`);
  expect((await below('t >= 0 && t < 1', 'result >= 0 && result < n')).verified).toEqual(['below']);
  expect((await below('t === 1 && n === 10', 'result < n')).verified).toEqual([]);
  expect((await below('t === 0.75 && n === 4', 'result < n - 1')).verified).toEqual([]);
  const largest = 1 - 2 ** -53;
  for (let k = 0; k <= 53; k++)
    for (const n of [2 ** k - 1, 2 ** k, 2 ** k + 1])
      if (n >= 1 && Number.isSafeInteger(n)) expect(Math.floor(largest * n)).toBeLessThan(n);
}, 120_000);
