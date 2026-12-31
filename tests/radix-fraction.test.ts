import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-radix-fraction-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const check = async (claim: string, body = 'x.toString(36)', isolated = false) => {
  const file = join(dir, 'radix.js');
  writeFileSync(
    file,
    `/**
 * @param {number} x
 * @returns {string}
 * @ensures ${claim}
 */
export function subject(x) {
  return ${body};
}
`,
  );
  const report = await verify([file], { isolated });
  return report.diagnostics.map((d) => d.message.replace(/ solver result.*/, '')).join() || report.verified.join();
};

test.each([false, true])('a random number has a text in base 36 (isolated %s)', async (isolated) => {
  expect(await check('result.length > 0', 'Math.random().toString(36)', isolated)).toBe('subject');
  expect(await check('result.length > 20', 'Math.random().toString(36)', isolated)).toBe('Postcondition failed');
});

test.each([
  ["implies(Number.isNaN(x), result === 'NaN')", undefined, 'subject'],
  ["implies(x === Infinity, result === 'Infinity')", undefined, 'subject'],
  ["implies(x === -Infinity, result === '-Infinity')", undefined, 'subject'],
  ["implies(Object.is(x, -0), result === '0')", undefined, 'subject'],
  ["implies(x === 35, result === 'z')", undefined, 'subject'],
  ["result !== ''", undefined, 'subject'],
  ["implies(x < 0, result.startsWith('-'))", undefined, 'subject'],
  ["implies(x >= 0, !result.startsWith('-'))", undefined, 'subject'],
  ["!result.includes('.')", undefined, 'Postcondition failed'],
  ["implies(x === -0.5, !result.startsWith('-'))", undefined, 'Postcondition failed'],
  ["implies(x === Infinity, result === 'INFINITY')", 'x.toString(36).toUpperCase()', 'subject'],
  // JavaScript leaves the digits of a fraction to the engine, so the text is not known.
  ["implies(x === 0.5, result === '0.i')", undefined, 'Inconclusive'],
  ["implies(x === 0.5, result === '0.j')", undefined, 'Postcondition failed'],
  ["implies(Number.isNaN(x), result === 'nan')", undefined, 'Postcondition failed'],
  ["implies(Object.is(x, -0), result === '-0')", undefined, 'Postcondition failed'],
])('%s of %s: %s', async (claim, body, expected) => {
  expect(await check(claim, body)).toBe(expected);
});

test('a claim that compares the text of an integer with a literal', async () => {
  const f = (name: string, claim: string, text: string) => `/** @requires Number.isSafeInteger(x)
 * @ensures ${claim} */
export function ${name}(x: number): string { return ${text}; }`;
  // No number has one of the texts of `never`.
  const never = ['0ff', 'FF', '-0', '+1', '1 '].map((text) => `result !== '${text}'`).join(' && ');
  const file = join(dir, 'literals.ts');
  const source = [
    f('hex', "(result === '-ff') === (x === -255)", 'x.toString(16)'),
    f('upper', "(result === '-FF') === (x === -255)", 'x.toString(16).toUpperCase()'),
    f('never', never, 'x.toString(16)'),
    f('wrongFive', "result !== '1000000'", 'x.toString(5)'),
    f('wrongHex', "result !== 'ff'", 'x.toString(16)'),
  ];
  writeFileSync(file, source.join('\n'));
  const { verified, diagnostics } = await verify([file]);
  expect(verified).toEqual(['hex', 'upper', 'never']);
  expect(diagnostics.map((d) => d.message)).toEqual(['Postcondition failed', 'Postcondition failed']);
});

test('a claim that compares two texts in a radix', async () => {
  const file = join(dir, 'pairs.ts');
  const f = (name: string, body: string) => `/** @requires Number.isSafeInteger(n) && Number.isSafeInteger(m)
 * @ensures !result */
export function ${name}(n: number, m: number): boolean { return n !== m && ${body}; }`;
  const source = [
    f('same', 'n.toString(16) === m.toString(16)'),
    f('wrongRadix', 'n.toString(16) === m.toString(17)'),
    f('wrongPrefix', "'a' + n.toString(20) === m.toString(20)"),
  ];
  writeFileSync(file, source.join('\n'));
  const { verified, diagnostics } = await verify([file]);
  expect(verified).toEqual(['same']);
  expect(diagnostics.map((d) => d.message)).toEqual(['Postcondition failed', 'Postcondition failed']);
});
