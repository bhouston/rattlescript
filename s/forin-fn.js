/** @param {number} a
 * @returns {number}
 * @ensures Object.is(result, a) */
export function f(a) { for (const k in { x: 1 }) {} return a; }
