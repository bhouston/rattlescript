import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
const dir = mkdtempSync(join(tmpdir(), 'verifyscript-array-outputs-'));
afterAll(() => rmSync(dir, { force: true, recursive: true }));
let i = 0;
async function check(source: string, ext = 'ts') {
  const path = join(dir, 'case' + ++i + '.' + ext);
  writeFileSync(path, source);
  const { verified, diagnostics } = await verify([path]);
  return { verified, messages: diagnostics.map((d) => d.message) };
}
const source = `/** @ensures split || result === text */
export function parts(text:string,split:boolean): string | readonly string[] {
  return split ? text.split(',') : text;
}`;
test('a scalar or an array retains its tag', async () => {
  expect(await check(source)).toEqual({ verified: ['parts'], messages: [] });
  expect((await check(source.replace('split || ', ''))).messages.join()).toContain('Postcondition failed');
  expect(await check(source.replace('split || result === text', 'Array.isArray(result) === split'))).toEqual({
    verified: ['parts'],
    messages: [],
  });
});
test('the array arm still checks its element expressions', async () => {
  const bad = source.replace("text.split(',')", '[xs[0]]').replace('text:string', 'xs: readonly string[], text:string');
  expect((await check(bad)).messages.join()).toContain('Array index out of bounds');
});
