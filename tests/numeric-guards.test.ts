import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-narrowing-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let count = 0;
function save(files: Record<string, string>) {
  const folder = join(dir, String(count++));
  mkdirSync(folder);
  return Object.entries(files).map(([name, text]) => {
    writeFileSync(join(folder, name), text);
    return join(folder, name);
  });
}
async function check(text: string, name = 'a.ts') {
  const { verified, diagnostics } = await verify(save({ [name]: text }), {
    isolated: name === 'callback.js' || name === 'ease.js',
    numericMode: 'mixed',
  });
  return { verified, messages: diagnostics.map((d) => d.message) };
}

test('compare an integer counter with a float limit (#1591)', async () => {
  const code = `/**
 * @param {string} text
 * @param {number} limit
 * @returns {boolean}
 * @requires limit > text.length
 * @ensures !result
 */
export function reaches(text, limit) {
  /** @type {int} */
  let commas = 0;
  /**
   * @invariant 0 <= i && i <= text.length && 0 <= commas && commas <= i
   * @decreases text.length - i
   */
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 44) {
      commas += 1;
      if (commas >= limit) return true;
    }
  }
  return false;
}
`;
  const good = await check(code, 'limit.js');
  expect(good.messages).toEqual([]);
  expect(good.verified).toHaveLength(1);
  expect((await check(code.replace('!result', 'result'), 'limit.js')).messages.length).toBeGreaterThan(0);
});
test('retain valid times through a local copy (#1562)', async () => {
  const code = `import type { int } from '@verifyscript/core';

/** @requires Number.isFinite(+date) */
export function copied(date: Date): number {
  const year: int = new Date(+date).getFullYear();
  return year;
}

/** @requires Number.isFinite(+date) */
export function local(date: Date): number {
  const copy = new Date(+date);
  const year: int = copy.getFullYear();
  return year;
}
`;
  const good = await check(code, 'copy.ts');
  expect(good.messages).toEqual([]);
  expect(good.verified).toHaveLength(2);
  expect(
    (await check(code.replaceAll('@requires Number.isFinite(+date)', ''), 'copy.ts')).messages.length,
  ).toBeGreaterThan(0);
});
test('recognize a pure callback guard (#1487)', async () => {
  const code = `/**
 * @param {(x: number) => boolean} test
 * @param {number} x
 * @pure test
 * @returns {boolean}
 * @ensures result === test(x)
 */
export function check(test, x) {
  if (typeof test !== "function") throw new TypeError("test is not a function");
  return test(x);
}
`;
  const good = await check(code, 'callback.js');
  expect(good.messages).toEqual([]);
  expect(good.verified).toHaveLength(1);
  expect((await check(code.replace('result ===', 'result !=='), 'callback.js')).messages.length).toBeGreaterThan(0);
});
test('evaluate leading updates in order (#1488)', async () => {
  const code = `/**
 * @param {number} t
 * @returns {number}
 * @ensures t !== 1 || result === 1
 */
export function cubicOut(t) {
  return --t * t * t + 1;
}

/**
 * @param {number} t
 * @returns {number}
 * @ensures t !== 0 || result === 0
 */
export function quadInOut(t) {
  return ((t *= 2) <= 1 ? t * t : --t * (2 - t) + 1) / 2;
}
`;
  const good = await check(code, 'ease.js');
  expect(good.messages).toEqual([]);
  expect(good.verified).toHaveLength(2);
  expect((await check(code.replace('result === 1', 'result === 2'), 'ease.js')).messages.length).toBeGreaterThan(0);
});

test('skip the decrement on the other arm', async () => {
  expect(
    await check(`/** @ensures t !== 1 || result === 1 */
export function skipped(t:number):number { return t > 0 ? t : --t; }`),
  ).toEqual({ verified: ['skipped'], messages: [] });
});

test.each(['Promise<number>', 'AsyncIterable<number>'])('does not prove that %s is a callback', async (type) => {
  const report = await check(`/** @ensures result */
export async function f(p: ${type}): Promise<boolean> {
  return typeof p === 'function';
}`);
  expect(report.verified).toEqual([]);
  expect(report.messages.length).toBeGreaterThan(0);
});

test('a conditional update after any condition (#2016)', async () => {
  const lower = (claim: string, condition: string, arms = 'v -= 1 : v') =>
    check(`/** @ensures ${claim} */
export function lower(value: number, on: boolean, n: number | undefined): number {
  let v = value;
  return ${condition} ? ${arms};
}`);
  const right: [string, string, string?][] = [
    ['Object.is(result, on ? value - 1 : value)', 'on'],
    ['Object.is(result, on ? value : value - 1)', '!on'],
    ['Object.is(result, on ? value : value - 1)', 'on', 'v : --v'],
    // The arms change the variable that the condition reads.
    ['Object.is(result, value ? value - 1 : value)', 'v'],
    ['Object.is(result, on && value > 0 ? value - 1 : value + 1)', 'on && v > 0', 'v -= 1 : v += 1'],
    ['Object.is(result, on || value > 0 ? value - 1 : value + 1)', '(on || v > 0)', 'v -= 1 : v += 1'],
    ['Object.is(result, n !== undefined && n > value ? value - 1 : value)', 'n !== undefined && n > v'],
  ];
  for (const [claim, condition, arms] of right) {
    expect(await lower(claim, condition, arms)).toEqual({ verified: ['lower'], messages: [] });
    const wrong = await lower(`!(${claim})`, condition, arms);
    expect(wrong).toEqual({ verified: [], messages: ['Postcondition failed'] });
  }
  expect((await lower('value !== 1 || result === 0', 'on')).messages).toEqual(['Postcondition failed']);
  expect((await lower('true', 'on && (v -= 1) > 0')).messages).toEqual([expect.stringContaining('-=')]);
});
