/** @param {number} a
 * @returns {number}
 * @ensures Object.is(result, a) */
export function f(a) { const o = { x: a }; Object.setPrototypeOf(o, null); return a; }
