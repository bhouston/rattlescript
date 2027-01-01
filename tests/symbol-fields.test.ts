import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify, compile } from '../packages/core/src/verify.js';

const root = mkdtempSync(join(tmpdir(), 'verifyscript-symbol-fields-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
function fixture(source: string, ext = 'ts') {
  const path = join(mkdtempSync(join(root, 'src')), 'symbol-field.' + ext);
  writeFileSync(path, source);
  return path;
}

const typed = `export const kLimit: unique symbol = Symbol('limit');
/** @ensures Object.is(result, context[kLimit]) */
export function limitOf(context: { readonly [kLimit]: number }): number {
  return context[kLimit];
}`;
const js = `const kLimit = Symbol('limit');
/** @param {{ [kLimit]: number }} context
 * @returns {number}
 * @ensures Object.is(result, context[kLimit])
 */
export function limitOf(context) {
  return context[kLimit];
}`;

test.each([
  ['ts', typed],
  ['js', js],
])('symbol field in %s', async (ext, source) => {
  const report = await verify([fixture(source, ext)]);
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toEqual(['limitOf']);
  const bad = await verify([fixture(source.replace('return context[kLimit];', 'return 0;'), ext)]);
  expect(bad.diagnostics[0]?.message).toBe('Postcondition failed');
});

test('same descriptions do not mean same keys', async () => {
  const code =
    "const other=Symbol('limit');\n" +
    typed
      .replace('readonly [kLimit]: number', 'readonly [kLimit]: number;readonly [other]:number')
      .replace('return context[kLimit]', 'return context[other]');
  expect((await verify([fixture(code)])).diagnostics[0]?.message).toBe('Postcondition failed');
});

test('writes, rebindings, aliases, checked callers and symbol replacement', async () => {
  for (const body of [
    'context[kLimit] = 2;',
    'const other = context;',
    'const kLimit = Symbol();',
    'context = { [kLimit]: 2 };',
  ]) {
    const code = js.replace('return context[kLimit];', body + ' return context[kLimit];');
    expect((await verify([fixture(code, 'js')])).verified).toEqual([]);
  }
  const forged = js + "\nSymbol = () => 'foo';";
  expect((await verify([fixture(forged, 'js')])).verified).toEqual([]);
  const caller =
    typed + '\n/** @ensures true */\nexport function caller(x:{readonly [kLimit]:number}):number {return limitOf(x);}';
  expect((await verify([fixture(caller)])).verified).not.toContain('caller');
});

test('checked exports refuse symbol-keyed fields', async () => {
  expect((await compile([fixture(typed)], { checkedExports: true })).diagnostics.map((d) => d.message)).toContain(
    'Checked exports do not support symbol-keyed fields',
  );
});
