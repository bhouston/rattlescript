export class K {
  constructor() { this.x = 0; }
  /** @param {number} a
 * @returns {number}
 * @ensures Object.is(result, a) */
  f(a) { let b = 1, c = 2; b = 2, c = 3; return a; }
}
