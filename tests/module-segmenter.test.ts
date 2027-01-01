import { expect, test } from 'vitest';
import { checker } from './adversarial-helpers.js';
import { expectProofPair } from './proof-pair.js';
const check = checker('vs-segments-');
const source = `const segmenter = new Intl.Segmenter('en', { granularity: 'grapheme' });
/** @ensures target: result >= 0 */
export function subject(text: string): number {
 return Array.from(segmenter.segment(text)).length;
}`;
test('counts segments without assuming a positive length', async () => {
  await expectProofPair({ source, property: 'result >= 0', replacement: 'result > 0', witness: {} });
});
test('rejects an escaped segmenter', async () => {
  const report = await check(source + '\nexport const alias = segmenter;', {}, 'ts');
  expect(report.diagnostics[0]?.message).toContain('unknown here');
});
