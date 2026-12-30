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

const copy = `/** @param {readonly int[]} xs
 * @returns {int[]}
 * @ensures result.length === xs.length */
export function copy(xs) {
 const result = Array(xs.length);
 /** @invariant 0 <= i && i <= xs.length */
 for (let i=0; i<xs.length; i++) result[i] = xs[i];
 return result;
}`;

test('proves the initialized prefix reaches the allocated length', async () => {
  expect(await check(copy, 'js')).toEqual({ verified: ['copy'], messages: [] });
  expect(
    await check(copy.replace('result[i] = xs[i];', 'if (i>0) result[i] = result[i-1]; else result[i] = xs[i];'), 'js'),
  ).toEqual({ verified: ['copy'], messages: [] });
});
test.each([
  ['i<xs.length', 'i<xs.length-1', 'initialized'],
  ['xs[i]', 'result[i]', 'out of bounds'],
  ['xs[i]', 'result.length', 'indexed reads'],
  ['xs[i]', 'result[i+1]', 'out of bounds'],
])('rejects %s replaced by %s', async (part, other, hint) => {
  expect((await check(copy.replace(part, other), 'js')).messages.join()).toContain(hint);
});
