import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const root = mkdtempSync(join(tmpdir(), 'verifyscript-isolated-local-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
async function check(source: string) {
  const file = join(mkdtempSync(join(root, 'src')), 'outer.js');
  writeFileSync(file, source);
  const { verified, diagnostics } = await verify([file], { isolated: true });
  return { verified, messages: diagnostics.map((d) => d.message) };
}

const nested = `export function outer(key) {
  /** @param {string} k
   * @returns {string}
   * @ensures result === k */
  function same(k) { return k; }
  return same(key);
}`;

test('an isolated contract inside an unchecked wrapper checks the declaration alone', async () => {
  expect(await check(nested)).toEqual({ verified: ['same'], messages: [] });
  expect(await check(nested.replace('return k;', "return '';"))).toEqual({
    verified: [],
    messages: ['Postcondition failed'],
  });
});
test('projection cannot change what names in a local body or contract refer to', async () => {
  for (const changed of [nested.replace('return k;', 'return key;'), nested.replace('=== k', '=== key')]) {
    expect((await check("const key = '';\n" + changed)).messages).toContain(
      'A local function with an isolated contract cannot capture an enclosing binding',
    );
  }
  expect((await check('function same() {}\n' + nested)).verified).toEqual([]);
});
