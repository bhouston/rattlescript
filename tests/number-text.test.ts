import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-number-text-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const check = async (claim: string, body = 'Number(text)', isolated = false) => {
  const file = join(dir, 'text.js');
  writeFileSync(
    file,
    `/**
 * @param {string} text
 * @returns {number}
 * @ensures ${claim}
 */
export function subject(text) {
  return ${body};
}
`,
  );
  const report = await verify([file], { isolated });
  return report.diagnostics.map((d) => d.message.replace(/ solver result.*/, '')).join() || report.verified.join();
};

test.each([false, true])('text of white space alone is 0 (isolated %s)', async (isolated) => {
  expect(await check("implies(text === '', result === 0)", undefined, isolated)).toBe('subject');
  expect(await check("implies(text === '', result === 1)", undefined, isolated)).toBe('Postcondition failed');
});

test.each([
  ["implies(text === ' \\t\\n\\u00a0\\ufeff', Object.is(result, 0))", 'subject'],
  ["implies(text.trim() === '' && text.length === 1, result === 0)", 'subject'],
  // A character that only looks like white space makes the text no number.
  ["implies(text === '\\u200b', result === 0)", 'Postcondition failed'],
  ["implies(text === '5', result === 5)", 'subject'],
  ["implies(text === '0x10', result === 16)", 'subject'],
  ["implies(text === 'a', Number.isNaN(result))", 'subject'],
  ["implies(text === '-0', Object.is(result, 0))", 'Postcondition failed'],
])('%s: %s', async (claim, expected) => {
  expect(await check(claim)).toBe(expected);
});

test('an impossible model is no failure', async () => {
  // Each claim is true. The checker can prove it or not, but it must not report a failure.
  for (const claim of [
    "implies(text.length === 1 && text.startsWith('5'), result === 5)",
    "implies(text.length === 2 && text.startsWith('-') && text.endsWith('7'), result === -7)",
  ])
    expect(await check(claim)).toMatch(/^(subject|Inconclusive)$/);
  expect(await check("implies(text.length === 1 && text.startsWith('5'), result === 6)")).toBe('Postcondition failed');
  expect(await check('result >= 0')).toMatch(/^(Postcondition failed|Inconclusive)$/);
});

test.each([false, true])('unary plus on a string is Number (isolated %s)', async (isolated) => {
  const plus = (claim: string) => check(claim, '+text', isolated);
  expect(await plus("implies(text === '', result === 0)")).toBe('subject');
  expect(await plus("implies(text === '5', result === 5)")).toBe('subject');
  expect(await plus("implies(text === '5', result === 6)")).toBe('Postcondition failed');
  expect(await plus('result === result')).toBe('Postcondition failed');
});
