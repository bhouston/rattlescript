import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
import { dom } from './platforms.js';
const dir = mkdtempSync(resolve('view-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
function check(source: string) {
  const file = join(dir, 'input.ts');
  writeFileSync(file, source);
  return verify([file], { compilerOptions: dom });
}
test('a DataView over the byte window keeps its length', async () => {
  const report = await check(`
 /** @ensures result === bytes.length */
 export function size(bytes:Uint8Array):number{const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);return view.byteLength;}
 /** @ensures result.byteLength === bytes.byteLength */
 export function viewOf(bytes:Uint8Array):DataView{return new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);}
 /** @ensures target: result.byteLength > 0 */
 export function wrong(bytes:Uint8Array):DataView{return new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);}
 `);
  expect(report.diagnostics).toMatchObject([
    {
      message: expect.stringMatching(/^Postcondition failed/),
      line: 6,
      clause: 'target',
      counterexample: expect.any(Object),
    },
  ]);
  expect(report.verified).toEqual(['size', 'viewOf']);
});
test('writes need all four bytes', async () => {
  const report = await check(`
 /** @requires view.byteLength >= 4
  * @ensures result === 4 */
 export function writeOne(view:DataView):number{view.setUint32(0,1,true);return 4;}
 /** @requires view.byteLength >= 3
  * @ensures result === 4 */
 export function short(view:DataView):number{view.setUint32(0,1,true);return 4;}
 `);
  expect(report.diagnostics).toMatchObject([
    { message: 'Array index out of bounds', line: 7, counterexample: expect.any(Object) },
  ]);
  expect(report.verified).toEqual(['writeOne']);
});

test('a DataView store can change a byte array sharing the same window', async () => {
  const report = await check(`
 /** @requires bytes.length >= 4
  * @ensures target: result */
 export function stale(bytes:Uint8Array):boolean{
   const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
   bytes[0]=0;
   view.setUint32(0,1,true);
   return bytes[0]===0;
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
test('an offset from a different window remains unsupported', async () => {
  const report = await check(`/** @ensures true */
 export function invalid(bytes:Uint8Array,other:Uint8Array):DataView{return new DataView(bytes.buffer,other.byteOffset,bytes.byteLength);}`);
  expect(report.diagnostics[0]?.message).toContain('with one Uint8Array');
});

test('a DataView store can reach a Buffer slice of its input', async () => {
  const report = await check(`
 /** @requires bytes.length === 4
  * @ensures result */
 export function stale(bytes: Uint8Array): boolean {
   const view = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
   const copy = bytes.slice();
   const before = copy[0];
   view.setUint32(0,1,true);
   return copy[0] === before;
 }`);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]?.message).toContain('Buffer.slice shares memory');
});
