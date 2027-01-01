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

test.each([
  '{if(i===1) break; result[i] = xs[i];}',
  '{if(i===1) continue; result[i] = xs[i];}',
  '{if(i===1) return result; result[i] = xs[i];}',
  '{if(i===1) return [...result]; result[i] = xs[i];}',
  '{if(i===1) {const alias = result;return alias;} result[i] = xs[i];}',
  'if(i!==1) result[i] = xs[i];',
  'result[i+1] = xs[i];',
])('does not allow partial initialization with %s', async (body) => {
  const source = copy.replace('result.length === xs.length', 'true').replace('result[i] = xs[i];', body);
  expect((await check(source, 'js')).verified).toEqual([]);
});

test('a closure cannot expose the incomplete prefix', async () => {
  const source = copy
    .replace('result.length === xs.length', 'true')
    .replace('result[i] = xs[i];', '{ if(i===1) return leak(); result[i] = xs[i]; }')
    .replace('return result;', 'return result; function leak() { return result; }');
  expect((await check(source, 'js')).verified).toEqual([]);
});

test('a var can hold a preallocated array until the loop fills it', async () => {
  const source = copy.replace('const result', 'var result');
  expect(await check(source, 'js')).toEqual({ verified: ['copy'], messages: [] });
  expect(
    (await check(source.replace('return result;', 'result = []; return result;'), 'js')).messages.join(),
  ).toContain('never assigned again');
  expect((await check(source.replace('i<xs.length', 'i<xs.length-1'), 'js')).messages.join()).toContain('initialized');
});
