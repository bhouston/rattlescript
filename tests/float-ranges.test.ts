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

const area = `type Shape = { kind: 'rect'; w: number; h: number } | { kind: 'square'; side: number };
/**
 * @requires s.kind === 'rect' ? (0 <= s.w && s.w <= 100 && 0 <= s.h && s.h <= 100) : (0 <= s.side && s.side <= 100)
 * @ensures result >= 0
 */
export function area(s: Shape): number {
  if (s.kind === 'rect') return s.w * s.h;
  return s.side * s.side;
}`;
const percent = `/**
 * @requires 0 <= part && part <= whole && 1 <= whole && whole <= 10000
 * @ensures 0 <= result && result <= 100
 */
export function percent(part: number, whole: number): number {
  return (part / whole) * 100;
}`;
const lerp = `/**
 * @requires 0 <= a && a <= b && b <= 100 && 0 <= t && t <= 1
 * @ensures 0 <= result && result <= 101
 */
export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}`;

test('nonnegative finite rectangle and square factors', async () => {
  expect(await check(area)).toEqual([]);
  expect((await check(area.replace('s.w * s.h', '-s.w * s.h')))[0]?.counterexample).toBeDefined();
});
test('scaled ratio needs a finite denominator and a sufficient upper bound', async () => {
  expect(await check(percent)).toEqual([]);
  expect(
    (await check(percent.replace('* 100', '* 101').replace('0 <= part', 'part === 1 && whole === 1 && 0 <= part')))[0]
      ?.counterexample,
  ).toBeDefined();
});
test('rounded interpolation needs slack at the upper endpoint', async () => {
  expect(await check(lerp)).toEqual([]);
  expect(
    (await check(lerp.replace('0 <= a', 'a === 0 && b === 100 && t === 1 && 0 <= a').replace('101', '99')))[0]
      ?.counterexample,
  ).toBeDefined();
});

test('the size of an integer stays an integer in a call', async () => {
  const source = `import type { int } from '@verifyscript/core';
/** @requires Number.isFinite(x)
 * @ensures result === (x < 0 ? -x : x) */
const absolute = (x: number): number => Math.abs(x);
/** @ensures result.length > 2 */
export function size(n: int): string { return \`\${absolute(n)}px\`; }
/** @ensures Object.is(result, n) */
export function same(n: int): number { return absolute(n); }`;
  const file = join(directory, 'size.ts');
  writeFileSync(file, source);
  let steps = 0;
  const { verified, diagnostics } = await verify([file], {
    onQuery: ({ functionName, resources }) => (steps += functionName === 'size' ? resources : 0),
  });
  expect(verified).toEqual(['absolute', 'size']);
  // A text needs a safe integer, which took millions of steps through the bits of the result.
  expect(steps).toBeLessThan(100_000);
  expect(diagnostics).toMatchObject([{ message: 'Postcondition failed' }]);
  const n = Number(diagnostics[0]!.counterexample!.n);
  expect(Object.is(Math.abs(n), n)).toBe(false);
});

test('a call whose result is linear in small integers gives an integer', async () => {
  const source = `import type { uint8 } from '@verifyscript/core';
/** @ensures result === a * 256 + b */
export function pair(a: uint8, b: uint8): number { return a * 256 + b; }
/**
 * @requires v.length >= 4
 * @ensures 0 <= result && result <= 131070
 */
export function list(v: readonly uint8[]): number { return pair(v[0]!, v[1]!) + pair(v[2]!, v[3]!); }
/** @ensures result <= 131069 */
export function top(a: uint8, b: uint8, c: uint8, d: uint8): number { return pair(a, b) + pair(c, d); }
/** @ensures result === a * -1 */
export function negated(a: uint8): number { return a * -1; }
/** @ensures !Object.is(result, -0) */
export function zero(a: uint8): number { return negated(a); }
/**
 * @requires Number.isInteger(a) && 0 <= a && a <= 4294967295
 * @ensures result === a * 4194304
 */
export function large(a: number): number { return a * 4194304; }
/**
 * @requires Number.isInteger(a) && 0 <= a && a <= 4294967295
 * @ensures Number.isSafeInteger(result)
 */
export function unsafe(a: number): number { return large(a); }`;
  const file = join(directory, 'linear.ts');
  writeFileSync(file, source);
  const { verified, diagnostics } = await verify([file]);
  expect(verified).toEqual(['pair', 'list', 'negated', 'large']);
  expect(diagnostics.map(({ message, counterexample }) => [message, counterexample?.$result])).toEqual([
    ['Postcondition failed', '131070'],
    ['Postcondition failed', '-0'],
    ['Postcondition failed', expect.any(String)],
  ]);
});
