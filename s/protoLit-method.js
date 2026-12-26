export class K {
  constructor() { this.x = 0; }
  /** @param {number} a
 * @returns {number}
 * @ensures Object.is(result, a) */
  f(a) { const o = { __proto__: null, x: a }; return o.x; }
}
