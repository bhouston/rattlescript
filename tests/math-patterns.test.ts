import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-regressions-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
test.each([false, true])('#1705 isolated=%s', async (isolated) => {
  const file = join(dir, '1705.js');
  writeFileSync(
    file,
    String.raw`const { max } = Math;

/**
 * @param {number} x
 * @returns {number}
 * @requires !Number.isNaN(x)
 * @ensures result >= 0
 */
export function positive(x) {
    return max(0, x);
}
`,
  );
  const report = await verify([file], { isolated });
  expect(report.diagnostics).toEqual([]);
  expect(report.verified.length).toBeGreaterThan(0);
});
test.each([false, true])('renamed numeric property and method %s', async (isolated) => {
  const file = join(dir, 'pi.js');
  writeFileSync(
    file,
    `const {PI: circle, min: least}=Math;
 /** @returns {number}
  * @ensures result === Math.PI */
 export function f(){ return least(circle,4); }
 /** @returns {number}
  * @ensures result === 4 */
 export function wrong(){ return least(circle,4); }`,
  );
  const report = await verify([file], { isolated });
  expect(report.verified).toEqual(['f']);
  expect(report.diagnostics.map((d) => d.message)).toEqual(['Postcondition failed']);
});

test.each([false, true])('does not use a shadowed Math as the built-in %s', async (isolated) => {
  const file = join(dir, 'shadow.js');
  writeFileSync(
    file,
    `const Math={max:()=>-1};
 const {max}=Math;
 /** @returns {number}
  * @ensures result >= 0 */
 export function f(){return max(1,0);}`,
  );
  const report = await verify([file], { isolated });
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.length).toBeGreaterThan(0);
});
