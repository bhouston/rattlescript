import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-dictionaries-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let index = 0;
async function check(source: string) {
  const path = join(dir, `case${++index}.ts`);
  writeFileSync(path, source);
  const { verified, diagnostics } = await verify([path]);
  return { verified, messages: diagnostics.map((d) => d.message) };
}

test.each([
  ['value: readonly number[] | Record<string, number> | null', 'null'],
  ['value?: Record<string, number> | Record<number, number>', 'undefined'],
  ['value?: Record<string, number> | object', 'undefined'],
])('only comparing %s with %s', async (param, missing) => {
  const code = `/** @ensures result === (value === ${missing}) */
export function isMissing(${param}): boolean { return value === ${missing}; }`;
  expect(await check(code)).toEqual({ verified: ['isMissing'], messages: [] });
  expect(await check(code.replace('result ===', 'result !=='))).toEqual({
    verified: [],
    messages: ['Postcondition failed'],
  });
});

test('a dictionary read still needs a supported type', async () => {
  const code = `/** @ensures true */
export function read(value: readonly number[] | Record<string, number> | null): number {
  return value === null ? 0 : value.length;
}`;
  expect((await check(code)).messages.join(' ')).toContain('Index signatures');
});
