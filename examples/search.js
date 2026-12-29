import { decreases, forall, invariant } from '@verifyscript/core';

/**
 * Return the first index whose value is at least `target`, or the length
 * when every value is smaller. The values must be in ascending order.
 * Plain numbers are safe integers in this function.
 * @numeric int
 * @param {readonly number[]} values
 * @param {number} target
 * @returns {number}
 * @requires forall(0, values.length, (i) => forall(i, values.length, (j) => values[i] <= values[j]))
 * @ensures 0 <= result && result <= values.length
 * @ensures forall(0, result, (i) => values[i] < target)
 * @ensures forall(result, values.length, (i) => values[i] >= target)
 */
export function lowerBound(values, target) {
  let lo = 0;
  let hi = values.length;
  while (lo < hi) {
    invariant(0 <= lo && lo <= hi && hi <= values.length);
    invariant(forall(0, lo, (i) => values[i] < target));
    invariant(forall(hi, values.length, (i) => values[i] >= target));
    decreases(hi - lo);
    const mid = Math.floor((lo + hi) / 2);
    if (values[mid] < target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
