import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
import { expectProofPair } from './proof-pair.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-bits-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const check = async (source: string) => {
  const file = join(dir, 'bits.ts');
  writeFileSync(file, source);
  // In the default mode, a product of two masks is integer arithmetic, which must stay safe.
  const report = await verify([file], { numericMode: 'float64' });
  return { verified: report.verified, messages: report.diagnostics.map((d) => d.message) };
};
const witness = { v: expect.any(String) as unknown as string };

test.each(['v | 0', 'v >>> 0'])('proves the two-bit groups of a difference where v is %s', async (word) => {
  await expectProofPair({
    source: `/**
 * @requires (${word}) === v
 * @ensures target: (result & (result >>> 1) & 0x55555555) === 0
 */
export function subject(v: number): number {
  return v - ((v >>> 1) & 0x55555555);
}`,
    property: '(result & (result >>> 1) & 0x55555555) === 0',
    replacement: '(result & (result >>> 1) & 0x55555555) === 1',
    witness,
  });
});

test('proves the range of a whole bit count', async () => {
  await expectProofPair({
    source: `/**
 * @requires (v | 0) === v
 * @ensures target: 0 <= result && result <= 32
 */
export function subject(v: number): number {
  v = v - ((v >>> 1) & 0x55555555);
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
  return (((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}`,
    property: '0 <= result && result <= 32',
    replacement: '0 <= result && result <= 31',
    witness: { v: '-1' },
  });
});

test('proves the range of a bit count of a uint32', async () => {
  const count = (requires: string, most: number) => `import type { uint32 } from '@verifyscript/core';
/** @requires ${requires}
 * @ensures 0 <= result && result <= ${most} */
export function subject(v: uint32): number {
  v = v - ((v >>> 1) & 0x55555555);
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
  return (((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}`;
  expect(await check(count('true', 32))).toEqual({ verified: ['subject'], messages: [] });
  expect(await check(count('v === 4294967295', 31))).toEqual({ verified: [], messages: ['Postcondition failed'] });
});

// Each claim holds in 32-bit arithmetic and is false for the binary64 value.
test.each([
  ['a fraction', 'v === -0.5 && w === 1', 'v + (w & 1)', '((v | 0) + (w & 1) | 0)'],
  [
    'a product above 2^53',
    'v === 2147483647 && w === 2147483647',
    '(v & 0x7fffffff) * (w & 0x7fffffff)',
    'Math.imul(v, w)',
  ],
])('refuses a claim that %s breaks', async (_, requires, body, word) => {
  const { verified, messages } = await check(`/**
 * @requires ${requires}
 * @ensures (result | 0) === ${word}
 */
export function subject(v: number, w: number): number {
  return ${body};
}`);
  expect(verified).toEqual([]);
  expect(messages).toEqual([expect.stringMatching(/^Postcondition failed/)]);
});

test('the first subtraction in a bit count can round a fraction before truncation', async () => {
  const source = `/**
 * @ensures all: mask !== -1 || result === 32
 * @ensures range: 0 <= result && result <= 32 */
export const countBits = (mask: number) => {
  let x = mask - ((mask >>> 1) & 0x55555555);
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return Math.imul((x + (x >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
};`;
  const file = join(dir, 'count.ts');
  writeFileSync(file, source);
  const report = await verify([file]);
  expect(report.diagnostics).toMatchObject([
    {
      clause: 'range',
      message: expect.stringMatching(/^Postcondition failed/),
      counterexample: { mask: '-16.999999999999996' },
    },
  ]);
  writeFileSync(file, source.replace('/**', '/** @requires (mask | 0) === mask'));
  expect((await verify([file])).verified).toEqual(['countBits']);
}, 120_000);
