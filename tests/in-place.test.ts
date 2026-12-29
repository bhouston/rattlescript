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

const sort = `export function insertionSort(a: number[]): void {
  for (let i = 1; i < a.length; i++) {
    const key = a[i];
    let j = i;
    while (j > 0 && a[j - 1] > key) {
      a[j] = a[j - 1];
      j--;
    }
    a[j] = key;
  }
}`;
test('insertion sort', async () => {
  expect(await check(sort)).toEqual([]);
});
test('invalid shifts fail the index check', async () => {
  expect((await check(sort.replace('j > 0', 'j >= 0')))[0]?.message).toContain('Array index out of bounds');
});
test('a write is visible after a call, including through aliases', async () => {
  const update = `/** @requires a.length > 0 */
 export function update(a:number[]):void {a[0]=1;}`;
  const caller = `/**
 * @requires a.length > 0
 * @ensures result === 1
 */
 export function caller(a:number[]):number { update(a); return a[0]; }`;
  expect(await check(update + '\n' + caller)).toEqual([]);
  const alias = `/**
 * @requires a.length > 0 && b.length > 0 && b[0] === 0
 * @ensures result === 0
 */
 export function alias(a:number[],b:number[]):number { update(a); return b[0]; }`;
  expect((await check(update + '\n' + alias))[0]?.message).toContain('Postcondition failed');
});
