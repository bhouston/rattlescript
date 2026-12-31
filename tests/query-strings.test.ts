import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-query-strings-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
function check(source: string, isolated = false) {
  const file = join(dir, 'query' + ++id + '.js');
  writeFileSync(file, source);
  return verify([file], isolated ? { isolated, numericMode: 'safe-integer' } : {});
}

test('trimming the end of the first field preserves a prefix, even with leading spaces or an empty field', async () => {
  const source = `/**
 * @param {string} val
 * @returns {string}
 * @requires val.indexOf(',') >= 0
 * @ensures val.startsWith(result)
 */
function forwardedHost(val) {
  return val.substring(0, val.indexOf(',')).trimEnd()
}`;
  expect(await check(source, true)).toMatchObject({ verified: ['forwardedHost'], diagnostics: [] });
  expect(
    await check(source.replace("val.indexOf(',') >= 0", "val === ' host,proxy'").replace('trimEnd', 'trimStart'), true),
  ).toMatchObject({ verified: [], diagnostics: [{ message: 'Postcondition failed' }] });
});

test('a later replacement may put a removed code unit back', async () => {
  const source = String.raw`/**
 * @param {string} key
 * @returns {string}
 * @ensures noOpen: !result.includes('[')
 * @ensures noClose: !result.includes(']')
 */
export function hide(key) {
  return key.replace(/\[/g, '(').replace(/\]/g, ')');
}`;
  expect(await check(source)).toMatchObject({ verified: ['hide'], diagnostics: [] });
  expect(
    await check(source.replace("')'", "'['").replace('@returns', "@requires key === ']'\n * @returns")),
  ).toMatchObject({ verified: [], diagnostics: [{ message: 'Postcondition failed' }] });
});

test('decodeURIComponent copies text without escapes and a catch path can run', async () => {
  const source = `/**
 * @param {string} text
 * @returns {string}
 * @ensures implies(!text.includes('%'), result === text)
 */
export function decode(text) {
  try { return decodeURIComponent(text); } catch (e) { return text; }
}`;
  expect(await check(source)).toMatchObject({ verified: ['decode'], diagnostics: [] });
  expect(await check(source.replace('try { ', '').replace(' } catch (e) { return text; }', ''))).toMatchObject({
    verified: ['decode'],
    mayThrow: ['decode'],
  });
  expect(
    await check(
      source
        .replace("implies(!text.includes('%'), result === text)", 'result.length <= text.length')
        .replace('return text;', "return text + '!';"),
    ),
  ).toMatchObject({ verified: [], diagnostics: [{ message: 'Postcondition failed' }] });
});

test('fromCharCode returns one code unit, wrapping modulo 65536', async () => {
  const source = `/**
 * @param {uint8} c
 * @returns {string}
 * @ensures result.length === 1
 * @ensures result.charCodeAt(0) === c
 */
export function letter(c) { return String.fromCharCode(c); }`;
  expect(await check(source)).toMatchObject({ verified: ['letter'], diagnostics: [] });
  expect(await check(source.replace('uint8', 'int'))).toMatchObject({
    verified: [],
    diagnostics: [{ message: 'Postcondition failed' }],
  });
  expect(
    await check(
      source
        .replace('uint8', 'int')
        .replace('@returns', '@requires c === -1\n * @returns')
        .replace('=== c', '=== 65535'),
    ),
  ).toMatchObject({ verified: ['letter'], diagnostics: [] });
  const two = source.replace('Code(c)', 'Code(c,c)');
  expect((await check(two)).diagnostics[0]?.message).toBe('Postcondition failed');
  expect((await check(two.replace('=== 1', '=== 2'))).verified).toEqual(['letter']);
  expect((await check(source.replace('Code(c)', 'Code()'))).diagnostics[0]?.message).toContain('one or more numbers');
});

test('String of a parsed number cannot be empty', async () => {
  expect(
    await check(`/**
 * @param {string} key
 * @returns {boolean}
 * @ensures implies(result, key !== '')
 */
export function isIndexKey(key) {
  const n = parseInt(key, 10);
  return String(n) === key && n >= 0;
}`),
  ).toMatchObject({ verified: ['isIndexKey'], diagnostics: [] });
});

test('parseInt with radix ten is exact for known decimal digits', async () => {
  const source = `/**
 * @param {string} s
 * @returns {number}
 * @ensures implies(s === '0', result === 0)
 * @ensures implies(s === '0042', result === 42)
 */
export function contentLength(s) { return Number.parseInt(s, 10); }`;
  expect(await check(source)).toMatchObject({ verified: ['contentLength'], diagnostics: [] });
  for (const wrong of [
    source.replace('result === 0', 'result === 1'),
    source.replace('10)', '16)'),
    source.replace("'0'", "'-2'"),
    source.replace("'0'", "'x'"),
    source.replace("'0'", "'9007199254740993'"),
  ])
    expect((await check(wrong)).verified).toEqual([]);
});

