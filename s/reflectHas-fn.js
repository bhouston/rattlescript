/** @param {number} a
 * @returns {number}
 * @ensures Object.is(result, a) */
export function f(a) { return Reflect.has({ x: a }, 'x') ? a : a; }
