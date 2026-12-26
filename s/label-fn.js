/** @param {number} a
 * @returns {number}
 * @ensures Object.is(result, a) */
export function f(a) { x: for (let i = 0; i < 3; i++) { break x; } return a; }
