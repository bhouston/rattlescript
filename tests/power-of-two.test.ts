import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
import { expectProofPair } from './proof-pair.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-power-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const check = async (source: string, options: Parameters<typeof verify>[1] = {}) => {
  const file = join(dir, 'power.ts');
  writeFileSync(file, `import type { int } from '@verifyscript/core';\n${source}`);
  const report = await verify([file], options);
  return { verified: report.verified, messages: report.diagnostics.map((d) => d.message) };
};
const literal = (x: number) => (Object.is(x, -0) ? '-0' : String(x));

test('proves the range of a bit mask', async () => {
  await expectProofPair({
    source: `/**
 * @requires Number.isSafeInteger(bits) && 0 <= bits && bits <= 31
 * @ensures target: result >= 0
 */
export function subject(bits: number): number {
  return 2 ** bits - 1;
}`,
    property: 'result >= 0',
    replacement: 'result > 0',
    witness: { bits: '0', $result: '0' },
  });
});

const exact = [
  0,
  -0,
  1,
  2,
  10,
  31,
  52,
  53,
  64,
  300,
  1022,
  1023,
  -1,
  -10,
  -1022,
  -1023,
  -1074,
  NaN,
  Infinity,
  -Infinity,
];
test.each(['mixed', 'float64'] as const)('matches Node where the result is known in %s mode', async (numericMode) => {
  const source = (claim: (x: number) => string) =>
    exact
      .map(
        (x, i) => `/**
 * @requires Object.is(x, ${literal(x)})
 * @ensures ${claim(x)}
 */
export function f${i}(x: number): number { return ${i % 2 ? '2 ** x' : 'Math.pow(2, x)'}; }`,
      )
      .join('\n');
  // Hexadecimal, because a decimal integer literal must be a safe integer.
  const value = (x: number) => {
    const power = 2 ** x;
    return Number.isInteger(power) ? '0x' + BigInt(power).toString(16) : literal(power);
  };
  const right = await check(
    source((x) => `Object.is(result, ${value(x)})`),
    { numericMode },
  );
  expect(right.messages).toEqual([]);
  expect(right.verified).toHaveLength(exact.length);
  expect(
    (
      await check(
        source((x) => `!Object.is(result, ${value(x)})`),
        { numericMode },
      )
    ).verified,
  ).toEqual([]);
});

test('proves a bound from the range of the exponent alone', async () => {
  await expectProofPair({
    name: 'tpmt',
    source: `/**
 * @requires 0 <= x && x <= 1
 * @ensures x !== 0 || result === 1
 * @ensures target: -0.001 <= result && result <= 1
 */
export function tpmt(x: number): number {
  return (Math.pow(2, -10 * x) - 0.0009765625) * 1.0009775171065494;
}`,
    property: '-0.001 <= result && result <= 1',
    replacement: '-0.001 <= result && result < 1',
    witness: { x: expect.any(String) as unknown as string },
  });
  const { verified, messages } = await check(`
/** @requires 0 <= x && x <= 1
 * @ensures x !== 0 || result === 1
 * @ensures -0.001 <= result && result <= 1 */
function tpmt(x: number): number { return (Math.pow(2, -10 * x) - 0.0009765625) * 1.0009775171065494; }
/** @requires 0 <= t && t <= 1
 * @ensures t !== 0.5 || result === 0.5 */
export function expInOut(t: number): number {
  t *= 2;
  return (t <= 1 ? tpmt(1 - t) : 2 - tpmt(t - 1)) / 2;
}`);
  expect(messages).toEqual([]);
  expect(verified).toHaveLength(2);
});

test('engines give every power of two that binary64 has exactly', () => {
  const bits = new BigUint64Array(1);
  for (let n = -1074; n <= 1023; n++) {
    bits[0] = n < -1022 ? 1n << BigInt(n + 1074) : BigInt(n + 1023) << 52n;
    const [power] = new Float64Array(bits.buffer);
    expect([2 ** n, Math.pow(2, n)]).toEqual([power, power]);
  }
});

test('proves the range of a power with a negative exponent', async () => {
  await expectProofPair({
    source: `/**
 * @requires Number.isInteger(n) && -10 <= n && n <= -1
 * @ensures target: result >= 0.0009765625
 */
export function subject(n: number): number {
  return 2 ** n;
}`,
    property: 'result >= 0.0009765625',
    replacement: 'result > 0.0009765625',
    witness: { n: '-10', $result: '0.0009765625' },
  });
  const { verified, messages } = await check(`
/** @requires -1074 <= n && n <= 1023
 * @ensures result > 0 && Number.isFinite(result) */
export function positive(n: int): number { return 2 ** n; }
/** @requires -1022 <= n && n <= 0
 * @ensures 2.2250738585072014e-308 <= result && result <= 1 */
export function normal(n: int): number { return 2 ** n; }
/** @ensures result === 0.125 */
export function eighth(): number { return 2 ** -3; }`);
  expect(messages).toEqual([]);
  expect(verified).toHaveLength(3);
});

