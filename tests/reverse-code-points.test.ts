import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';
test('code point reversal preserves length and the empty string', async () => {
  await expectProofPair({
    source: `/** @ensures implies(text === '', result === '')
 * @ensures target: result.length === text.length */
export function subject(text: string): string { return Array.from(text).reverse().join(''); }`,
    property: 'result.length === text.length',
    replacement: 'result.length !== text.length',
    witness: {},
  });
});
test('supplementary code points stay together', async () => {
  await expectProofPair({
    source: `/** @ensures target: result === 'a😀' */
export function subject(): string { return Array.from('😀a').reverse().join(''); }`,
    property: "result === 'a😀'",
    replacement: "result === '😀a'",
    witness: {},
  });
});
