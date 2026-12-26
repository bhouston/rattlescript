/** @param {number} a
 * @returns {number}
 * @ensures Object.is(result, a) */
export function f(a) { const o = { x: a }; o.__proto__ = null; return a; }
