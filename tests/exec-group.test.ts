import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-regressions-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
test.each([false, true])('#1727 isolated=%s', async (isolated) => {
  const file = join(dir, '1727.js');
  writeFileSync(
    file,
    String.raw`/**
 * @param {string} text
 * @returns {number}
 * @ensures !Number.isNaN(result)
 */
export function hours(text) {
  const match = /^UTC([+-]\d{1,2})$/.exec(text);
  return match ? parseInt(match[1], 10) : 0;
}
`,
  );
  const report = await verify([file], { isolated });
  expect(report.diagnostics).toEqual([]);
  expect(report.verified.length).toBeGreaterThan(0);
});

test.each([false, true])('exec keeps the interior and requires a match %s', async (isolated) => {
  for (const [name, pattern, body, claim] of [
    ['interior', '/^x([A-Z]+)!$/', 'm?m[1]:""', 'implies(text === "xAB!", result === "AB")'],
    ['unchecked', '/^(a)$/', 'm[1]', 'result === text'],
    ['optional', '/^(a)?$/', 'm?m[1]:text', 'result === text'],
    ['wrong', '/^x(.*)$/', 'm?m[1]:text', 'result === text'],
  ] as const) {
    const file = join(dir, name + '.js');
    writeFileSync(
      file,
      `/** @param {string} text
  * @returns {string}
  * @ensures ${claim} */
 export function f(text){const m=${pattern}.exec(text);return ${body};}`,
    );
    const report = await verify([file], { isolated });
    expect(report.verified, name).toEqual(name === 'interior' ? ['f'] : []);
    expect(report.diagnostics.length, name).toBe(name === 'interior' ? 0 : 1);
  }
});

test('a sign without a digit can parse as NaN', async () => {
  const file = join(dir, 'sign.js');
  writeFileSync(
    file,
    `/** @returns {number}
 * @ensures !Number.isNaN(result) */
 export function f(){return parseInt("-",10);}`,
  );
  const report = await verify([file]);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.length).toBeGreaterThan(0);
});
