/** @param {number} a
 * @returns {number}
 * @ensures Object.is(result, a) */
export function f(a) { const xs = [a]; return Array.prototype.slice.call(xs)[0]; }
