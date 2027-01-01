import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
import { expectProofPair } from './proof-pair.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-code-units-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
async function check(source: string) {
  const file = join(dir, 'subject.ts');
  writeFileSync(file, source);
  const { verified, diagnostics } = await verify([file]);
  return { verified, messages: diagnostics.map((d) => d.message) };
}
const verified = { verified: ['subject'], messages: [] };

/** The header and the body of `subject`, claims that hold, and claims that some input breaks. */
type Row = [name: string, code: string, holds: string[], wrong: string[]];
const clause = (claim: string, code: string) => `/** @ensures ${claim} */\n${code}`;
async function rows([, code, holds, wrong]: Row) {
  for (const claim of holds) expect(await check(clause(claim, code)), claim).toEqual(verified);
  for (const claim of wrong) expect((await check(clause(claim, code))).verified, claim).toEqual([]);
}

test.each<Row>([
  [
    'charCodeAt at any number',
    'export function subject(text: string, index: number): number { return text.charCodeAt(index); }',
    [
      'result >= 0 || Number.isNaN(result)',
      'implies(index === 0.5 && text.length > 0, result === text.charCodeAt(0))',
      'implies(Number.isNaN(index) && text.length > 0, result === text.charCodeAt(0))',
      'implies(index <= -1 || index === Infinity, Number.isNaN(result))',
      'implies(index > -1 && index < 0 && text === "a", result === 97)',
    ],
    ['result >= 0', 'Number.isNaN(result)', 'implies(index < 0, Number.isNaN(result))', 'result !== 65535'],
  ],
  [
    'charAt at any number',
    'export function subject(text: string, index: number): string { return text.charAt(index); }',
    [
      'result.length <= 1',
      "implies(index === 1.9 && text === 'abc', result === 'b')",
      "implies(index < -1, result === '')",
    ],
    ['result.length === 1', "implies(index < 0, result === '')"],
  ],
  [
    'codePointAt at the start',
    `export function subject(text: string): boolean {
  const c = text.codePointAt(0);
  return c !== undefined && c > 0xffff;
}`,
    ["implies(text === '', !result)", 'implies(result, text.length >= 2)', "implies(text === '😀', result)"],
    ['!result', 'implies(text.length >= 2, result)'],
  ],
  [
    'codePointAt at any number',
    'export function subject(text: string, index: number): number | undefined { return text.codePointAt(index); }',
    [
      'result === undefined || (0 <= result && result <= 0x10ffff)',
      "implies(text === 'a😀' && index === 1.5, result === 0x1f600)",
      "implies(text === 'a😀' && index === 2, result === 0xde00)",
      'implies(index < -1, result === undefined)',
      "implies(text === '\\ud83d', index >= 1 || index <= -1 || result === 0xd83d)",
    ],
    ['result !== undefined', 'result === undefined || result <= 0xffff', 'result !== 0x10ffff'],
  ],
  [
    'fromCharCode of any numbers',
    'export function subject(a: number, b: number): string { return String.fromCharCode(a, b); }',
    [
      'result.length === 2',
      "implies(a === 65.9 && b === 65536 + 66, result === 'AB')",
      'implies(Number.isNaN(a), result.charCodeAt(0) === 0)',
      'implies(a === -1, result.charCodeAt(0) === 0xffff)',
      "implies(a === 0xd83d && b === 0xde00, result === '😀')",
    ],
    ['result.charCodeAt(0) === a', "result !== '😀'"],
  ],
])('%s', async (...row) => rows(row));

test('fromCodePoint gives one or two code units, and throws outside the code points', async () => {
  const range = '@requires Number.isInteger(code) && 0 <= code && code <= 0x10ffff';
  await expectProofPair({
    source: `/** ${range}
 * @ensures target: result.length === (code > 0xffff ? 2 : 1) */
export const subject = (code: number): string => String.fromCodePoint(code);`,
    property: 'result.length === (code > 0xffff ? 2 : 1)',
    replacement: 'result.length === 1',
    witness: expect.objectContaining({ $result: expect.any(String) }) as never,
  });
  expect(
    await check(`/** ${range}
 * @ensures result.codePointAt(0) === code */
export const subject = (code: number): string => String.fromCodePoint(code);`),
  ).toEqual(verified);
  const body = 'export const subject = (code: number): string => String.fromCodePoint(code, 65);';
  const required = (claim: string) => `/** ${range}\n * @ensures ${claim} */\n${body}`;
  for (const claim of ["result.endsWith('A')", "implies(code === 0x1f600, result === '😀A')"])
    expect(await check(required(claim)), claim).toEqual(verified);
  for (const requires of [
    'code >= 0 && code <= 0x10ffff',
    'Number.isInteger(code) && code >= 0',
    'Number.isInteger(code) && code < 9',
  ]) {
    const { verified: none, messages } = await check(`/** @requires ${requires} */\n${body}`);
    expect(none).toEqual([]);
    expect(messages[0]).toContain('String.fromCodePoint throws a RangeError');
  }
});

