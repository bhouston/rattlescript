import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verifyWithAssumptions } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-numeric-rows-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
function check(text: string, isolated: boolean) {
  const file = join(dir, 'input' + ++id + '.js');
  writeFileSync(file, text);
  return verifyWithAssumptions([file], { isolated });
}

const source = `/**
 * @param {readonly number[][]} matrix
 * @param {readonly number[]} vector
 * @returns {number[]}
 * @ensures result.length === matrix.length
 */
export function multiply(matrix, vector) {
    return matrix.map((row) => row.reduce((sum, x, i) => sum + x * (vector[i] || 0), 0));
}
`;
test.each([true, false])('a map of numeric reductions has one result per row, isolated %s', async (isolated) => {
  const report = await check(source, isolated);
  expect(report).toMatchObject({ verified: ['multiply'], diagnostics: [] });
  expect(report.assumptions[0]?.parameters[0]).toMatchObject({ name: 'matrix', sort: 'float64[][]' });
  expect((await check(source.replace('=== matrix.length', '=== matrix.length + 1'), isolated)).verified).toEqual([]);
  expect(
    (await check(source.replace('result.length === matrix.length', 'result.every(v=>v===0)'), isolated)).verified,
  ).toEqual([]);
});
test.each([
  ['sum + x', 'sum++ + x'],
  ['vector[i] || 0', 'vector[i]'],
  ['row.reduce', 'matrix[0].reduce'],
  ['row.reduce', 'row.map'],
  ['row.reduce', 'other.reduce'],
  ['result.length === matrix.length', 'matrix[0] === 0'],
  ['(sum, x, i)', '(sum, x, i=0)'],
])('rejects unsupported row access or effects in %s -> %s', async (from, to) => {
  expect((await check(source.replace(from, to), false)).verified).toEqual([]);
});
