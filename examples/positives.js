import { invariant } from '@verifyscript/core';

/**
 * @param {readonly number[]} xs
 * @returns {readonly number[]}
 * @ensures result.length <= xs.length
 * @ensures result.every((x) => x > 0)
 */
export function positives(xs) {
  /** @type {number[]} */
  const kept = [];
  for (const [i, x] of xs.entries()) {
    invariant(kept.length <= i);
    invariant(kept.every((k) => k > 0));
    if (x > 0) kept.push(x);
  }
  return kept;
}
