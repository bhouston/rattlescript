import { test, expect } from 'vitest';
import { checker } from './adversarial-helpers.js';
import { expectProofPair } from './proof-pair.js';
const check = checker('module-cache-');
const source = `const lengths = new Map<string,number>();
/** @ensures target: result === text.length */
export function subject(text: string): number {
 lengths.delete(text);
 lengths.set(text,text.length);
 return text.length;
}`;
test('a private cache update says nothing about the return value', async () => {
  await expectProofPair({
    source,
    property: 'result === text.length',
    replacement: 'result > text.length',
    witness: {},
  });
});
test.each(['export const alias = lengths;', 'const size = lengths.size;', 'const prior = lengths.get("x");'])(
  'rejects observable contents with %s',
  async (extra) => {
    expect((await check(source + extra, {}, 'ts')).diagnostics[0]?.message).toMatch(/contents are unknown/);
  },
);
test('checks arguments to discarded writes', async () => {
  const report = await check(
    source.replace('text,text.length', 'text,read(text)') +
      `
/** @requires text.length > 0 */
function read(text:string):number { return text.length; }`,
    {},
    'ts',
  );
  expect(report.diagnostics[0]?.message).toMatch(/Precondition failed/);
});
