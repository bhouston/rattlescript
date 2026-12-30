import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify, verifyWithAssumptions } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-isolated-arrays-'));
afterAll(() => rmSync(dir, { force: true, recursive: true }));
let id = 0;
function fixture(source: string) {
  const file = join(dir, `example${++id}.js`);
  writeFileSync(file, source);
  return file;
}

const source = `
  /** @param {readonly number[]} xs
   * @param {number} k
   * @returns {number}
   * @requires xs.length > 0
   * @ensures Object.is(result, xs[0] * k)
   */
  export function scaled(xs, k) { return xs[0] * k; }
  /** @param {readonly bigint[]} xs
   * @returns {bigint}
   * @requires xs.every((x) => x >= 0n)
   * @ensures result >= 0n
   */
  export function total(xs) { let sum = 0n; for (const x of xs) sum += x; return sum; }
  /** @param {readonly number[]} xs
   * @returns {readonly number[]}
   * @ensures result.length === xs.length
   */
  export function halves(xs) { return xs.map((x) => x / 2); }
  /** @param {readonly number[]} xs
   * @returns {number}
   * @requires xs.length > 0
   * @ensures result === xs[0]
   */
  export function first(xs) { return xs[0]; }
  /** @param {number} x
   * @returns {number}
   * @ensures Object.is(result, x)
   */
  export function plain(x) { return x; }
`;

test('isolated functions accept readonly arrays', async () => {
  const file = fixture(source);
  const report = await verifyWithAssumptions([file], { isolated: true });
  expect(report.verified).toEqual(['scaled', 'total', 'halves', 'plain']);
  // Reflexivity of === fails for NaN, so number is still binary64.
  expect(report.diagnostics).toMatchObject([
    { message: 'Postcondition failed', line: 23, counterexample: { xs: '[NaN]', $result: 'NaN' } },
  ]);
  expect(report.assumptions.map((a) => [a.name, a.numericMode])).toEqual([
    ['scaled', 'mixed'],
    ['total', 'mixed'],
    ['halves', 'mixed'],
    ['plain', 'float64'],
  ]);

  const explicit = await verify([file], { isolated: true, numericMode: 'float64' });
  expect(explicit).toEqual({ verified: report.verified, diagnostics: report.diagnostics });
  // Outside isolated mode, explicit float64 mode has no integers for an index.
  const plain = fixture(
    '/** @param {readonly number[]} xs\n * @ensures result\n */\nexport function f(xs) { return true; }',
  );
  expect((await verify([plain], { numericMode: 'float64' })).diagnostics).toMatchObject([
    { message: 'Array parameters are unsupported in float64 mode' },
  ]);
});

test('isolated array functions agree with Node on binary64 results', async () => {
  const claims = [
    '0.1 + 0.2 === 0.30000000000000004',
    '1 / 3 === 0.3333333333333333',
    '1 / -0 === -Infinity',
    'Object.is(0 * -1, -0)',
    'Object.is(-0 + 0, 0)',
    'Object.is(Math.round(-0.5), -0)',
    'Object.is(Math.trunc(-1 / 2), -0)',
    'Object.is(Math.max(-0, 0), 0)',
    'Object.is(-5 % 5, -0)',
    '9007199254740991 + 0.5 === 9007199254740992',
    'Number.MAX_VALUE * 2 === Infinity',
    'Number.isNaN(0 / 0)',
  ];
  // eslint-disable-next-line no-eval
  for (const claim of claims) expect((0, eval)(claim), claim).toBe(true);
  const functions = [...claims, ...claims.map((c) => `!(${c})`)].map(
    (claim, i) => `/** @param {readonly number[]} xs\n * @returns {boolean}\n * @ensures result\n */
    export function f${i}(xs) { return ${claim}; }`,
  );
  const report = await verify([fixture(functions.join('\n'))], { isolated: true });
  expect(report.verified).toEqual(claims.map((_, i) => 'f' + i));
  expect(report.diagnostics.map((d) => d.message)).toEqual(claims.map(() => 'Postcondition failed'));
});

test('isolated array functions keep index checks, and writes stay rejected', async () => {
  const report = await verify(
    [
      fixture(`
  /** @param {readonly number[]} xs
   * @param {number} i
   * @returns {number}
   * @requires i >= 0 && i < xs.length
   * @ensures Object.is(result, xs[i])
   */
  export function at(xs, i) { return xs[i]; }
  /** @param {readonly number[]} xs
   * @param {int} i
   * @returns {number}
   * @ensures true
   */
  export function outside(xs, i) { return xs[i]; }
  /** @param {number[]} xs
   * @returns {number}
   * @ensures true
   */
  export function mutable(xs) { xs.length = 0; return 0; }
  export class Reader {
    /** @param {readonly number[]} xs
     * @returns {number}
     * @ensures true
     */
    size(xs) { return xs.length; }
  }
`),
    ],
    { isolated: true },
  );
  expect(report.verified).toEqual(['Reader.size']);
  expect(report.diagnostics.map((d) => d.message).toSorted()).toEqual([
    'Array index out of bounds',
    'Array parameter xs is changed here, but a checked function can only read it. Build a new array with map or push instead',
    'Conversion to int requires a safe integer',
  ]);
});

test('isolated writes to array parameters preserve old values even for equal indices', async () => {
  const swap = `/** @param {number[]} xs
   * @param {int} i
   * @param {int} j
   * @requires 0 <= i && i < xs.length && 0 <= j && j < xs.length
   * @ensures Object.is(xs[i], old(xs[j])) && Object.is(xs[j], old(xs[i])) */
 export function swap(xs,i,j){const saved=xs[i];xs[i]=xs[j];xs[j]=saved;}`;
  const check = (text: string) => verify([fixture(text)], { isolated: true });
  expect(await check(swap)).toEqual({ verified: ['swap'], diagnostics: [] });
  expect((await check(swap.replace('xs[j]=saved', 'xs[j]=xs[i]'))).verified).toEqual([]);
  expect((await check(swap.replace('i < xs.length', 'i <= xs.length'))).verified).toEqual([]);
  expect((await check(swap.replace('{number[]}', '{readonly number[]}'))).verified).toEqual([]);
});

test('isolated tuple results use the declared positions', async () => {
  const gray = `/** @param {number} v
   * @returns {[number,number,number]}
   * @ensures Object.is(result[0],v) */
 export function gray(v){return [v,v,v];}`;
  expect(await verify([fixture(gray)], { isolated: true })).toEqual({ verified: ['gray'], diagnostics: [] });
  expect((await verify([fixture(gray.replace('[v,v,v]', '[0,v,v]'))], { isolated: true })).verified).toEqual([]);
});
