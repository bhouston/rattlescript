/** @param {number} a
 * @returns {number}
 * @ensures Object.is(result, a) */
export function f(a) { const o = { __proto__: null, x: a }; return o.x; }
