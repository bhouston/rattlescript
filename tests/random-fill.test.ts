import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
import { node } from './platforms.js';
const dir = mkdtempSync(resolve('random-fill-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
function check(source: string) {
  const file = join(dir, 'input.js');
  writeFileSync(file, source);
  return verify([file], { compilerOptions: { ...node, allowJs: true, checkJs: true } });
}
test('randomFillSync overwrites zeroes with independent unsigned values', async () => {
  const report = await check(`import crypto from 'node:crypto';
 /** @param {int} size
  * @returns {int}
  * @requires 1 <= size && size <= 100
  * @ensures result >= 0 */
 export function pick(size){const a=new Uint32Array(size); crypto.randomFillSync(a); return a[0];}
 /** @returns {boolean}
  * @ensures target: result */
 export function wrong(){const a=new Uint32Array(2);crypto.randomFillSync(a);return a[0]===a[1];}
 `);
  expect(report.diagnostics).toMatchObject([
    {
      message: expect.stringMatching(/^Postcondition failed/),
      line: 8,
      clause: 'target',
      counterexample: expect.any(Object),
    },
  ]);
  expect(report.verified).toEqual(['pick']);
});

test('a second fill can change a byte even when the length is unchanged', async () => {
  const report = await check(`import * as crypto from 'node:crypto';
 /** @returns {boolean}
  * @ensures target: result */
 export function wrong(){
 const a=new Uint8Array(1);
 crypto.randomFillSync(a);
 const first=a[0];
 crypto.randomFillSync(a);
 return a[0]===first;
 }`);
  expect(report.diagnostics).toMatchObject([
    {
      message: expect.stringMatching(/^Postcondition failed/),
      line: 3,
      clause: 'target',
      counterexample: expect.any(Object),
    },
  ]);
});

test('a fill with an offset remains unsupported', async () => {
  const report = await check(`import crypto from 'node:crypto';
 /** @returns {number}
  * @ensures result === 0 */
 export function partial(){
 const a=new Uint8Array(2);
 crypto.randomFillSync(a,1);
 return a[0];
 }`);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]?.message).toContain('Cannot use randomFillSync');
});

test('randomFillSync can overwrite a Buffer slice observed through a Uint8Array parameter', async () => {
  const report = await check(`import crypto from 'node:crypto';
 /** @param {Uint8Array} bytes
  * @returns {boolean}
  * @requires bytes.length === 1
  * @ensures result */
 export function stale(bytes) {
   const copy = bytes.slice();
   const before = copy[0];
   crypto.randomFillSync(bytes);
   return copy[0] === before;
 }`);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]?.message).toContain('Buffer.slice shares memory');
});
