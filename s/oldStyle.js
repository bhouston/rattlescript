export function P(x) { this.x = x; }
/** @returns {number}
 * @ensures Object.is(result, this.x) */
P.prototype.get = function () { return this.x; };
