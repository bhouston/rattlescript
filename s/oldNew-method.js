function P(x) { this.x = x; }
P.prototype.get = function () { return this.x; };
export class K {
  constructor() { this.x = 0; }
  /** @param {number} a
 * @returns {number}
 * @ensures Object.is(result, a) */
  f(a) { return new P(a).x; }
}
