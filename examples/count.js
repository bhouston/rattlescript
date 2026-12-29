import { invariant } from '@verifyscript/core';

/**
 * Count the positive amounts.
 * @param {readonly bigint[]} amounts
 * @returns {int}
 * @ensures 0 <= result && result <= amounts.length
 */
export function countPositive(amounts) {
  let count = 0;
  for (const [i, amount] of amounts.entries()) {
    invariant(0 <= count && count <= i);
    if (amount > 0n) count++;
  }
  return count;
}

/**
 * Return the index of the first zero sample, or -1 when there is none.
 * @param {readonly int[]} samples
 * @returns {int}
 * @ensures result === -1 || (0 <= result && result < samples.length && samples[result] === 0)
 */
export function firstZero(samples) {
  for (let i = 0; i < samples.length; i++) {
    if (samples[i] === 0) return i;
  }
  return -1;
}
