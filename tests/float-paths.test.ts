import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const directory = mkdtempSync(join(tmpdir(), 'verifyscript-float-paths-'));
afterAll(() => rmSync(directory, { force: true, recursive: true }));
let id = 0;
async function check(source: string, isolated: boolean) {
  const file = join(directory, 'case' + ++id + '.js');
  writeFileSync(file, source);
  return verify([file], { isolated });
}

test('floor cannot exceed its operand on the selected switch path', async () => {
  const source = `
/**
 * @param {number} n
 * @returns {number}
 * @ensures !(result > n)
 */
export function down(n) {
  return Math.floor(n);
}

/**
 * @param {number} n
 * @param {string} mode
 * @returns {number}
 * @ensures implies(mode === "floor", !(result > n))
 */
export function round(n, mode) {
  switch (mode) {
    case "floor":
      return Math.floor(n);
    case "ceil":
      return Math.ceil(n);
    default:
      throw new RangeError("unknown mode");
  }
}
`;
  for (const isolated of [true, false]) expect((await check(source, isolated)).diagnostics).toEqual([]);
  const wrong = await check(
    source
      .replace('return Math.floor(n);\n    case', 'return Math.ceil(n);\n    case')
      .replace('@ensures implies(mode', '@requires n === 0.5\n * @ensures implies(mode'),
    false,
  );
  expect(wrong.verified).not.toContain('round');
});

test('zero endpoint in the precondition specializes a floating polynomial', async () => {
  const source = `
/**
 * @param {number} t
 * @param {number} p0
 * @param {number} p1
 * @param {number} p2
 * @returns {number}
 * @requires t === 0 && Math.abs(p0) <= 1000 && Math.abs(p1) <= 1000 && Math.abs(p2) <= 1000
 * @ensures result === p0
 */
export function quadratic(t, p0, p1, p2) {
    return (1 - t) * (1 - t) * p0 + 2 * (1 - t) * t * p1 + t * t * p2;
}
`;
  for (const isolated of [true, false]) expect((await check(source, isolated)).diagnostics).toEqual([]);
  const wrong = await check(source.replace('result === p0', 'result === p1'), false);
  expect(wrong.verified).not.toContain('quadratic');
});

test('the floor of a bounded position is a valid index', async () => {
  const source = `
/**
 * @param {readonly number[]} values
 * @param {number} p
 * @returns {number}
 * @requires 0 <= p && p <= values.length - 1 && values.length <= 1000
 * @ensures implies(p === 0, Object.is(result, values[0]))
 */
export function valueAt(values, p) {
    return values[Math.floor(p)];
}
`;
  for (const isolated of [true, false]) expect((await check(source, isolated)).diagnostics).toEqual([]);
  const wrong = await check(source.replace('values.length - 1', 'values.length'), false);
  expect(wrong.verified).not.toContain('valueAt');
});

test('a cosine of a finite calculated angle retains its range', async () => {
  const source = `
/**
 * @param {number} h
 * @returns {number}
 * @requires 0 <= h && h <= 1
 * @ensures result <= 1
 */
export function cosine(h) {
    return Math.cos(Math.PI / 3 - Math.PI * 2 * h);
}
`;
  for (const isolated of [true, false]) expect((await check(source, isolated)).diagnostics).toEqual([]);
  const wrong = await check(source.replace('result <= 1', 'result < 0').replace('h <= 1', 'h === 0'), false);
  expect(wrong.verified).not.toContain('cosine');
});

test('normalization preserves both bounds of a byte', async () => {
  const source = `
/**
 * @param {number} byte
 * @returns {number}
 * @requires 0 <= byte && byte <= 255
 * @ensures 0 <= result && result <= 1
 */
export function toUnit(byte) {
    return byte / 255;
}
`;
  for (const isolated of [true, false]) expect((await check(source, isolated)).diagnostics).toEqual([]);
  const wrong = await check(source.replace('byte <= 255', 'byte === 256'), false);
  expect(wrong.verified).not.toContain('toUnit');
});

test('a known factor fixes the floor of a normalized product', async () => {
  const source = `
/**
 * @param {number} u
 * @returns {int}
 * @requires 0 <= u && u < 1
 * @ensures implies(u === 0.5, result === 8)
 */
export function digit(u) {
    return Math.floor(u * 16);
}
`;
  for (const isolated of [true, false]) expect((await check(source, isolated)).diagnostics).toEqual([]);
  const wrong = await check(source.replace('result === 8', 'result === 7'), false);
  expect(wrong.verified).not.toContain('digit');
});

test('specializing a zero factor preserves signed zero and nonfinite products', async () => {
  const source = `/**
 * @param {number} t
 * @param {number} x
 * @returns {number}
 * @requires t === 0
 * @ensures implies(x === Infinity, Number.isNaN(result))
 * @ensures implies(x === 2, Object.is(result, t))
 */
export function scaled(t,x) {
    return -0 + 2 * t * x;
}`;
  expect((await check(source, false)).diagnostics).toEqual([]);
  expect((await check(source.replace('Object.is(result, t)', 'Object.is(result, 0)'), false)).verified).toEqual([]);
});

test('a zero remainder preserves the integer part of a duration', async () => {
  const source = `/**
 * @param {string} unit
 * @param {int} days
 * @param {int} ms
 * @returns {number}
 * @requires Math.abs(days) <= 100000 && Math.abs(ms) <= 1000000000
 * @ensures implies(unit === 'day' && ms === 0, days === result)
 * @ensures implies(unit === 'second' && ms === 0, result === 86400 * days)
 */
export function duration(unit, days, ms) {
  switch (unit) {
    case 'day': return ms / 864e5 + days;
    case 'second': return days * 86400 + ms / 1000;
    default: return 0;
  }
}`;
  const file = join(directory, 'duration.js');
  writeFileSync(file, source);
  expect(await verify([file], { isolated: true, queryResourceLimit: 100000 })).toMatchObject({
    verified: ['duration'],
    diagnostics: [],
  });
});

test('a nonzero fraction, zero divisor or change of zero sign can invalidate the equality', async () => {
  const source = `/**
 * @param {int} days
 * @param {int} ms
 * @returns {number}
 * @requires Object.is(days, -0) && Object.is(ms, 0)
 * @ensures result === days
 */
export function seconds(days, ms) { return days + ms / 1000; }`;
  for (const wrong of [
    source.replace('ms, 0', 'ms, 1'),
    source.replace('/ 1000', '/ 0'),
    source.replace('result === days', 'Object.is(result, days)'),
  ])
    expect((await check(wrong, true)).diagnostics[0]?.message).toContain('Postcondition failed');
});
