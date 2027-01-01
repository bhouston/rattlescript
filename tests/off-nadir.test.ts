import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test('bounded angles with a finite fallback satisfy the cosine precondition', async () => {
  await expectProofPair({
    source: `/** @requires !(Math.abs(a) > 1e6) && !(Math.abs(b) > 1e6)
 * @ensures target: result >= 1 */
export function subject(a: number, b: number): number {
  const n = ((Number.isFinite(a) ? a : 0) * Math.PI) / 180;
  const e = ((Number.isFinite(b) ? b : 0) * Math.PI) / 180;
  const along = Math.abs(Math.cos(n));
  const across = Math.cos(e) ** 2;
  if (!(along > 1e-6) || !(across > 1e-6)) return 1;
  return Math.max(1, 1 / (along * across));
}`,
    property: 'result >= 1',
    replacement: 'a !== 0 || b !== 0 || result > 1',
    witness: { a: '0', b: '0' },
  });
});
