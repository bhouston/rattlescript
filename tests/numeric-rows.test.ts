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

async function typed(text: string) {
  const file = join(dir, 'input' + ++id + '.ts');
  writeFileSync(file, "import type { int, uint8 } from '@verifyscript/core';\n" + text);
  const { verified, diagnostics } = await verifyWithAssumptions([file]);
  return { verified, messages: diagnostics.map((d) => d.message) };
}
const pairs = 'ring.every((p) => p.length === 2)';

test.each([
  ['number', 'return ring[0][0];', `ring.length >= 1 && ${pairs}`, 'Object.is(result, ring[0][0])'],
  ['number', 'const [, y] = ring[0]; return y;', `ring.length >= 1 && ${pairs}`, 'Object.is(result, ring[0][1])'],
  ['number', 'return ring.length > 0 ? ring[0].length : 2;', pairs, 'result === 2'],
  [
    'number',
    'let n = 0; for (const [x, y] of ring) if (x > y) n++; for (const p of ring) if (p[0] > p[1]) n++; return n;',
    pairs,
    'result >= 0',
  ],
  [
    'number',
    'return ring.findIndex((p) => p[0] > p[1]);',
    'ring.every((p) => p.length === 2 && p[0] < p[1])',
    'result < 0',
  ],
  ['number[]', 'return ring.map((p) => p[1]);', pairs, 'result.every((y, i) => Object.is(y, ring[i][1]))'],
  [
    'boolean',
    'const a = ring[0]; const b = ring[ring.length - 1]; return a[0] === b[0] && a[1] === b[1];',
    `ring.length > 3 && ${pairs} && ring[0] === ring[ring.length - 1] && ring[0][0] < ring[0][1]`,
    'result === (ring[0][0] === ring[ring.length - 1][0])',
  ],
])('reads the rows of an array: %s { %s }', async (result, body, requires, ensures) => {
  for (const type of ['number[][]', 'readonly (readonly number[])[]']) {
    const source = (post: string) =>
      typed(
        `/** @requires ${requires}\n * @ensures ${post} */\nexport function f(ring: ${type}): ${result} { ${body} }`,
      );
    expect(await source(ensures)).toEqual({ verified: ['f'], messages: [] });
    expect((await source(`!(${ensures})`)).verified).toEqual([]);
  }
});

test.each([
  ['', 'return ring[0][0];', 'Array index out of bounds'],
  ['ring.length > 0', 'return ring[0][0];', 'Array index out of bounds'],
  ['ring.length > 0', 'const [x] = ring[0]; return x;', 'Array index out of bounds'],
  ['ring.length > 0 && ring[0].length > 0', 'return ring[0][-1];', 'Array index out of bounds'],
  ['ring.length > 0', 'ring[0][0] = 1; return 0;', 'array index in bounds'],
  ['ring.length > 0 && ring[0].length > 0', 'const p = ring[0]; p[0] = 1; return 0;', 'is changed here'],
  ['', 'for (const p of ring) p.push(1); return 0;', 'push is supported only on a local array'],
  ['ring.length > 0', 'ring[0] = [1]; return 0;', 'is changed here'],
  ['ring.length > 0', 'ring[0].reverse(); return 0;', 'whose behavior is unknown'],
])('refuses with @requires %s: %s', async (requires, body, message) => {
  const { verified, messages } = await typed(
    `/** ${requires && '@requires ' + requires} */\nexport function f(ring: number[][]): number { ${body} }`,
  );
  expect(verified).toEqual([]);
  expect(messages).toEqual(expect.arrayContaining([expect.stringContaining(message)]));
});

test('two places in an array have the same elements only if they hold the same row', async () => {
  const f = (requires: string) =>
    typed(`/** @requires ring.length > 1 && ring[0].length > 0 && ring[1].length > 0${requires}
 * @ensures Object.is(ring[0][0], ring[1][0]) */
export function f(ring: number[][]): number { return 0; }`);
  expect(await f(' && ring[0] === ring[1]')).toEqual({ verified: ['f'], messages: [] });
  expect(await f('')).toEqual({ verified: [], messages: ['Postcondition failed'] });
});

