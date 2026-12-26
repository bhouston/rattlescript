/** @param {number} a
 * @returns {number}
 * @ensures Object.is(result, a) */
export function f(a) { const g = function () { return this; }; return a; }
