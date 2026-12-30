import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const directory = mkdtempSync(join(tmpdir(), 'float-ranges-'));
afterAll(() => rmSync(directory, { force: true, recursive: true }));
let id = 0;
// A type such as int in a @param tag counts only in JavaScript.
async function check(source: string, isolated = false) {
  const file = join(directory, ++id + (isolated ? '.js' : '.ts'));
  writeFileSync(file, source);
  return (await verify([file], { isolated })).diagnostics;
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
const claims = async (type: string, ensures: string) =>
  (
    await check(
      `/**
 * @param {readonly number[]} xs
 * @param {${type}} size
 * @requires 1 <= size && size <= 1000
 * @returns {number[][]}
 * @ensures ${ensures}
 */
export function split(xs, size) {
  const rows = [];
  for (let start = 0; start < xs.length; start += size) rows.push(xs.slice(start, start + size));
  return rows;
}`,
      true,
    )
  ).map((d) => d.message.split('. ')[0]);
test.each(['int', 'number'])('knows the count and the lengths of the rows for a stride of type %s', async (type) => {
  const one = 'implies(xs.length > 0 && size >= xs.length, result.length === ';
  expect(await claims(type, one + '1)')).toEqual([]);
  expect(await claims(type, one + '2)')).toEqual(['Postcondition failed']);
  const three = 'implies(xs.length === 5 && size === 2, result.length === 3 && result[1].length === 2 && ';
  expect(await claims(type, three + 'result[2].length === 1)')).toEqual([]);
  expect(await claims(type, three + 'result[2].length === 2)')).toEqual(['Postcondition failed']);
});
test('does not report a state that may be impossible as a failure', async () => {
  // The loop gives 4 rows here, because it starts them at 0, 1.5, 3 and 4.5.
  for (const count of [3, 4])
    expect(await claims('number', `implies(xs.length === 5 && size === 1.5, result.length === ${count})`)).toEqual([
      'Inconclusive solver result for unproved postcondition',
    ]);
  // Another model shows a failure that happens.
  expect(await claims('number', 'result.length <= 1')).toEqual(['Postcondition failed']);
});
test('checks the statements before the loop that builds the rows', async () => {
  const split = (body: string, ensures: string, step = 'size') => `/**
 * @param {readonly number[]} xs
 * @param {int} size
 * @returns {number[][]}
 * @ensures ${ensures}
 */
export function split(xs, size) {
  ${body}
  const rows = [];
  for (let start = 0; start < xs.length; start += ${step}) rows.push(xs.slice(start, start + ${step}));
  return rows;
}`;
  const messages = async (...args: Parameters<typeof split>) =>
    (await check(split(...args), true)).map((d) => d.message.split('. ')[0]);
  const guard = 'if (!Number.isInteger(size) || size < 1) throw new Error("size");';
  const empty = '(result.length === 0) === (xs.length === 0)';
  expect(await messages(guard, empty)).toEqual([]);
  expect(await messages(guard, 'result.length === 0')).toEqual(['Postcondition failed']);
  expect((await messages('if (size < 0) throw new Error("size");', empty))[0]).toContain('stride');
  // The facts about the rows hold only where the loop runs.
  const early = 'if (size < 1) return [];';
  expect(await messages(early, 'size < 1 ? result.length === 0 : result.length <= xs.length')).toEqual([]);
  expect(await messages(early, 'size >= 1 || xs.length === 0')).toEqual(['Postcondition failed']);
  const two = 'implies(xs.length === 4 && size === 2, result.length === ';
  expect(await messages(guard + ' const step = Math.max(size, 4);', two + '1)', 'step')).toEqual([]);
  expect(await messages(guard + ' size = 1;', two + '2)')).toEqual(['Postcondition failed']);
  expect((await messages(guard, 'true', 'start'))[0]).toContain('positive stride');
  expect((await messages('if (size < 1) return other;', 'true'))[0]).toBeDefined();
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
