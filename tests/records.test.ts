import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-records-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
function check(text: string) {
  const path = join(dir, 'accessors' + id++ + '.js');
  writeFileSync(path, text);
  return verify([path], { isolated: true, numericMode: 'float64' });
}

const source = `class Mesh {
 constructor(){
   /** @type {{start:number,count:number}} */
   this.range = {start:0,count:Infinity};
 }
 /** @param {number} n
  * @returns {void}
  * @ensures Object.is(this.range.count,n)
  * @ensures Object.is(this.range.start,old(this.range.count))
  */
 update(n){this.range.start=this.range.count; this.range.count=n;}
}`;
test('void assignments read numeric record cells in program order', async () => {
  expect(await check(source)).toEqual({ verified: ['Mesh.update'], diagnostics: [] });
  const reversed = source.replace(
    'this.range.start=this.range.count; this.range.count=n;',
    'this.range.count=n; this.range.start=this.range.count;',
  );
  expect((await check(reversed)).diagnostics[0]?.message).toBe('Postcondition failed');
});
test.each([
  ['start:number', 'start?:number'],
  ['count:number', 'count:string'],
  ['start:number', 'other:number'],
  ['this.range.count=n;', 'this.range.count=n; return this;'],
  ['Object.is(this.range.count,n)', 'result === this'],
  ['this.range.count=n;', 'this.range.count=n; this.range.other=n;'],
])('rejects unsupported record projection %s -> %s', async (from, to) => {
  const report = await check(source.replace(from, to));
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.length).toBeGreaterThan(0);
});
