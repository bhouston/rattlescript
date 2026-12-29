import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const directory = mkdtempSync(join(tmpdir(), 'float-ranges-'));
afterAll(() => rmSync(directory, { force: true, recursive: true }));
let id = 0;
async function check(source: string) {
  const file = join(directory, ++id + '.ts');
  writeFileSync(file, source);
  return (await verify([file])).diagnostics;
}

const binary = `/** @ensures result >= -1 && result < a.length */
export function binarySearch(a: number[], x: number): number {
  let lo = 0;
  let hi = a.length;
  while (lo < hi) {
    const mid = lo + Math.floor((hi - lo) / 2);
    if (a[mid] === x) return mid;
    if (a[mid] < x) lo = mid + 1;
    else hi = mid;
  }
  return -1;
}`;
const sum = `/**
 * @requires xs.every(x => 0 <= x && x <= 100)
 * @ensures result >= 0
 */
export function total(xs: number[]): number {
  return xs.reduce((sum, x) => sum + x, 0);
}`;
test('checks reads within a shrinking interval and still catches an inclusive upper index', async () => {
  expect(await check(binary)).toEqual([]);
  expect((await check(binary.replace('a[mid]', 'a[hi]')))[0]?.message).toContain('out of bounds');
});
test('checks the sign of a nonnegative rounded sum without an annotation', async () => {
  expect(await check(sum)).toEqual([]);
  expect((await check(sum.replace('sum + x', 'sum - x')))[0]?.message).toContain('Postcondition failed');
  expect((await check(sum.replace('0 <= x', '-1 <= x')))[0]?.message).toContain('Postcondition failed');
});
