/** @param {number} a
 * @returns {number}
 * @ensures Object.is(result, a) */
export function f(a) { const o = [1, 2]; for (const k in o) {} return a; }
