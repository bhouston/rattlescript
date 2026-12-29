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
