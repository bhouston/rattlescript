import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, test, expect } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'product-'));
afterAll(() => rmSync(dir, { force: true, recursive: true }));
const check = async (source: string) => {
  const file = join(dir, 'period.ts');
  writeFileSync(file, source);
  return verify([file]);
};
const period = `/**
 * @numeric int
 * @requires Math.abs(origin) <= 253_402_300_799_999 && Math.abs(value) <= 253_402_300_799_999
 * @requires 1 <= step && step <= 1_000_000_000_000
 * @ensures result <= value
 */
function floorStep(origin: number, value: number, step: number): number {
  return origin + Math.floor((value - origin) / step) * step;
}

interface Rule {
  readonly start: number;
  readonly interval: number;
  readonly unit: 'minute' | 'hour';
}

/**
 * @requires Number.isInteger(rule.start) && Math.abs(rule.start) <= 200_000_000_000_000
 * @requires Number.isInteger(wall) && Math.abs(wall) <= 200_000_000_000_000
 * @requires Number.isInteger(rule.interval) && 1 <= rule.interval && rule.interval <= 1000
 * @ensures result <= wall
 */
export function periodStart(rule: Rule, wall: number): number {
  switch (rule.unit) {
    case 'minute':
      return floorStep(rule.start, wall, rule.interval * 60_000);
    case 'hour':
      return floorStep(rule.start, wall, rule.interval * 3_600_000);
  }
}
`;
test('a bounded interval times a unit satisfies the helper precondition', async () => {
  const report = await check(period);
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toEqual(['floorStep', 'periodStart']);
  const wrong = await check(period.replace('1_000_000_000_000', '3_599_999_999'));
  expect(wrong.diagnostics).toMatchObject([
    { line: 28, message: 'Precondition failed calling floorStep', counterexample: { 'rule.interval': '1000' } },
  ]);
});

test('a product still has to fit the integer parameter', async () => {
  const source = `/** @numeric int */
function accept(x: number): number { return x; }
/** @requires Number.isInteger(x) && x === 4503599627370496
 * @ensures true */
export function twice(x: number): number { return accept(x * 2); }`;
  const report = await check(source);
  expect(report.diagnostics).toMatchObject([
    { message: 'Conversion to int requires a safe integer', counterexample: { x: '4503599627370496' } },
  ]);
});
