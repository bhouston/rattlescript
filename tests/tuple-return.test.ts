import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test('a tuple result reads the final local elements after shifting them', async () => {
  await expectProofPair({
    source: `type Triple = [number, number, number];
/** @ensures target: Object.is(result[0], offset)
 * @ensures Object.is(result[1], offsets[0]) && Object.is(result[2], offsets[1]) */
export function subject(offsets: Triple, offset: number): Triple {
  const next: Triple = [offsets[0], offsets[1], offsets[2]];
  next[2] = next[1];
  next[1] = next[0];
  next[0] = offset;
  return next;
}`,
    property: 'Object.is(result[0], offset)',
    replacement: 'Object.is(result[0], offsets[0])',
    witness: {},
  });
});
