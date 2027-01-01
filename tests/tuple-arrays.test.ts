import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test('two new array locals keep their lengths in a generic tuple result', async () => {
  await expectProofPair({
    name: 'split',
    property: 'result[0].length === 0 && result[1].length === 0',
    replacement: 'result[1].length > 0',
    witness: {},
    source: `/** @ensures target: result[0].length === 0 && result[1].length === 0 */
export function split<T>(values: readonly T[]): [T[], T[]] {
  const left: T[] = [];
  const right: T[] = [];
  return [left, right];
}`,
  });
});
