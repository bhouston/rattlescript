import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-regressions-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
test.each([false, true])('#1745 isolated=%s', async (isolated) => {
  const file = join(dir, '1745.js');
  writeFileSync(
    file,
    String.raw`/**
 * @param {string} text
 * @returns {boolean}
 * @ensures end: implies(text.endsWith('é'), result)
 */
export function endsWithAccent(text) {
    return /é$/i.test(text);
}
`,
  );
  const report = await verify([file], { isolated });
  expect(report.diagnostics).toEqual([]);
  expect(report.verified.length).toBeGreaterThan(0);
});
test.each([false, true])('#1746 isolated=%s', async (isolated) => {
  const file = join(dir, '1746.js');
  writeFileSync(
    file,
    String.raw`/**
 * @param {string} text
 * @returns {boolean}
 * @ensures afternoon: implies(text === 'μμ', result)
 * @ensures morning: implies(text === 'πμ', !result)
 */
export function isAfternoon(text) {
    return text.toLowerCase().charAt(0) === 'μ';
}
`,
  );
  const report = await verify([file], { isolated });
  expect(report.diagnostics).toEqual([]);
  expect(report.verified.length).toBeGreaterThan(0);
});
test.each([false, true])('#1747 isolated=%s', async (isolated) => {
  const file = join(dir, '1747.js');
  writeFileSync(
    file,
    String.raw`/**
 * @param {string} text
 * @returns {string}
 * @requires text.length >= 2
 * @ensures two: result === text.slice(0, 2)
 */
export function firstTwo(text) {
    return text.substr(0, 2);
}
`,
  );
  const report = await verify([file], { isolated });
  expect(report.diagnostics).toEqual([]);
  expect(report.verified.length).toBeGreaterThan(0);
});
test.each([false, true])('#1753 isolated=%s', async (isolated) => {
  const file = join(dir, '1753.js');
  writeFileSync(
    file,
    String.raw`/**
 * @param {string} text
 * @returns {string}
 * @ensures ending: implies(text.endsWith('y'), result.endsWith('ies'))
 */
export function pluralize(text) {
    return text.replace(/(y|e)$/, 'ies');
}
`,
  );
  const report = await verify([file], { isolated });
  expect(report.diagnostics).toEqual([]);
  expect(report.verified.length).toBeGreaterThan(0);
});

test('case pairs, alternative suffixes and negative counts have distinct results', async () => {
  const file = join(dir, 'wrong.ts');
  writeFileSync(
    file,
    `
 /** @ensures !result */
 export function accent(): boolean { return /é/i.test('É'); }
 /** @ensures result === "ies" */
 export function suffix(): string { return "yes".replace(/(y|e)$/, "ies"); }
 /** @ensures result === "bc" */
 export function count(): string { return "abc".substr(-2,-1); }
 `,
  );
  const report = await verify([file]);
  expect(report.diagnostics.map((d) => d.message)).toEqual(Array(3).fill('Postcondition failed'));
});
