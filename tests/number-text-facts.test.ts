import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
import { expectProofPair } from './proof-pair.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-number-facts-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
async function check(source: string) {
  const file = join(dir, 'subject.ts');
  writeFileSync(file, source);
  const { verified, diagnostics } = await verify([file]);
  return { verified, messages: diagnostics.map((d) => d.message) };
}
/** Whether `subject` verifies. A false claim may be inconclusive too. */
const holds = async (source: string) => (await check(source)).verified.includes('subject');

test.each(['`${x}`', "'' + x", "x + ''", 'x.toString()'])('%s is String(x) for every number', async (text) => {
  const subject = (claim: string) => `/** @ensures ${claim} */
export function subject(x: number): string { return ${text}; }`;
  expect(await check(subject('result === String(x)'))).toEqual({ verified: ['subject'], messages: [] });
  expect(await holds(subject("result !== 'NaN'"))).toBe(false);
});

test('the text of a number is exact for known numbers, and not empty for others', async () => {
  const subject = (claim: string) => `/** @ensures ${claim} */
export function subject(x: number): string { return \`\${x}\`; }`;
  for (const claim of [
    'result.length > 0 && result.length <= 25',
    "implies(Number.isNaN(x), result === 'NaN')",
    "implies(x === Infinity, result === 'Infinity') && implies(x === -Infinity, result === '-Infinity')",
    "implies(x === 0, result === '0')",
    "implies(x === -1.5, result === '-1.5') && implies(x === 1e21, result === '1e+21')",
  ])
    expect(await check(subject(claim)), claim).toEqual({ verified: ['subject'], messages: [] });
  for (const claim of [
    'result.length < 3',
    "implies(Object.is(x, -0), result === '-0')",
    "implies(x === 1e21, result === '1000000000000000000000')",
    "!result.startsWith('-')",
    'implies(x > 0, !result.includes("e"))',
  ])
    expect(await holds(subject(claim)), claim).toBe(false);
});

test('the text of a fraction is that of Node in a counterexample', async () => {
  await expectProofPair({
    source: `/** @requires x === 0.5
 * @ensures target: result === 'n0.5' */
export function subject(x: number): string { return \`n\${x}\`; }`,
    property: "result === 'n0.5'",
    replacement: "result === 'n0'",
    witness: { x: '0.5', $result: '"n0.5"' },
  });
});

test('a value that can be missing has the text null or undefined', async () => {
  await expectProofPair({
    source: `/** @ensures target: index === undefined || result.endsWith(String(index)) */
export function subject(id: string, index: number | undefined): string { return id + '/' + String(index); }`,
    property: 'index === undefined || result.endsWith(String(index))',
    replacement: "index !== undefined || result.endsWith('null')",
    witness: expect.objectContaining({ index: 'undefined' }) as never,
  });
  for (const [type, claim, wrong] of [
    ['number | null', "implies(x === null, result === '<null>')", "implies(x === null, result === '<0>')"],
    ['string | undefined', "implies(x === undefined, result === '<undefined>')", "result !== '<undefined>'"],
    ['bigint | null | undefined', "implies(x === 7n, result === '<7>')", "implies(x === 7n, result === '<7n>')"],
    ['boolean | undefined', "result === '<true>' || result === '<false>' || x === undefined", "result === '<true>'"],
  ]) {
    const subject = (ensures: string) => `/** @ensures ${ensures} */
export function subject(x: ${type}): string { return \`<\${x}>\`; }`;
    expect(await check(subject(claim!)), type).toEqual({ verified: ['subject'], messages: [] });
    expect(await holds(subject(wrong!)), type).toBe(false);
  }
});

// The method throws, unlike the conversion.
test.each(['number | undefined', 'string | null', 'string | number | null'])('toString() of %s', async (type) => {
  const { verified, messages } = await check(`export function subject(x: ${type}): string { return x!.toString(); }`);
  expect(verified).toEqual([]);
  expect(messages).toHaveLength(1);
});

test('the length of a padded number follows from its size', async () => {
  const day = (length: number) => `/**
 * @requires Number.isInteger(day) && 1 <= day && day <= 31
 * @ensures target: result.length === ${length}
 */
export function subject(day: number): string { return String(day).padStart(2, '0'); }`;
  await expectProofPair({
    source: day(2),
    property: 'result.length === 2',
    replacement: "result.length === 2 && result !== '07'",
    witness: { day: '7', $result: '"07"' },
  });
  // One more digit, or a minus sign, makes the text longer.
  expect(await holds(day(2).replace('31', '100'))).toBe(false);
  expect(await holds(day(2).replace('1 <= day', '-10 <= day'))).toBe(false);
});

test('the length of a padded day of a date', async () => {
  const date = (length: number) => `/**
 * @requires !Number.isNaN(date.getTime())
 * @ensures result.length === ${length}
 */
export function subject(date: Date): string { return String(date.getDate()).padStart(2, '0'); }`;
  expect(await holds(date(2))).toBe(true);
  expect(await holds(date(1))).toBe(false);
  // An invalid date gives NaN.
  expect(await holds(date(2).replace(/ \* @requires.*\n/, ''))).toBe(false);
});