test('the high digit of a hexadecimal byte needs padding', async () => {
  const source = `/**
 * @param {int} i
 * @requires 0 <= i && i < 256
 * @returns {string}
 * @ensures result.length === 3
 */
export function hexByte(i) {
  return '%' + ((i < 16 ? '0' : '') + i.toString(16)).toUpperCase();
}`;
  expect(await check(source)).toMatchObject({ verified: ['hexByte'], diagnostics: [] });
  expect(await check(source.replace("(i < 16 ? '0' : '') + ", ''))).toMatchObject({
    verified: [],
    diagnostics: [{ message: 'Postcondition failed' }],
  });
});

test('digits and signs agree with Node for integers in each supported radix', async () => {
  const source = [2, 3, 7, 10, 16, 35, 36]
    .flatMap((radix) =>
      [0, -31, 255, Number.MAX_SAFE_INTEGER].map(
        (n, i) => `/**
 * @param {int} x
 * @requires x === ${n}
 * @returns {string}
 * @ensures result === '${n.toString(radix)}'
 */
export function print${radix}_${i}(x) {return x.toString(${radix});}`,
      ),
    )
    .join('\n');
  expect((await check(source)).diagnostics).toEqual([]);
});

test('the text in a radix is not empty, and different integers have different texts', async () => {
  const source = `/**
 * @param {int} n
 * @returns {string}
 * @requires 0 <= n && n <= 1000
 * @ensures result.length > 0
 */
export function id(n) { return n.toString(36); }
/**
 * @param {int} a
 * @param {int} b
 * @returns {boolean}
 * @ensures result === (a === b)
 */
export function same(a, b) { return a.toString(36) === b.toString(36); }
/**
 * @param {number} n
 * @returns {string}
 * @requires Number.isSafeInteger(n) && 0 <= n && n < 1296
 * @ensures result.length <= 2
 */
export function short(n) { return n.toString(36); }`;
  expect(await check(source)).toMatchObject({ verified: ['id', 'same', 'short'], diagnostics: [] });
  const wrong = await check(
    source
      .replace('length > 0', 'length > 1')
      .replace('result === (a === b)', 'result === Object.is(a, b)')
      .replace('n < 1296', 'n <= 1296'),
  );
  expect(wrong.verified).toEqual([]);
  expect(wrong.diagnostics.map((d) => d.message)).toEqual(Array(3).fill('Postcondition failed'));
  // Two radixes can give one text for different integers.
  const mixed = `/**
 * @param {int} a
 * @param {int} b
 * @returns {boolean}
 * @requires a === 36 && b === 35
 * @ensures !result
 */
export function mixed(a, b) { return a.toString(36) === b.toString(35); }`;
  expect((await check(mixed)).diagnostics.map((d) => d.message)).toEqual(['Postcondition failed']);
});

test.each(['1', '37', '0', '2.5', '-2', 'n'])('rejects toString with the radix %s', async (radix) => {
  const report = await check(
    `/** @param {int} n\n * @returns {string} */\nexport function f(n) { return n.toString(${radix}); }`,
  );
  expect(report.diagnostics.map((d) => d.message)).toEqual([
    'Expected a number or bigint and a literal radix from 2 to 36 for toString',
  ]);
});

test('a global callback surrounds a single captured run, never the full match', async () => {
  const source = String.raw`/**
 * @param {string} text
 * @returns {string}
 * @ensures implies(!text.includes('&'), result === text)
 * @ensures implies(text === '&123;', result === '<123>')
 */
export function entities(text) {
  return text.replace(/&(\d+);/g, (match, digits) => '<' + digits + '>');
}`;
  expect(await check(source)).toMatchObject({ verified: ['entities'], diagnostics: [] });
  expect(await check(source.replace("'<123>'", "'<&123;>'"))).toMatchObject({
    verified: [],
    diagnostics: [{ message: 'Postcondition failed' }],
  });
  expect((await check(source.replace('(\\d+)', '(?:\\d+)'))).diagnostics[0]?.message).toContain(
    'only the match and the groups',
  );
});

test('hexadecimal integer literals use the supplied radix', async () => {
  const source = `/**
 * @param {string} hex
 * @returns {number}
 * @requires hex === 'ff'
 * @ensures result === 255
 */
export function fromHex(hex) { return parseInt(hex, 16); }`;
  expect(await check(source)).toMatchObject({ verified: ['fromHex'], diagnostics: [] });
  expect(await check(source.replace('ff', '0F').replace('255', '15'))).toMatchObject({ verified: ['fromHex'] });
  for (const wrong of [source.replace('16)', '10)'), source.replace('255', '254'), source.replace('ff', 'fg')])
    expect((await check(wrong)).verified).toEqual([]);
});

test('the final decimal digit comes from the magnitude', async () => {
  const source = `/**
 * @param {int} value
 * @returns {boolean}
 * @requires 0 <= value && value <= 999
 * @ensures digit: result === (value % 10 === 7)
 */
export function endsWithSeven(value) { return String(value).endsWith('7'); }`;
  expect(await check(source)).toMatchObject({ verified: ['endsWithSeven'], diagnostics: [] });
  expect((await check(source.replace('0 <=', '-999 <='))).verified).toEqual([]);
  expect((await check(source.replace("'7'", "'7', 1"))).verified).toEqual([]);
});
