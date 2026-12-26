/** @param {number} a
 * @returns {number}
 * @ensures Object.is(result, a) */
function g(a) { return a; }
/** @param {number} a
 * @returns {number}
 * @ensures Object.is(result, a) */
export function f(a) { return g.apply(null, [a]); }
