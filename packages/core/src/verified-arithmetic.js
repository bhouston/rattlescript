/**
 * Recognize the full signed or unsigned range for an encoded byte read.
 * @param {number} min
 * @param {number} max
 * @param {number} half - Half the number of values at the selected byte width.
 * @returns {boolean}
 * @requires half === 128 || half === 32768 || half === 2147483648
 * @ensures width: !result || max - min + 1 === 2 * half
 * @ensures origin: !result || min === 0 || min === -half
 * @ensures unsigned: min !== 0 || max !== 2 * half - 1 || result
 * @ensures signed: min !== -half || max !== half - 1 || result
 */
export function matchesEncodingRange(min, max, half) {
  return (min === 0 && max === 2 * half - 1) || (min === -half && max === half - 1);
}
