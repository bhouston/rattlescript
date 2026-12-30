import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-regressions-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
test.each([false, true])('#1717 isolated=%s', async (isolated) => {
  const file = join(dir, '1717.js');
  writeFileSync(
    file,
    String.raw`/**
 * @param {number} x
 * @returns {number}
 * @requires !Number.isNaN(x)
 * @ensures result >= 0
 */
export default (x) => Math.max(0, x);
`,
  );
  const report = await verify([file], { isolated });
  expect(report.diagnostics).toEqual([]);
  expect(report.verified.length).toBeGreaterThan(0);
});
test.each([false, true])('#1718 isolated=%s', async (isolated) => {
  const file = join(dir, '1718.js');
  writeFileSync(
    file,
    String.raw`// @requires jquery, an old note for a script bundler

/**
 * @param {number} x
 * @returns {number}
 * @requires !Number.isNaN(x)
 * @ensures result >= 0
 */
export function positive(x) {
    return Math.max(0, x);
}
`,
  );
  const report = await verify([file], { isolated });
  expect(report.diagnostics).toEqual([]);
  expect(report.verified.length).toBeGreaterThan(0);
});
test.each([false, true])('#1719 isolated=%s', async (isolated) => {
  const file = join(dir, '1719.js');
  writeFileSync(
    file,
    String.raw`const state = { unit: 'px' };

/**
 * @param {string} unit
 * @returns {void}
 * @ensures state.unit === unit
 */
export function setUnit(unit) {
    state.unit = unit;
}

/**
 * @returns {string}
 * @ensures result === state.unit
 */
export function getUnit() {
    return state.unit;
}
`,
  );
  const report = await verify([file], { isolated });
  expect(report.diagnostics.map((d) => d.message).join(' ')).toContain('Pass state as an object parameter');
  expect(report.verified).toEqual([]);
});
test.each([false, true])('default arrow checks the actual body, isolated=%s', async (isolated) => {
  const file = join(dir, 'wrong.js');
  writeFileSync(
    file,
    '/** @param {number} x\n * @returns {number}\n * @ensures result > 0 */\nexport default (x) => x;',
  );
  expect((await verify([file], { isolated })).diagnostics[0]?.message).toContain('Postcondition failed');
});
