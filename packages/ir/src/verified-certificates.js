/**
 * A weighted sum of inequalities proves a contradiction only if every
 * variable cancels and the constant is strictly negative.
 * @param {bigint} value
 * @param {number} key - The constant has key -1.
 * @returns {boolean}
 * @ensures cancellation: !result || key === -1 || value === 0n
 * @ensures contradiction: !result || key !== -1 || value <= -1n
 * @ensures complete: result || (key === -1 && value >= 0n) || (key !== -1 && value !== 0n)
 */
export function validWitnessTerm(value, key) {
  return (key === -1 && value < 0n) || (key !== -1 && value === 0n);
}

/**
 * Symmetric growth limit for intermediate coefficients, including constants.
 * @param {bigint} value
 * @param {bigint} limit
 * @returns {boolean}
 * @requires limit > 0n
 * @ensures magnitude: !result || (value <= limit && -value <= limit)
 * @ensures complete: result || value > limit || -value > limit
 */
export function fitsCoefficient(value, limit) {
  return value >= -limit && value <= limit;
}

/**
 * Translate a strict integer row into a non-strict row. The nonconstant part
 * is unchanged. The offset moves the first satisfying integer exactly to zero.
 * @param {bigint} offset
 * @returns {bigint}
 * @ensures boundary: -offset + 1n + result === 0n
 * @ensures excluded: -offset + result < 0n
 */
export function strictOffset(offset) {
  return offset - 1n;
}

/**
 * Limit one branch of the expanded conjunction to 128 rows.
 * @param {number} left
 * @param {number} right
 * @returns {boolean}
 * @requires left >= 0 && left <= 4294967295 && right >= 0 && right <= 4294967295
 * @ensures capacity: !result || (left <= 128 && right <= 128 - left)
 * @ensures overflow: result || left + right >= 129
 */
export function fitsConjunction(left, right) {
  return left + right <= 128;
}

/**
 * Scale each row by the magnitude of the other row's pivot. Opposite
 * signs must cancel without using a negative witness multiplier.
 * @param {bigint} pivot
 * @returns {bigint}
 * @requires pivot !== 0n
 * @ensures positive: result > 0n
 * @ensures lower: pivot > 0n || result + pivot === 0n
 * @ensures upper: pivot < 0n || result === pivot
 */
export function pivotMagnitude(pivot) {
  return pivot < 0n ? -pivot : pivot;
}
