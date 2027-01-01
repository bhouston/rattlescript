import { test, expect } from 'vitest';
import { checker } from './adversarial-helpers.js';

const check = checker('vts-array-forward-');
test('a pure callback can receive a readonly array through another function', async () => {
  const source = `/**
 * @param {readonly number[]} values
 * @param {(value: number, index: number, array: readonly number[]) => boolean} test
 * @pure test
 * @returns {boolean}
 * @ensures values.length !== 0 || result === true
 */
function everyValues(values, test) {
  for (let i = 0; i < values.length; ++i) if (!test(values[i], i, values)) return false;
  return true;
}
/**
 * @param {readonly number[]} values
 * @param {(value: number, index: number, array: readonly number[]) => boolean} test
 * @pure test
 * @returns {boolean}
 * @ensures values.length !== 0 || result === true
 */
export function every(values, test) {
  return everyValues(values, test);
}
`;
  const report = await check(source, {});
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toContain('every');
  const bad = await check(source.replace('result === true\n */\nexport', 'result === false\n */\nexport'), {});
  expect(bad.diagnostics[0]?.message).toMatch(/Postcondition failed/);
});
