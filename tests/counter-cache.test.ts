import { test, expect } from 'vitest';
import { checker } from './adversarial-helpers.js';
import { expectProofPair } from './proof-pair.js';
const check = checker('cache-counter-');
const source = `const ids: Record<string, number> = Object.create(null);
let next = 0;
/** @ensures target: result === ids[text] */
export function subject(text: string): number {
  if (ids[text] === undefined) ids[text] = next++;
  return ids[text];
}`;
test('old and new entries both give the value left in the cache', async () => {
  await expectProofPair({ source, property: 'result === ids[text]', replacement: 'result !== ids[text]', witness: {} });
});
test.each([
  source + '\nexport const leak = ids;',
  source.replace('return ids[text]', "return ids['different']"),
  source.replace('Object.create(null)', '{}'),
  source + '\nnext = NaN;',
])('reject unsupported cache %s', async (program) => {
  expect((await check(program, {}, 'ts')).diagnostics[0]?.message).toMatch(/unknown here|module variable/);
});
test('a replaced Object.create cannot establish a null prototype', async () => {
  const report = await check('Object.create = () => ({});\n' + source, {}, 'ts');
  expect(report.verified).not.toContain('subject');
});
test('a cache hit need not have the initial counter value', async () => {
  await expectProofPair({ source, property: 'result === ids[text]', replacement: 'result === 0', witness: {} });
});
