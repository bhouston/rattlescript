import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test('a loop doubles its capacity until three quarters suffice', async () => {
  await expectProofPair({
    source: `/** @requires Number.isInteger(size) && 0 <= size && size <= 1000000
 *  @ensures target: size <= result * 0.75 */
export const subject = (size: number) => {
  let capacity = 1;
  /** @invariant Number.isInteger(capacity) && 1 <= capacity && capacity <= 4194304
   *  @decreases 4194304 - capacity */
  while (size > capacity * 0.75) capacity *= 2;
  return capacity;
};`,
    property: 'size <= result * 0.75',
    replacement: 'implies(size === 0, result === 0)',
    witness: { size: '0' },
  });
});

test('divide a positive integer by two while it is even', async () => {
  await expectProofPair({
    source: `/** @requires Number.isInteger(value) && 1 <= value && value <= 1000
 *  @ensures target: value === 1 || result.length >= 1 */
export const subject = (value: number) => {
  const factors: number[] = [];
  let remaining = value;
  /** @invariant Number.isInteger(remaining) && 1 <= remaining && remaining <= value && factors.length <= value - remaining
   *  @invariant factors.length >= 1 || remaining === value
   *  @decreases BigInt(remaining) */
  while (remaining % 2 === 0) {
    factors.push(2);
    remaining /= 2;
  }
  if (remaining > 1) factors.push(remaining);
  return factors;
};`,
    property: 'value === 1 || result.length >= 1',
    replacement: 'implies(value === 1, result.length >= 1)',
    witness: { value: '1' },
  });
});
