/** @import { float64 } from '@verifyscript/core' */

/**
 * Alias exploration counts attempts with a safe integer loop counter.
 * @param {float64} budget
 * @returns {boolean}
 * @ensures bounded: !result || (budget >= 1 && budget <= Number.MAX_SAFE_INTEGER)
 * @ensures integral: !result || Number.isInteger(budget)
 * @ensures complete: !Number.isSafeInteger(budget) || budget <= 0 || result
 */
export function validBudget(budget) {
  return Number.isSafeInteger(budget) && budget >= 1;
}

/**
 * Only finite nonzero values can be reduced toward zero.
 * @param {float64} value
 * @returns {boolean}
 * @ensures finite: !result || Number.isFinite(value)
 * @ensures progress: !result || Math.abs(value) > 0
 * @ensures complete: !Number.isFinite(value) || value === 0 || result
 */
export function canShrink(value) {
  return Number.isFinite(value) && value !== 0;
}

/**
 * @param {float64} candidate
 * @param {float64} current
 * @returns {boolean}
 * @ensures strict: !result || (candidate < Math.abs(current) && candidate > -Math.abs(current))
 * @ensures zero: current !== 0 || !result
 * @ensures towardZero: candidate !== 0 || !(Math.abs(current) > 0) || result
 */
export function smallerMagnitude(candidate, current) {
  return Math.abs(candidate) < Math.abs(current);
}
