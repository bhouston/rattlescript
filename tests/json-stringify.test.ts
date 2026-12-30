import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-json-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
async function check(text: string) {
  const file = join(dir, `case${++id}.ts`);
  writeFileSync(file, text);
  const { verified, diagnostics } = await verify([file]);
  return { verified, messages: diagnostics.map(({ message }) => message) };
}
const text = (type: string, claim: string, args = 'x') =>
  check(`/** @ensures ${claim} */\nexport function f(x: ${type}): string { return JSON.stringify(${args}); }`);

test('JSON.stringify of a number field in a method is never empty', async () => {
  const names = (claim: string) =>
    check(`export class Names {
  count = 0;
  /** @ensures ${claim} */
  toJSON(): string { return JSON.stringify(this.count); }
}`);
  expect(await names('result.length > 0')).toEqual({ verified: ['Names.toJSON'], messages: [] });
  expect(await names('result.length > 1')).toEqual({ verified: [], messages: ['Postcondition failed'] });
});

test('JSON.stringify gives null for a number that is not finite, and the text of any other', async () => {
  expect(await text('number', "implies(!Number.isFinite(x), result === 'null')")).toEqual({
    verified: ['f'],
    messages: [],
  });
  expect(await text('number', 'implies(Number.isFinite(x), result === String(x))')).toEqual({
    verified: ['f'],
    messages: [],
  });
  // String(NaN) is 'NaN'.
  expect(await text('number', 'result === String(x)')).toEqual({ verified: [], messages: ['Postcondition failed'] });
  expect(await text('number', "result === '0'", '-0')).toEqual({ verified: ['f'], messages: [] });
  expect(await text('boolean', "result === (x ? 'true' : 'false')")).toEqual({ verified: ['f'], messages: [] });
  expect(await text('number', "result === 'null'", 'null')).toEqual({ verified: ['f'], messages: [] });
  for (const x of [0, -0, 1.5, -1e21, 5e-324, 2 ** 53]) expect(JSON.stringify(x)).toBe(String(x));
  for (const x of [NaN, Infinity, -Infinity]) expect(JSON.stringify(x)).toBe('null');
});

test('JSON.stringify refuses values that throw, give undefined or run toJSON', async () => {
  for (const type of ['string', 'bigint', 'unknown', 'number | undefined'])
    expect(await text(type, 'result.length > 0')).toEqual({
      verified: [],
      messages: [expect.stringContaining('JSON.stringify is supported only for a number, a boolean or null')],
    });
  expect((await text('number', 'result.length > 0', 'x, null, 2')).messages).toEqual([
    'Expected JSON.stringify(value) with one argument',
  ]);
  const replaced = await check(`JSON.stringify = () => '';
export class Names {
  count = 0;
  /** @ensures result.length > 0 */
  toJSON(): string { return JSON.stringify(this.count); }
}`);
  expect(replaced.verified).toEqual([]);
});
