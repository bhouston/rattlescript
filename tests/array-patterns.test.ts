import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-array-patterns-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
function check(text: string, isolated: boolean) {
  const file = join(dir, 'input' + ++id + '.js');
  writeFileSync(file, text);
  return verify([file], { isolated });
}

test.each([true, false])('array result patterns prove bounds, isolated %s', async (isolated) => {
  const text = `/** @param {number} v
 * @returns {readonly number[]}
 * @ensures result.length === 2 && Object.is(result[0],v) && Object.is(result[1],v) */
 export function pair(v){return [v,v];}
 /** @param {number} v
 * @returns {number}
 * @ensures Object.is(result,v) */
 export function second(v){const [a,b]=pair(v);return b;}`;
  expect(await check(text, isolated)).toEqual({ verified: ['pair', 'second'], diagnostics: [] });
  expect((await check(text.replace('[a,b]', '[a,,b]'), isolated)).diagnostics[0]?.message).toMatch(/bounds/);
  expect((await check(text.replace('[a,b]', '[a,b=0]'), isolated)).verified).not.toContain('second');
});

test.each([true, false])('a swap reads both old values before assigning, isolated %s', async (isolated) => {
  const text = `/** @param {number} a
 * @param {number} b
 * @returns {number}
 * @requires Number.isFinite(a) && Number.isFinite(b)
 * @ensures result === Math.min(a,b) */
 export function smaller(a,b){let low=a;let high=b;if(low>high)[low,high]=[high,low];return low;}`;
  expect(await check(text, isolated)).toEqual({ verified: ['smaller'], diagnostics: [] });
  expect((await check(text.replace('min', 'max').replace('return low', 'return high'), isolated)).verified).toEqual([
    'smaller',
  ]);
  expect((await check(text.replace('return low', 'return high'), isolated)).verified).toEqual([]);
  expect((await check(text.replace('let low', 'const low'), isolated)).verified).toEqual([]);
});
