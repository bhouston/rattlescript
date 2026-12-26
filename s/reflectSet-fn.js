/** @param {number} a
 * @returns {number}
 * @ensures Object.is(result, a) */
export function f(a) { const o = { x: a }; Reflect.set(o, 'x', a); return a; }