test('fromCharCode of an array gives one code unit for each number', async () => {
  const codes =
    '@requires codes.length <= 100 && codes.every((code) => Number.isInteger(code) && 0 <= code && code <= 65535)';
  await expectProofPair({
    source: `/** ${codes}
 * @ensures target: result.length === codes.length */
export const subject = (codes: readonly number[]): string => String.fromCharCode(...codes);`,
    property: 'result.length === codes.length',
    replacement: 'result.length > codes.length',
    witness: expect.objectContaining({ codes: expect.any(String) }) as never,
  });
  const any = (claim: string) => `/** @ensures ${claim} */
export const subject = (codes: readonly number[]): string => String.fromCharCode(...codes);`;
  expect((await check(any("result !== 'A'"))).verified).toEqual([]);
  const known = (claim: string) => `/** @ensures ${claim} */
export function subject(a: number): string { return String.fromCharCode(...[72, a]); }`;
  expect(await check(known("implies(a === 105, result === 'Hi')"))).toEqual(verified);
  expect((await check(known("result === 'Hi'"))).verified).toEqual([]);
});

test.each([
  ['String.fromCharCode()', 'with one or more numbers'],
  ['String.fromCodePoint(...codes)', 'Only String.fromCharCode(...codes) takes a spread array'],
  ['String.fromCharCode(65, ...codes)', 'Only String.fromCharCode(...codes) takes a spread array'],
])('refuses %s', async (call, message) => {
  const { verified: none, messages } = await check(
    `export function subject(codes: readonly number[]): string { return ${call}; }`,
  );
  expect(none).toEqual([]);
  expect(messages.join()).toContain(message);
});

// Give each solver query its own test budget on busy runners.
test.each<[string, boolean]>([
  ['result.length >= 1', true],
  ["result.startsWith('-') === (n < 0n)", true],
  ["implies(n === 255n, result === 'ff') && implies(n === -16n, result === '-10')", true],
  ['result.length <= 14', false],
  ["result !== '-1'", false],
  ['/^[0-9a-f]+$/.test(result)', false],
  ["!result.startsWith('f')", false],
])('toString of a bigint with a radix: %s', async (claim, holds) => {
  const report = await check(clause(claim, 'export const subject = (n: bigint): string => n.toString(16);'));
  if (holds) expect(report).toEqual(verified);
  else expect(report.verified).toEqual([]);
});

test('parseInt of digits in another radix is a whole number', async () => {
  const subject = (claim: string, size = 8) => `/** @requires /^[0-9a-z]{${size}}$/.test(key)
 * @ensures ${claim} */
export const subject = (key: string): number => Number.parseInt(key, 36) % 1000;`;
  expect(await check(subject('0 <= result && result < 1000'))).toEqual(verified);
  expect((await check(subject('result < 999'))).verified).toEqual([]);
  const hex = (claim: string) => `/** @requires /^[0-9A-Fa-f]{2}$/.test(key)
 * @ensures ${claim} */
export const subject = (key: string): number => parseInt(key, 16);`;
  expect(await check(hex('0 <= result && result <= 255'))).toEqual(verified);
  expect((await check(hex('result < 255'))).verified).toEqual([]);
});

test('padStart and padEnd take any filler', async () => {
  const pad = (
    claim: string,
    requires = 'true',
  ) => `/** @requires ${requires} && Number.isInteger(length) && 0 <= length && length <= 100
 * @ensures ${claim} */
export const subject = (text: string, length: number, pad: string): string => text.padStart(length, pad);`;
  for (const claim of [
    'result.length >= text.length && result.endsWith(text)',
    "implies(pad !== '', result.length === Math.max(length, text.length))",
    "implies(pad === '', result === text)",
    'implies(length === text.length + pad.length, result === pad + text)',
  ])
    expect(await check(pad(claim)), claim).toEqual(verified);
  for (const claim of [
    'result.length === Math.max(length, text.length)',
    'implies(length > text.length, result.startsWith(pad))',
    'result === text',
  ])
    expect((await check(pad(claim))).verified, claim).toEqual([]);
  expect((await check(pad('result.length > length', 'pad.length === 1'))).verified).toEqual([]);
});
