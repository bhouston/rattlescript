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

const chunk = `/**
 * @requires 1 <= size && size <= 1000
 * @ensures result.length <= xs.length
 */
export function chunk<T>(xs: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += size) {
    out.push(xs.slice(i, i + size));
  }
  return out;
}`;
test('bounds a generic slice builder with a fractional or integer stride', async () => {
  expect(await check(chunk)).toEqual([]);
  expect(await check(chunk.replace('result.length <= xs.length', 'xs.length === 0 || result[0].length > 0'))).toEqual(
    [],
  );
  expect((await check(chunk.replace('1 <= size', '0 <= size')))[0]?.message).toContain('stride');
  expect((await check(chunk.replace('i += size', 'i += 0')))[0]?.message).toContain('stride');
  expect((await check(chunk.replace('result.length <= xs.length', 'result.length > 0')))[0]?.message).toContain(
    'Postcondition failed',
  );
});
const rows = (claim: string) => `/** @ensures ${claim} */
export function f(x:number):number[][] {return [[x],[]];}`;
test('checks both dimensions and keeps row lengths separate from row values', async () => {
  expect(await check(rows('result.length === 2 && result[0].length === 1 && result[1].length === 0'))).toEqual([]);
  expect((await check(rows('result[2].length === 1')))[0]?.message).toContain('out of bounds');
  expect((await check(rows('result[1][0] === 0')))[0]?.message).toContain('Inner array index out of bounds');
  expect((await check(rows('result[0][0] === 1')))[0]?.message).toContain('Postcondition failed');
  expect((await check(rows('result.every(row=>row.length > 0)')))[0]?.message).toContain('row');
});
