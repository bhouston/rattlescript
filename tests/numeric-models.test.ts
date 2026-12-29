import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const directory = mkdtempSync(join(tmpdir(), 'verifyscript-models-'));
afterAll(() => rmSync(directory, { force: true, recursive: true }));
let id = 0;
function check(source: string, numericMode: 'mixed' | 'safe-integer' = 'mixed') {
  const file = join(directory, 'case' + ++id + '.ts');
  writeFileSync(file, source);
  return verify([file], { numericMode });
}

test('parity implies exact division in both arms', async () => {
  const result = await check(
    `/**
 * @requires u >= 0 && u <= 4294967295
 * @ensures result >= -2147483648 && result <= 2147483647
 */
export function unpack(u: number): number { return u % 2 === 0 ? u / 2 : -(u + 1) / 2; }`,
    'safe-integer',
  );
  expect(result.diagnostics).toEqual([]);
  expect(result.verified).toEqual(['unpack']);
});
test('or preserves a signed mask', async () => {
  const result = await check(
    `/**
 * @requires usage >= 0 && usage <= 2147483647
 * @ensures (result & usage) === usage
 */
export function canvasUsage(usage: number): number { return usage | 0x10 | 0x01; }`,
    'safe-integer',
  );
  expect(result.diagnostics).toEqual([]);
});
test('floating conversion under a branch guard', async () => {
  const result = await check(`/**
 * @requires Number.isFinite(meters)
 * @ensures units !== 'imperial' || result === meters / 0.3048
 */
export const lengthInUnits = (meters: number, units: 'metric' | 'imperial') =>
  units === 'imperial' ? meters / 0.3048 : meters;`);
  expect(result.diagnostics).toEqual([]);
});
test('duration formatting', { timeout: 120_000 }, async () => {
  const result = await check(`/**
 * @requires Number.isFinite(seconds) && seconds >= 0
 * @ensures result.length > 0
 */
export function formatDuration(seconds: number): string {
  if (seconds < 1) return \`\${Math.round(seconds * 1000)}ms\`;
  return \`\${seconds.toFixed(seconds < 10 ? 1 : 0)}s\`;
}`);
  expect(result.diagnostics).toEqual([]);
});

test('safe division checks divisibility for other constants, zero and negative dividends', async () => {
  const result = await check(
    `/**
 * @requires n % 3 === 0
 * @ensures result * 3 === n
 */
export function third(n: number): number { return n / 3; }
/** @ensures result === 0 */
export function zero(): number { return -0 / 3; }
export function inexact(): number { return -5 / 3; }`,
    'safe-integer',
  );
  expect(result.verified).toEqual(['third', 'zero']);
  expect(result.diagnostics.map((x) => x.message)).toEqual([
    'Unsupported division: the quotient may not be an integer',
  ]);
});

test('the sign bit and high bits still affect mask equality', async () => {
  const result = await check(
    `/**
 * @requires usage === 2147483648
 * @ensures (result & usage) === usage
 */
export function sign(usage: number): number { return usage | 1; }
/**
 * @requires usage === 4294967297
 * @ensures usage === (result >>> 0)
 */
export function high(usage: number): number { return usage | 1; }`,
    'safe-integer',
  );
  expect(result.verified).toEqual([]);
  expect(result.diagnostics.map((x) => x.message)).toEqual(['Postcondition failed', 'Postcondition failed']);
});

test('strict equality on the repeated quotient still rejects NaN', async () => {
  const result = await check(`/**
 * @requires Number.isNaN(x)
 * @ensures flag || result === x / 0.3048
 */
export function nan(x:number,flag:boolean) { return flag ? x : x / 0.3048; }`);
  expect(result.diagnostics.map((x) => x.message)).toEqual(['Postcondition failed']);
});

test('toFixed checks the truncated precision and leaves text unspecified', async () => {
  const result = await check(`/** @ensures result.length > 0 */
export function plain(x:number){return x.toFixed();}
/** @ensures result.length > 0 */
export function large(x:number){return x.toFixed(100.9);}
/** @ensures result.length > 0 */
export function small(x:number){return x.toFixed(-0.9);}
export function high(x:number){return x.toFixed(101);}
export function low(x:number){return x.toFixed(-1);}
/** @ensures result === "0" */
export function arbitrary(x:number){return x.toFixed(2);}`);
  expect(result.verified).toEqual(['plain', 'large', 'small']);
  expect(result.diagnostics.map((x) => x.message)).toEqual([
    'toFixed precision out of range',
    'toFixed precision out of range',
    'Postcondition failed',
  ]);
});
