/** @param {{x?: number}} o
 * @returns {boolean}
 * @ensures result === true */
export function f(o) { delete o.x; return true; }
