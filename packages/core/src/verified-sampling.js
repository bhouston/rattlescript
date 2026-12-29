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
