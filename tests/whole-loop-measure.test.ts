import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
import { expectProofPair } from './proof-pair.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-measure-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const check = async (source: string) => {
  const file = join(dir, 'measure.ts');
  writeFileSync(file, source);
  const report = await verify([file]);
  return { verified: report.verified, messages: report.diagnostics.map((d) => d.message) };
};

const loop = ({
  whole = '(level | 0) === level',
  measure = 'last - level',
  step = 'level += 1;',
  guard = 'level < last',
  ensures = 'result < count',
}) => `/**
 * @requires (count | 0) === count && 1 <= count && count <= 32
 * @requires share >= 0
 * @ensures target: ${ensures}
 */
export function subject(share: number, count: number): number {
  const last = count - 1;
  let level = 0;
  /**
   * @invariant ${whole} && 0 <= level && level <= last
   * @decreases BigInt(${measure})
   */
  while (${guard}) {
    ${step}
  }
  return level;
}`;

test('a local that counts whole numbers gives a loop measure', async () => {
  await expectProofPair({
    source: loop({ guard: 'level < last && (level + 1) / count <= share' }),
    property: 'result < count',
    replacement: 'result < count - 1',
    witness: { count: expect.any(String) as unknown as string },
  });
});

test.each(['Number.isSafeInteger(level)', 'level === (level | 0)', '(level >>> 0) === level'])(
  'accepts the invariant %s',
  async (whole) => {
    expect(await check(loop({ whole }))).toEqual({ verified: ['subject'], messages: [] });
  },
);

// The local stays a float64, so each of these has a counterexample.
test.each([
  ['a step of a half', { step: 'level += 0.5;' }, /^level has to be a safe integer here/],
  ['a step beyond the end', { step: 'level += 2;' }, /invariant/i],
  ['no step', { step: 'level += 0;' }, /^Loop measure did not strictly decrease/],
  ['a negative measure', { measure: 'last - level - 2' }, /^Loop measure may be negative/],
])('refuses %s', async (_, change, message) => {
  const { verified, messages } = await check(loop(change));
  expect(verified).toEqual([]);
  expect(messages).toEqual([expect.stringMatching(message)]);
});

test('a local that starts at -0 keeps its sign', async () => {
  const source = (claim: string) => `/**
 * @requires (n | 0) === n && 0 <= n && n <= 8
 * @ensures ${claim}
 */
export function subject(n: number): number {
  let i = -0;
  /**
   * @invariant (i | 0) === i && 0 <= i && i <= n
   * @decreases BigInt(n - i)
   */
  while (i < n) {
    i += 1;
  }
  return i;
}`;
  expect(await check(source('result === n'))).toEqual({ verified: ['subject'], messages: [] });
  const { verified, messages } = await check(source('!Object.is(result, -0)'));
  expect(verified).toEqual([]);
  expect(messages).toEqual([expect.stringMatching(/^Postcondition failed/)]);
});

// The invariant names the limit, which is a constant local. The local has to stay the same for all iterations.
const limited = ({ declare = 'const limit = 30;', step = '', measure = '30n - BigInt(k)' }) => `/** @ensures true */
export function firstSmall(x: number): number {
  ${declare}
  /**
   * @invariant Number.isInteger(k) && 0 <= k && k <= limit
   * @decreases ${measure}
   */
  for (let k = 0; k < limit; k++) {
    if (x / Math.pow(2, k) < 1) return k;${step}
  }
  return limit;
}`;

test('a constant local bounds a local that counts whole numbers', async () => {
  expect(await check(limited({}))).toEqual({ verified: ['firstSmall'], messages: [] });
});

test.each([
  ['the loop changes', { declare: 'let limit = 30;', step: '\n    limit = limit + 1;' }],
  ['is no safe integer', { declare: 'const limit = Infinity;', measure: '9007199254740991n - BigInt(k)' }],
  ['is above the measure', { declare: 'const limit = 40;' }],
])('refuses a limit that %s', async (_, change) => {
  const { verified, messages } = await check(limited(change));
  expect(verified).toEqual([]);
  expect(messages.length).toBeGreaterThan(0);
});
