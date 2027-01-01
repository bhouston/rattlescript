import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
import { expectProofPair } from './proof-pair.js';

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

test.each([
  [10, '99'],
  [16, 'ff'],
] as const)('parseInt of two code units in radix %i', async (radix, text) => {
  const limit = Number.parseInt(text, radix);
  const property = `Number.isNaN(result) || result <= ${limit}`;
  await expectProofPair({
    source: `/** @ensures target: ${property} */
export function subject(text: string) { return parseInt(text.slice(0, 2), ${radix}); }`,
    property,
    replacement: `text !== '${text}' || result < ${limit}`,
    witness: { text: JSON.stringify(text), $result: String(limit) },
  });
});

const digits = 'implies(/^[0-9]{2}$/.test(text), Number.isInteger(result) && 0 <= result && result <= 99)';
test.each([
  ['Number(text)', digits, 'subject'],
  ['parseInt(text, 10)', digits, 'subject'],
  ['Number(text)', digits.replace('99', '98'), 'Postcondition failed'],
  ['parseInt(text, 10)', digits.replace('0 <=', '0 <'), 'Postcondition failed'],
  ['parseInt(text, 16)', digits, '!'],
  ['Number.parseInt(text, 16)', 'implies(text.length <= 3, Number.isNaN(result) || result >= -4095)', 'subject'],
  ['parseInt(text, 16)', "implies(text === '-f', Number.isNaN(result) || result >= 0)", 'Postcondition failed'],
  ['parseInt(text, 16)', "implies(text === '', result <= 255)", 'Postcondition failed'],
  ['parseInt(text, 16)', "implies(text === '100', Number.isNaN(result) || result <= 255)", 'Postcondition failed'],
  ['parseInt(text, 16)', 'implies(/^[0-9a-f]{2}$/.test(text), 0 <= result && result <= 255)', 'subject'],
  ['parseInt(text, 10)', 'implies(/^[0-9]$/.test(text), result >= 0 && result <= 9)', 'subject'],
  // Only a minus sign gives a negative value or -0. It can also be in the exponent.
  ['Number(text)', "result >= 0 || Number.isNaN(result) || text.includes('-')", 'subject'],
  ['Number(text)', "implies(!text.startsWith('-'), !(result < 0))", '!'],
  ['Number(text)', "implies(!text.includes('-'), !Object.is(result, -0))", 'subject'],
  ['Number(text)', "implies(text.includes('-'), !(result > 0))", '!'],
  // The digits of a part of a known text.
  ['Number(text.slice(8, 10))', "implies(text === '2009-02-28', result === 28)", 'subject'],
  ['Number(text.slice(8, 10))', "implies(text === '2009-02-28', result === 2)", 'Postcondition failed'],
])('%s ensures %s: %s', async (body, claim, expected) => {
  for (const isolated of [false, true]) {
    const found = await check(claim, body, isolated);
    if (expected === '!') expect(found).not.toBe('subject');
    else expect(found).toBe(expected);
  }
});

test.each([false, true])(
  'a fraction with the digits of a whole number is not negative (isolated %s)',
  async (isolated) => {
    const run = async (body: string) => {
      const file = join(dir, 'fraction.js');
      writeFileSync(
        file,
        `/**
 * @param {int} n
 * @returns {number}
 * @requires n > 0
 * @ensures !(result < 0)
 */
export function fraction(n) {
  return ${body};
}
`,
      );
      return (await verify([file], { isolated })).verified;
    };
    expect(await run("Number('0.' + n)")).toEqual(['fraction']);
    expect(await run("Number('-0.' + n)")).toEqual([]);
    expect(await run("Number(' ' + (0 - n))")).toEqual([]);
  },
);

test('the day of a date is that of its text', async () => {
  const body = 'new Date(text).getUTCDate() === Number(text.slice(8, 10)) ? 1 : 0';
  expect(await check("implies(text === '2009-02-28', result === 1)", body)).toBe('subject');
  expect(await check("implies(text === '2009-02-28', result === 0)", body)).not.toBe('subject');
  // This is a local time.
  expect(await check("implies(text === '2009-02-28T00:00:00', result === 1)", body)).not.toBe('subject');
});

// The digits of a text are of no use here, and their facts are left out unless a proof fails without them.
test.each([
  ['65535', ['validPort', 'parsePort']],
  ['65534', ['validPort']],
])('a port of digits is at most %s: %j', async (limit, verified) => {
  const file = join(dir, 'port.ts');
  writeFileSync(
    file,
    `/** @ensures result === (Number.isInteger(port) && port >= 1 && port <= 65535) */
function validPort(port: number): boolean {
  return Number.isInteger(port) && port > 0 && port <= 65535;
}
/**
 * @ensures Number.isNaN(result) || (Number.isInteger(result) && result >= 1 && result <= ${limit})
 * @ensures Number.isNaN(result) || /^\\d+$/.test(port)
 */
export function parsePort(port: string): number {
  if (!/^\\d+$/.test(port)) return Number.NaN;
  const value = Number(port);
  return validPort(value) ? value : Number.NaN;
}
`,
  );
  expect((await verify([file])).verified).toEqual(verified);
});

// The checker assumes these for every text.
test('the facts about the number of a text hold in Node', () => {
  const units = ['0', '1', '9', '-', '+', '.', 'e', 'x', 'n', ' ', '\n', '\u00a0', '\u180e', 'Infinity'];
  const texts = units.flatMap((a) => units.flatMap((b) => units.flatMap((c) => units.map((d) => a + b + c + d))));
  for (const text of [...units, ...texts, '999999999999999', '000000000000000'])
    for (const value of [Number(text), Number.parseInt(text, 10)]) {
      if (value < 0 || Object.is(value, -0)) expect(text).toMatch(/^\s*-/);
      if (/^[0-9]{1,15}$/.test(text)) expect(value).toBe(Number(BigInt(text)));
    }
});
