import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
import { node } from './platforms.js';
const dir = mkdtempSync(resolve('buffer-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
function check(source: string) {
  const file = join(dir, 'input.js');
  writeFileSync(file, source);
  return verify([file], { compilerOptions: { ...node, allowJs: true, checkJs: true } });
}
test('a zero-filled buffer supports indexed writes and a Uint8Array result', async () => {
  const report = await check(`
 /** @returns {Uint8Array}
  * @ensures result.length === 2 && result[0] === 120 && result[1] === 156 */
 export function header(){const a=Buffer.alloc(2); a[0]=120; a[1]=156; return a;}
 /** @returns {number}
  * @ensures result === 0 */
 export function zero(){const a=Buffer.alloc(1);return a[0];}
 /** @returns {number}
  * @ensures target: result === 0 */
 export function wrong(){const a=Buffer.alloc(1);a[0]=4;return a[0];}
 `);
  expect(report.diagnostics).toMatchObject([
    {
      message: expect.stringMatching(/^Postcondition failed/),
      line: 9,
      clause: 'target',
      counterexample: expect.any(Object),
    },
  ]);
  expect(report.verified).toEqual(['header', 'zero']);
});

test('an explicit fill value must not inherit zero initialization', async () => {
  const report = await check(`/** @returns {number}
 * @ensures result === 0 */
 export function other(){const a=Buffer.alloc(1,4); return a[0];}`);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]?.message).toContain('Unsupported library method');
});
