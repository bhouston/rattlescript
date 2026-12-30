import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-regressions-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
test.each([false, true])('#1704 isolated=%s', async (isolated) => {
  const file = join(dir, '1704.js');
  writeFileSync(
    file,
    String.raw`const SETTINGS = Object.freeze({ gain: 2, matrix: Object.freeze({ a: 1.5, b: 2.5 }) });

/**
 * @param {number} x
 * @returns {number}
 * @requires 0 <= x && x <= 1
 * @ensures result >= 0
 */
export function apply(x) {
    return x * SETTINGS.matrix.a;
}
`,
  );
  const report = await verify([file], { isolated });
  expect(report.diagnostics).toEqual([]);
  expect(report.verified.length).toBeGreaterThan(0);
});
test.each([false, true])('#1732 isolated=%s', async (isolated) => {
  const file = join(dir, '1732.js');
  writeFileSync(
    file,
    String.raw`const letters = Object.freeze(["M", "T", "W"]);

/**
 * @returns {string[]}
 * @ensures result.length === 3
 */
export function copy() {
  return [...letters];
}
`,
  );
  const report = await verify([file], { isolated });
  expect(report.diagnostics).toEqual([]);
  expect(report.verified.length).toBeGreaterThan(0);
});
test.each([false, true])('#1742 isolated=%s', async (isolated) => {
  const file = join(dir, '1742.js');
  writeFileSync(
    file,
    String.raw`const months = 'Jan_Feb_Mar'.split('_');

/**
 * @param {int} index
 * @returns {string}
 * @requires 0 <= index && index < 3
 * @ensures first: implies(index === 0, result === 'Jan')
 */
export function monthName(index) {
    return months[index];
}
`,
  );
  const report = await verify([file], { isolated });
  expect(report.diagnostics).toEqual([]);
  expect(report.verified.length).toBeGreaterThan(0);
});
test.each([false, true])('#1743 isolated=%s', async (isolated) => {
  const file = join(dir, '1743.js');
  writeFileSync(
    file,
    String.raw`/** @type {Record<string, readonly string[]>} */
const forms = { day: ['day', 'days'], week: ['week', 'weeks'] };

/**
 * @param {string} unit
 * @returns {string}
 * @requires unit === 'day' || unit === 'week'
 * @ensures day: implies(unit === 'day', result === 'days')
 */
export function plural(unit) {
    return forms[unit][1];
}
`,
  );
  const report = await verify([file], { isolated });
  expect(report.diagnostics).toEqual([]);
  expect(report.verified.length).toBeGreaterThan(0);
});
test.each([false, true])('#1744 isolated=%s', async (isolated) => {
  const file = join(dir, '1744.js');
  writeFileSync(
    file,
    String.raw`/**
 * @param {'day' | 'week'} unit
 * @param {boolean} past
 * @returns {string}
 * @ensures week: implies(unit === 'week', result === 'a week')
 */
export function unitName(unit, past) {
    const names = { day: past ? 'yesterday' : 'a day', week: 'a week' };
    return names[unit];
}
`,
  );
  const report = await verify([file], { isolated });
  expect(report.diagnostics).toEqual([]);
  expect(report.verified.length).toBeGreaterThan(0);
});

test.each([false, true])('mutation and unknown keys prevent a proof, isolated=%s', async (isolated) => {
  for (const [name, code] of [
    [
      'changed',
      `const rows={day:["day","days"]};
      rows.day[1]="wrong";
      /** @returns {string}
       * @ensures result === "days" */
      export function f(){return rows["day"][1];}`,
    ],
    [
      'split',
      `const names="Jan_Feb".split("_");
      /** @returns {string}
       * @ensures result === "Jan" */
      export function f(){return names[1];}`,
    ],
    [
      'missing',
      `/** @param {'day'|'week'} key
       * @returns {string}
       * @ensures result === "day" */
      export function f(key){const names={day:"day",week:"week"};return names[key];}`,
    ],
  ]) {
    const file = join(dir, name + '.js');
    writeFileSync(file, code!);
    const report = await verify([file], { isolated });
    expect(report.verified).toEqual([]);
    expect(report.diagnostics.length).toBeGreaterThan(0);
  }
});
