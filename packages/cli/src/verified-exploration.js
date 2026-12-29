/** @import { float64, uint32 } from '@verifyscript/core' */

/**
 * Both explorers count attempts with a safe integer loop counter.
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
 * @param {float64} seed
 * @returns {boolean}
 * @ensures word: !result || (Number.isInteger(seed) && 0 <= seed && seed < 4294967296)
 * @ensures complete: !Number.isSafeInteger(seed) || seed < 0 || seed >= 4294967296 || result
 */
export function validSeed(seed) {
  return Number.isSafeInteger(seed) && seed >= 0 && seed <= 0xffffffff;
}

/**
 * Advance the reproducible numeric exploration sequence by one step.
 * @param {uint32} state
 * @returns {uint32}
 * @ensures word: 0 <= result && result < 4294967296
 * @ensures congruent: result === Math.imul(state, 1664525) + 1013904223 || result - 4294967296 === Math.imul(state, 1664525) + 1013904223
 * @ensures first: state !== 0 || result === 1013904223
 */
export function nextState(state) {
  // imul returns a signed word. Adding the increment stays below 2^32,
  // so only negative sums need wrapping to recover the unsigned word.
  const sum = Math.imul(state, 1664525) + 1013904223;
  return sum < 0 ? sum + 4294967296 : sum;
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
