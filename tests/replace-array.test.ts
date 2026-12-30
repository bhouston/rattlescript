import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-replace-array-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
function check(text: string, isolated: boolean) {
  const file = join(dir, 'input' + ++id + '.js');
  writeFileSync(file, text);
  return verify([file], { isolated });
}

test.each([true, false])('a local takes new array values on loop iterations, isolated %s', async (isolated) => {
  const source = `/**
 * @param {int} n
 * @returns {number[]}
 * @requires 1 <= n && n <= 100
 * @ensures result.length === n
 */
export function grow(n) {
    /** @type {number[]} */
    let row = [1];
    /** @invariant 1 <= i && i <= n && row.length === i */
    for (let i = 1; i < n; i++) row = [...row, 1];
    return row;
}
`;
  expect(await check(source, isolated)).toEqual({ verified: ['grow'], diagnostics: [] });
  expect((await check(source.replace('[...row, 1]', '[...row]'), isolated)).verified).toEqual([]);
  expect((await check(source.replace('[...row, 1]', 'row'), isolated)).verified).toEqual([]);
});
test('a saved alias keeps its original elements on both branches', async () => {
  const text = `/** @param {boolean} flag
  * @returns {number}
  * @ensures result === (flag ? 3 : 2) */
 export function read(flag){let row=[1];const oldRow=row;if(flag)row=[2];return row[0]+oldRow[0];}`;
  expect(await check(text, false)).toEqual({ verified: ['read'], diagnostics: [] });
  expect((await check(text.replace('3 : 2', '4 : 2'), false)).verified).toEqual([]);
});
