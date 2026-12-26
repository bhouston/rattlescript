/** @param {number} a
 * @returns {number}
 * @ensures Object.is(result, a) */
export function f(a) { return Math.max.apply(null, [a, a]); }
