function P(x) { this.x = x; }
P.prototype.get = function () { return this.x; };
/** @param {number} a
 * @returns {number}
 * @ensures Object.is(result, a) */
export function f(a) { return new P(a).x; }
