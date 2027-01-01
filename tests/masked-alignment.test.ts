import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test.each([4, 8])('masking rounds up to a multiple of %i', async (size) => {
  await expectProofPair({
    source: `/** @requires Number.isInteger(n) && 0 <= n && n <= 1073741824
 * @ensures target: result % ${size} === 0
 * @ensures next: n <= result && result < n + ${size}
 */
export const subject = (n: number) => (n + ${size - 1}) & ~${size - 1};`,
    property: `result % ${size} === 0`,
    replacement: `implies(n === 1, result % ${size * 2} === 0)`,
    witness: { n: '1' },
  });
});