test('bounds every other power, and does not claim its value', async () => {
  const report = await check(`
/** @ensures Number.isNaN(x) || result >= 0 */
export function sign(x: number): number { return 2 ** x; }
/** @requires x <= 0
 * @ensures result <= 1 */
export function low(x: number): number { return 2 ** x; }
/** @requires 0 <= x && x <= 300
 * @ensures 0.5 < result && result < 1e301 */
export function high(x: number): number { return 2 ** x; }
/** @ensures Object.is(result, 2 ** x) */
export function same(x: number): number { return Math.pow(2, x); }
/** @requires 0 <= n && n <= 1023
 * @ensures Number.isInteger(result) && result >= 1 */
export function whole(n: int): number { return 2 ** n; }
/** @requires 0 <= n && n <= 30
 * @ensures 1 <= result && result <= 1073741824 */
export function size(n: int): int { return 2 ** n; }
/** @requires 1 <= base && base <= 1000 && Number.isInteger(n) && 0 <= n && n <= 20
 * @ensures result === base * 2 ** n */
export function delay(base: number, n: number): number { return base * Math.pow(2, n); }
/** @requires 0 <= n && n <= 30
 * @ensures result === (1 << n) */
export function shifted(n: int): int { return 2 ** n; }
/** @ensures result === 0x20000000000000 */
export function constant(): number { return 2 ** 53; }`);
  expect(report.messages).toEqual([]);
  expect(report.verified).toHaveLength(9);

  const wrong = await check(`
/** @ensures result >= 0 */
export function nan(x: number): number { return 2 ** x; }
/** @requires x > 0
 * @ensures Number.isInteger(result) */
export function fraction(x: number): number { return 2 ** x; }
/** @requires x === -1
 * @ensures result === 0.25 */
export function half(x: number): number { return 2 ** x; }
/** @requires x === 1024
 * @ensures Number.isFinite(result) */
export function overflow(x: number): number { return 2 ** x; }
/** @requires 0 <= n && n <= 31
 * @ensures result === (1 << n) */
export function signed(n: int): number { return 2 ** n; }
/** @requires x === y
 * @ensures Object.is(result, 2 ** y) */
export function other(x: number, y: number): number { return 2 ** (x + 1); }`);
  expect(wrong.verified).toEqual([]);
  expect(new Set(wrong.messages)).toEqual(new Set(['Postcondition failed']));
});

test('an impossible value of a power is no failure', async () => {
  const root = (claim: string) =>
    check(
      `/** @requires x === 0.5\n * @ensures ${claim} */\nexport function root(x: number): number { return 2 ** x; }`,
    );
  expect((await root('result > 1')).messages).toEqual([expect.stringMatching(/^Inconclusive/)]);
  expect((await root('result > 1.5')).messages).toEqual(['Postcondition failed']);
});

test('other powers stay unsupported', async () => {
  for (const [body, numericMode] of [
    ['1 ** x', 'mixed'],
    ['2 ** -1075', 'mixed'],
    ['2 ** 1024', 'mixed'],
    ['(-2) ** x', 'mixed'],
    ['2 ** x', 'safe-integer'],
  ] as const)
    expect(
      (await check(`export function f(x: number): number { return ${body}; }`, { numericMode })).messages[0],
      body,
    ).toContain('A power works only on integer constants');
});

test('a spread argument and another Math are no power of two', async () => {
  for (const source of [
    '/** @ensures result >= 0 || result !== result */\nexport function f(x: readonly [number]): number { return Math.pow(2, ...x); }',
    '/** @ensures result === 8 */\nexport function f(Math: { pow(a: number, b: number): number }): number { return Math.pow(2, 3); }',
  ])
    expect((await check(source)).verified).toEqual([]);
});

test('a loop can join four groups of seven bits', async () => {
  expect(
    await check(`/**
 * @requires digits.length <= 4
 * @ensures range: result >= 0 && result <= 268435455
 */
export function join(digits: Uint8Array): number {
  let value = 0;
  let shift = 0;
  /** @invariant Number.isInteger(i) && i >= 0 && i <= digits.length && shift === 7 * i && Number.isSafeInteger(value) && value >= 0 && value < 2 ** shift */
  for (let i = 0; i < digits.length; i++) {
    value += (digits[i]! & 0x7f) * 2 ** shift;
    shift += 7;
  }
  return value;
}
`),
  ).toEqual({ verified: ['join'], messages: [] });
});

test('adding a shifted digit uses the next power as a strict upper bound', async () => {
  await expectProofPair({
    source: `import type { int } from '@verifyscript/core';
/** @requires shift === 7 && digit === 127 && value === 127 && Number.isSafeInteger(value) && value < 2 ** shift
 * @ensures target: Number.isSafeInteger(result) && result < 2 ** (shift + 7) */
export function subject(value: number, digit: int, shift: int): number {
  return value + (digit & 127) * 2 ** shift;
}`,
    property: 'Number.isSafeInteger(result) && result < 2 ** (shift + 7)',
    replacement: 'result < 16383',
    witness: { shift: '7', digit: '127', value: '127' },
  });
});

test('a product outside the safe range can lose a unit before a subtraction', async () => {
  const source = `/** @requires n === 52
 * @ensures result === 0 */
export function lost(n: int): number {
  return (1 + 2 * 2 ** n) - 2 * 2 ** n;
}`;
  expect(await check(source)).toEqual({ verified: ['lost'], messages: [] });
  expect((await check(source.replace('result === 0', 'result === 1'))).messages).toEqual(['Postcondition failed']);
});
