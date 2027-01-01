import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test('the comparison of a distance agrees with the same comparison in the code', async () => {
  await expectProofPair({
    source: `/** @requires Number.isFinite(x) && Number.isFinite(y)
 * @ensures target: !result || Math.hypot(x, y) <= 10 */
export const subject = (x: number, y: number): boolean => Math.hypot(x, y) <= 10;`,
    property: '!result || Math.hypot(x, y) <= 10',
    replacement: 'x !== 0 || y !== 0 || !result',
    witness: { x: '0', y: '0' },
  });
});

test('a common logarithm in a module constant is a positive divisor', async () => {
  await expectProofPair({
    source: `const MAXIMUM = 1000;
const LOG_MAX = Math.log10(MAXIMUM);
/** @ensures target: result <= 1 && (value >= 1 || result === 0) */
export function subject(value: number): number {
 if (!Number.isFinite(value) || value < 1) return 0;
 return Math.min(1, Math.log10(value) / LOG_MAX);
}`,
    property: 'result <= 1 && (value >= 1 || result === 0)',
    replacement: 'value !== 1 || result > 0',
    witness: { value: '1' },
  });
});
