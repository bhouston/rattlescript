import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const directory = mkdtempSync(join(tmpdir(), 'verifyscript-remainder-'));
afterAll(() => rmSync(directory, { force: true, recursive: true }));
let id = 0;
function check(source: string, numericMode: 'mixed' | 'safe-integer' = 'mixed') {
  const file = join(directory, `case${++id}.js`);
  writeFileSync(file, source);
  return verify([file], { numericMode });
}

test('checks variable integer remainder and rejects zero divisors', async () => {
  const report = await check(`
/** @param {int} a
 * @param {int} b
 * @requires a >= 0 && b > 0
 * @ensures result >= 0 && result < b
 */
export function mod(a, b) { return a % b; }
/** @param {int} a
 * @param {int} b
 */
export function zero(a, b) { return a % b; }
`);
  expect(report.verified, JSON.stringify(report.diagnostics)).toContain('mod');
  expect(report.diagnostics).toContainEqual(expect.objectContaining({ message: 'Division by zero' }));
}, 30000);

test('matches JavaScript for signed integer remainder and signed zero', async () => {
  const report = await check(`
/** @param {int} a
 * @param {int} b
 * @requires a === -7 && b === -3
 * @ensures result === -1
 */
export function negative(a, b) { return a % b; }
/** @param {int} a
 * @param {int} b
 * @requires a === 7 && b === -3
 * @ensures result === 1
 */
export function positive(a, b) { return a % b; }
/** @param {int} a
 * @param {int} b
 * @requires a === -6 && b === 3
 * @ensures Object.is(result, -0)
 */
export function negativeZero(a, b) { return a % b; }
/** @param {int} a
 * @param {int} b
 * @requires a === 7 && b === -3
 * @ensures result === -1
 */
export function wrong(a, b) { return a % b; }
`);
  expect(report.verified.toSorted(), JSON.stringify(report.diagnostics)).toEqual([
    'negative',
    'negativeZero',
    'positive',
  ]);
  expect(report.diagnostics).toContainEqual(expect.objectContaining({ message: 'Postcondition failed' }));
}, 30000);

test('models negative zero dividends, zero divisors, and a float64 dividend', async () => {
  for (const mode of ['mixed', 'safe-integer'] as const) {
    const report = await check(
      `
/** @param {int} a
 * @param {int} b
 * @requires Object.is(a, -0) && b !== 0
 * @ensures Object.is(result, -0)
 */
export function negZero(a, b) { return a % b; }
/** @param {int} a
 * @param {int} b
 * @requires Object.is(b, -0)
 */
export function zero(a, b) { return a % b; }
`,
      mode,
    );
    expect(report.verified, JSON.stringify(report.diagnostics)).toEqual(['negZero']);
    expect(report.diagnostics).toContainEqual(expect.objectContaining({ message: 'Division by zero' }));
  }
  const floating = `
/** @param {float64} a
 * @param {int} b
 * @requires Number.isFinite(a) && b > 0
 * @ensures result < b
 */
export function floating(a, b) { return a % b; }
`;
  expect(await check(floating)).toEqual({ verified: ['floating'], diagnostics: [] });
  // A zero divisor gives NaN.
  const { diagnostics } = await check(floating.replace('b > 0', 'b >= 0'));
  expect(diagnostics).toMatchObject([{ message: 'Postcondition failed', counterexample: { b: '0' } }]);
});

test('checks literal zero divisors and evaluates negative literal divisors with truncation', async () => {
  const report = await check(`
/** @param {int} a */
export function zero(a) { return a % 0; }
/** @param {int} a
 * @requires a === -7
 * @ensures result === -1
 */
export function negative(a) { return a % -3; }
/** @param {int} a
 * @requires a === -7
 * @ensures result === -1
 */
export function positive(a) { return a % 3; }
/** @param {int} a
 * @requires a === 0
 */
export function guarded(a) { return a === 0 ? 0 : a % 0; }
`);
  expect(report.verified.toSorted()).toEqual(['guarded', 'negative', 'positive']);
  expect(report.diagnostics.map((diagnostic) => diagnostic.message)).toEqual(['Division by zero']);
});

test('checks a remainder precondition across a string-returning callee summary', async () => {
  const report = await check(`
/** @param {int} a
 * @param {int} b
 * @requires b !== 0 && a % b === 0
 * @ensures result === 'ok'
 * @returns {string}
 */
function label(a, b) { return 'ok'; }
/** @returns {string}
 * @ensures result === 'ok'
 */
export function good() { return label(6, 3); }
/** @returns {string} */
export function bad() { return label(7, 3); }
`);
  expect(report.verified).toContain('good');
  expect(report.diagnostics.map((diagnostic) => diagnostic.message)).toContain('Precondition failed calling label');
});
