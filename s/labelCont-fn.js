/** @param {number} a
 * @returns {number}
 * @ensures Object.is(result, a) */
export function f(a) { x: for (let i = 0; i < 3; i++) { continue x; } return a; }
