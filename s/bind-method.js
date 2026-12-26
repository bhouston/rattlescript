/** @param {number} a
 * @returns {number}
 * @ensures Object.is(result, a) */
function g(a) { return a; }
export class K {
  constructor() { this.x = 0; }
  /** @param {number} a
 * @returns {number}
 * @ensures Object.is(result, a) */
  f(a) { const h = g.bind(null, a); return h(); }
}
