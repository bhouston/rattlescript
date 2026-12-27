import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { verify, type Options } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'rattlescript-jsdoc-arrows-'));
afterAll(() => rmSync(dir, { force: true, recursive: true }));
let id = 0;
function check(source: string, options: Options = {}, extension = 'js') {
  const file = join(dir, `example${++id}.${extension}`);
  writeFileSync(file, source);
  return verify([file], options);
}
// The text a diagnostic points at, up to the end of its line.
const at = (source: string, d: { line: number; column: number }) => source.split('\n')[d.line - 1]!.slice(d.column - 1);

const good = `
const RATE = 0.2;
/**
 * @param {bigint} a
 * @returns {bigint}
 * @ensures positive: result >= 0n
 */
const abs = (a) => {
  if (a < 0n) return -a;
  return a;
};
/**
 * @param {bigint} a
 * @ensures result > 0n
 */
export const next = (a) => abs(a) + 1n;
/**
 * @param {number} a
 * @returns {number}
 * @ensures Object.is(result, a * 0.2)
 */
export const tax = (a) => a * RATE;
/**
 * @param {number} a
 * @returns {number}
 * @ensures Object.is(result, a * 0.2)
 */
export const taxBlock = (a) => { return a * RATE; };
/**
 * @param {bigint} a
 * @returns {boolean}
 * @ensures result === !(a <= 0n)
 */
export const positive = (a) => a > 0n;
`;

const wrong = `
/** @param {bigint} a
 * @returns {bigint}
 * @requires a > 0n
 * @ensures result <= a
 */
const half = (a) => a / 2n;
/**
 * @param {int} a
 * @returns {int}
 * @requires a >= 0 && a < 100
 * @ensures bigger: result > a
 */
export const f = (a) => a - 1;
/**
 * @param {bigint} a
 * @returns {bigint}
 * @requires a !== 1n
 * @ensures true
 */
export const g = (a) =>
  // The divisor can be zero.
  1n +
    10n / a;
/**
 * @param {bigint} a
 * @returns {bigint}
 * @ensures true
 */
export const h = (a) => half(a); /* trailing */ export const missing = 1;
/** @param {bigint} a
 * @returns {bigint}
 * @ensures result === a
 */
export const k = (a) => { return a + 1n; };
`;

describe.each([{}, { isolated: true }])('with options %j', (options) => {
  test('verifies contracts on const arrows with either body form', async () => {
    const report = await check(good, options);
    expect(report.diagnostics).toEqual([]);
    expect(report.verified).toEqual(['abs', 'next', 'tax', 'taxBlock', 'positive']);
  });

  test('reports counterexamples at the original positions', async () => {
    const report = await check(wrong, options);
    expect(report.verified).toEqual(['half']);
    expect(report.diagnostics.map((d) => [d.message, at(wrong, d)])).toEqual([
      ['Postcondition failed', 'result > a'],
      ['Division by zero', '10n / a;'],
      ['Precondition failed calling half', 'half(a); /* trailing */ export const missing = 1;'],
      ['Postcondition failed', 'result === a'],
    ]);
    expect(report.diagnostics[0]).toMatchObject({ clause: 'bigger', counterexample: { a: '0', $result: '-1' } });
    expect(report.diagnostics[1]).toMatchObject({ counterexample: { a: '0' } });
  });

  const tags = '/** @param {bigint} a\n * @returns {bigint}\n * @ensures result === a\n */\n';
  test.each([
    ['a reassignable binding', tags + 'export let f = (a) => a;', 'Expected a contract'],
    ['several bindings', tags + 'export const f = (a) => a, one = 1;', 'Expected a contract'],
    ['a function expression', tags + 'export const f = function (a) { return a; };', 'Expected a contract'],
    ['a generator', tags + 'export const f = function* (a) { return a; };', 'Expected a contract'],
    ['a nested arrow', 'export const o = {\n' + tags + 'f: (a) => a };', 'Expected a contract'],
    ['a comment inside the declaration', 'export const f = ' + tags + '(a) => a;', 'Expected a contract'],
    [
      'an async arrow',
      tags.replace('{bigint}\n', '{Promise<bigint>}\n').replace('result === a', 'true') +
        'export const f = async (a) => a;',
      'an async arrow function',
    ],
    ['this', tags + 'export const f = (a) => this;', 'TS2322'],
    [
      'a binding with a rest parameter',
      '/** @type {(...a: bigint[]) => bigint}\n * @ensures result === a\n */\nexport const f = (a) => a;',
      'Write the types on the function instead, with @param and @returns',
    ],
    [
      'a satisfies tag',
      '/** @satisfies {(a: number) => int}\n * @ensures result === a\n */\nexport const f = (a) => a;',
      'arrow',
    ],
  ])('rejects %s', async (_, source, message) => {
    const report = await check(source, options);
    expect(report.verified).toEqual([]);
    expect(report.diagnostics.map((d) => d.message).join('\n')).toContain(message);
    expect(report.diagnostics.length).toBeGreaterThan(0);
  });
});

test('rejects assignments to a checked arrow', async () => {
  const report = await check(good + 'export function change() { abs = next; }');
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]!.message).toContain('TS2588');
});

test('an isolated arrow can have a range', async () => {
  const range = await check(
    '/** @param {number} n\n * @returns {number}\n * @requires uintRange(n, 5)\n * @ensures result >= n\n */\nexport const f = (n) => n;',
    { isolated: true },
  );
  expect(range).toEqual({ verified: ['f'], diagnostics: [] });
});

test('TypeScript arrows accept JSDoc clauses and concise record results', async () => {
  const source = `
/**
 * @requires a <= b
 * @ensures result.low === a && result.high >= result.low
 */
export const range = (a: bigint, b: bigint): { readonly low: bigint; readonly high: bigint } => ({ low: a, high: b });
/** @ensures result.low === b */
export const swapped = (a: bigint, b: bigint): { readonly low: bigint; readonly high: bigint } => ({ low: a, high: b });
`;
  const report = await check(source, {}, 'ts');
  expect(report.verified).toEqual(['range']);
  expect(report.diagnostics.map((d) => [d.message, at(source, d)])).toEqual([
    ['Postcondition failed', 'result.low === b */'],
  ]);
});
