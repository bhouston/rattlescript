import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-members-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
function check(text: string, isolated: boolean, ext = 'js') {
  const path = join(dir, 'example' + id++ + '.' + ext);
  writeFileSync(path, text);
  return verify([path], { isolated });
}

const example1733 = `/**
 * @param {int} year
 * @returns {number}
 * @requires 1970 <= year && year <= 2100
 * @ensures result >= 0
 */
export function startOfYear(year) {
  return Date.UTC(year, 0, 1);
}
`;
test.each([true, false])('Support Date.UTC (isolated %s)', async (isolated) => {
  const result = await check(example1733, isolated, 'js');
  expect(result.diagnostics).toEqual([]);
  expect(result.verified.length).toBeGreaterThan(0);
});
const example1735 = `/**
 * @returns {boolean}
 * @ensures result === true || result === false
 */
export function hasRelative() {
  return typeof Intl !== "undefined" && !!Intl.RelativeTimeFormat;
}
`;
test.each([true, false])('Support Intl objects with unknown results (isolated %s)', async (isolated) => {
  const result = await check(example1735, isolated, 'js');
  expect(result.diagnostics).toEqual([]);
  expect(result.verified.length).toBeGreaterThan(0);
});
test.each(['year', 'year,11,31,23,59,59,999'])('Date.UTC(%s) is valid in this year range', async (args) => {
  const report = await check(example1733.replace('year, 0, 1', args), true);
  expect(report.diagnostics).toEqual([]);
});
test('Date.UTC is a whole time or NaN', async () => {
  const report = await check(
    example1733
      .replace('@param {int}', '@param {number}')
      .replace('@requires 1970 <= year && year <= 2100', '')
      .replace('result >= 0', 'Number.isNaN(result) || Number.isInteger(result)'),
    true,
  );
  expect(report.diagnostics).toEqual([]);
});
test.each(['1969, 11, 31', '1970, 0, 0', '275761'])('Date.UTC(%s) need not be nonnegative', async (args) => {
  const result = await check(example1733.replace('year, 0, 1', args), true);
  expect(result.diagnostics[0]?.message).toBe('Postcondition failed');
});
test.each(['true', 'false'])('the host need not report %s for an Intl feature', async (answer) => {
  const result = await check(
    example1735.replace('true || result === false', answer).replace('RelativeTimeFormat', 'DateTimeFormat'),
    true,
  );
  expect(result.diagnostics[0]?.message).toBe('Postcondition failed');
});
test('the probe must reference the platform namespace', async () => {
  const report = await check(example1735.replace('hasRelative() {', 'hasRelative() { const Intl=null;'), true);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.length).toBeGreaterThan(0);
});