test('a call passes an array with its rows', async () => {
  const source = (bound: number, rows = 'number[][]') =>
    typed(`/** @requires ring.length > 0 && ring[0].length > 0 && ring[0][0] > 3
 * @ensures Object.is(result, ring[0][0]) */
function first(ring: number[][]): number { return ring[0][0]; }
/** @requires r.length > 0 && r[0].length > 0 && r[0][0] > ${bound}
 * @ensures Object.is(result, r[0][0]) */
export function f(r: ${rows}): number { return first(r); }`);
  expect(await source(4)).toEqual({ verified: ['first', 'f'], messages: [] });
  expect(await source(2)).toEqual({ verified: ['first'], messages: ['Precondition failed calling first'] });
  expect((await source(4, 'int[][]')).messages).toEqual([
    expect.stringContaining('rows with elements of type float64'),
  ]);
  // A row of number[] can have a fraction, which a function that takes int[][] does not expect.
  const { verified } = await typed(`/** @requires m.length > 0 && m[0].length > 0 */
function whole(m: int[][]): int { return m[0][0]; }
/** @requires m.length > 0 && m[0].length > 0
 * @ensures Number.isInteger(result) */
export function f(m: number[][]): number { return whole(m); }`);
  expect(verified).toEqual(['whole']);
});

test.each(['string', 'boolean', 'bigint', 'int'])('rows of %s', async (type) => {
  const source = (post: string) =>
    typed(`/** @requires m.length > 0 && m[0].length > 0\n * @ensures ${post} */
export function f(m: ${type}[][]): ${type} { return m[0][0]; }`);
  expect(await source('result === m[0][0]')).toEqual({ verified: ['f'], messages: [] });
  expect(await source('result !== m[0][0]')).toEqual({ verified: [], messages: ['Postcondition failed'] });
});

test('rows need numbers without a range', async () => {
  expect((await typed('export function f(m: uint8[][]): number { return m.length; }')).messages).toEqual([
    expect.stringContaining('need the type number or int, not uint8'),
  ]);
});

test('rows in an isolated JavaScript function', async () => {
  const f = (post: string) =>
    check(
      `/** @param {number[][]} m\n * @requires m.length > 0 && m[0].length > 0\n * @ensures ${post} */
export function f(m) { return m[0][0]; }`,
      true,
    );
  expect(await f('Object.is(result, m[0][0])')).toMatchObject({ verified: ['f'], diagnostics: [] });
  expect((await f('result === m[0][0]')).verified).toEqual([]);
});
test('a row selected in a for-of stays in the original table', async () => {
  const code = `/**
 * @param {int} movement
 * @returns {number}
 * @requires 2 <= movement && movement <= 123
 * @ensures 0 <= result && result <= 175
 */
export function decode(movement) {
  const bands = [
    [2, 0.125, 0.125],
    [39, 15, 1],
    [94, 70, 2],
  ];
  let band = bands[0];
  /** @invariant band[0] <= movement && 0 <= band[1] && 0 <= band[2] */
  for (const candidate of bands) if (movement >= candidate[0]) band = candidate;
  const [firstCode, firstKt, stepKt] = band;
  return firstKt + (movement - firstCode) * stepKt;
}`;
  const result = await check(code, true);
  expect(result.diagnostics).toEqual([]);
  expect(result.verified).toContain('decode');
  expect(
    (
      await check(code.replace('2 <= movement && movement <= 123', 'movement === 2').replace('<= 175', '<= 0'), true)
    ).diagnostics.map((d) => d.message),
  ).toContain('Postcondition failed');
  expect((await check(code.replace('bands[0]', 'bands[3]'), true)).verified).not.toContain('decode');
});

test('a JavaScript matrix shares its rows with an output vector', async () => {
  const text = `/** @param {number[][]} a
 * @returns {number[][]}
 * @requires a.length === 2 && a[0].length === 2 && a[1].length === 2
 * @ensures result.length === 2 */
export function clear(a) { a[0][0] = 0; return a; }
/** @param {number[][]} a
 * @param {number[]} b
 * @returns {number[]}
 * @requires a.length === 1 && a[0].length === 1 && b.length === 1
 * @ensures result.length === 1 */
export function divide(a, b) { b[0] = b[0] / a[0][0]; return b; }`;
  expect(await check(text, false)).toMatchObject({ verified: ['clear', 'divide'], diagnostics: [] });
  const growing = await check(text.replace('b[0] = b[0]', 'b[b.length] = b[0]'), false);
  expect(growing.diagnostics.map((d) => d.message).join()).toContain('write only within the current array length');
});
