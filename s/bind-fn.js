/** @param {number} a
 * @returns {number}
 * @ensures Object.is(result, a) */
function g(a) { return a; }
/** @param {number} a
 * @returns {number}
 * @ensures Object.is(result, a) */
export function f(a) { const h = g.bind(null, a); return h(); }
