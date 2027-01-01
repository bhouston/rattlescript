import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

// `{ input: 0, ...tokens }` can have undefined in input, unless every call gives a new object without one.
const dir = mkdtempSync(join(tmpdir(), 'verifyscript-private-spreads-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let index = 0;
async function check(calls: string, { fn = 'function price', before = '' } = {}) {
  const file = join(dir, `${++index}.ts`);
  writeFileSync(
    file,
    `export interface Usage { input: number; output: number }
const shown: Usage[] = [];
${fn}(tokens: Partial<Usage>): void { ${before} const usage: Usage = { input: 0, output: 0, ...tokens }; shown.push(usage); }
export function run(n: number, maybe: number | undefined, other: Partial<Usage>, free: any): void { ${calls} }
/** @ensures Object.is(result, usage.input) */
export function inputOf(usage: Usage): number { return usage.input; }`,
  );
  const { verified, diagnostics } = await verify([file]);
  return { verified, messages: diagnostics.map((d) => d.message) };
}

test.each([
  'price({ input: n }); price({ output: n });',
  'price(n > 0 ? { input: n } : { output: n });',
  'price({ ...{ input: n } });',
])('the new objects that all calls give have no undefined member: %s', async (calls) => {
  const { verified, messages } = await check(calls);
  expect(messages.filter((message) => message.startsWith('Field input'))).toEqual([]);
  expect(verified).toContain('inputOf');
});

test.each<[string, Parameters<typeof check>[1]?]>([
  ['price({ input: maybe });'],
  ['price({ input: n }); price(other);'],
  ['price({ ...other });'],
  ['price({ input: maybe! });'],
  ['price({ input: maybe as number });'],
  ['price({ input: free });'],
  ['price({ input: n } as Partial<Usage>);'],
  ['const own = { input: n } as Partial<Usage>; own.input = undefined; price(own);'],
  ['price({ input: n }); [other].forEach(price);'],
  ['price({ input: n }); price.call(null, other);'],
  ['price({ input: n });', { fn: 'export function price' }],
  ['price({ input: n });', { before: 'tokens.input = undefined;' }],
  ['price({ input: n });', { before: 'tokens = shown[0] as Partial<Usage>;' }],
  ['price({ input: n });', { before: 'clear(tokens); function clear(t: Partial<Usage>) { t.input = undefined; }' }],
])('another object can have an undefined member: %s', async (calls, more) => {
  const { verified, messages } = await check(calls, more);
  expect(verified).not.toContain('inputOf');
  expect(messages).toContainEqual(expect.stringContaining('tokens can have undefined in its member input'));
});
