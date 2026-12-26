export class K {
  constructor() { this.x = 0; }
  /** @param {number} a
 * @returns {number}
 * @ensures Object.is(result, a) */
  f(a) { return Math.min.call(Math, a, a); }
}