test('the text of a number gives that number again', async () => {
  const round = (claim: string) => `/** @ensures ${claim} */
export function subject(x: number): number { return Number(String(x)); }`;
  expect(await holds(round('result === x || Number.isNaN(x)'))).toBe(true);
  expect(await holds(round('Number.isNaN(result) === Number.isNaN(x)'))).toBe(true);
  expect(await holds(round('Object.is(result, x)'))).toBe(false);
});

test('the first part of a number text is a number with its sign', async () => {
  const whole = (requires: string, part: string, claim: string) => `/** @requires ${requires}
 * @ensures ${claim} */
export const subject = (x: number) => Number(String(x).split('.')${part});`;
  expect(await holds(whole('0 <= x && x <= 1000', '[0]', 'result >= 0'))).toBe(true);
  expect(await holds(whole('-1000 <= x && x <= 1000', '[0]', 'result >= 0'))).toBe(false);
  expect(await holds(whole('x >= 0 && x < Infinity', '[0]', 'result >= 0'))).toBe(true);
  expect(await holds(whole('!(x < 0)', '[0]', 'result >= 0'))).toBe(false);
  // The last part is the first one of a number without a fraction, so it can have a sign.
  expect(await holds(whole('x < 1000', '.at(-1)', 'result >= 0'))).toBe(false);
});

test('the text of a bigint has no zeros in front', async () => {
  const digits = (pattern: string, claim: string) => `/** @requires ${pattern}.test(text)
 * @ensures ${claim} */
export const subject = (text: string) => BigInt(text).toString();`;
  expect(await holds(digits('/^[0-9]+$/', 'result.length <= text.length'))).toBe(true);
  expect(await holds(digits('/^[0-9]+$/', 'result === text'))).toBe(false);
  expect(await holds(digits('/^[0-9]+$/', 'result.length < text.length'))).toBe(false);
});

test('equal texts give equal numbers', async () => {
  const compare = (claim: string) => `/** @ensures ${claim} */
export const subject = (left: string, right: string) => Number(left) - Number(right);`;
  expect(await holds(compare('left !== right || result === 0 || Number.isNaN(result)'))).toBe(true);
  expect(await holds(compare('left !== right || result === 0'))).toBe(false);
  expect(await holds(compare('left === right || result !== 0'))).toBe(false);
});

test('toExponential of a finite number has one e with a sign after it', async () => {
  const exponent = (requires: string, claim: string) => `/** @requires ${requires}
 * @ensures ${claim} */
export const subject = (value: number) => {
  const [mantissa, exponent] = value.toExponential().split('e');
  return \`\${mantissa}E\${exponent.replace('+', '')}\`;
};`;
  expect(await holds(exponent('Number.isFinite(value)', "result.includes('E')"))).toBe(true);
  expect((await check(exponent('true', 'true'))).messages).toEqual(['exponent can be undefined']);
  const text = (claim: string) => `/** @requires Number.isFinite(value)
 * @ensures ${claim} */
export const subject = (value: number) => value.toExponential(2);`;
  expect(await holds(text("result.startsWith('-') === (value < 0)"))).toBe(true);
  expect(await holds(text("result.includes('e+')"))).toBe(false);
});

// The checker assumes these for every number.
test('the facts about the text of a number hold in Node', () => {
  const whole = String.raw`(?:0|[1-9]\d*)`;
  const power = String.raw`(?:e[+-]\d+)?`;
  const view = new DataView(new ArrayBuffer(8));
  let state = 7;
  const word = () => (state = (Math.imul(state, 1103515245) + 12345) >>> 0);
  const samples = [5e-324, 1e-7, 1e-6, 0.1 + 0.2, 1e21, 123456789012345680000, 2 ** 53, Number.MAX_VALUE];
  samples.push(-0.0000012345678901234567, 1.5e-7, 1.234567890123456e-300);
  for (let i = 0; i < 20_000; i++) {
    view.setUint32(0, word());
    view.setUint32(4, word());
    samples.push(view.getFloat64(0), (word() / 2 ** 32) * 10 ** ((word() % 40) - 15));
  }
  for (const x of samples.filter((value) => Number.isFinite(value) && value !== 0)) {
    const sign = x < 0 ? '-' : '';
    const text = String(x);
    expect(text).toMatch(new RegExp(String.raw`^${sign}${whole}(?:\.\d+)?${power}$`));
    expect(text.length).toBeLessThanOrEqual(25);
    expect(Number(text)).toBe(x);
    const [first, second = '0'] = text.split('.');
    expect(first).toMatch(new RegExp(`^${sign}${whole}${power}$`));
    expect(second).toMatch(new RegExp(String.raw`^\d+${power}$`));
    expect(x.toExponential()).toMatch(new RegExp(String.raw`^${sign}\d(?:\.\d+)?e[+-]\d+$`));
  }
});
