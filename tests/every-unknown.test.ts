import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';
test('every after an array guard', async () => {
  await expectProofPair({
    source: `/** @ensures target: implies(typeof value === 'string', !result) */
export function subject(value: unknown): boolean {
  return Array.isArray(value) && value.every(entry => typeof entry === 'string');
}`,
    property: "implies(typeof value === 'string', !result)",
    replacement: '!result',
    witness: {},
  });
});
