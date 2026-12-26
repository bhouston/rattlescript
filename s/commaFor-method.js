export class K {
  constructor() { this.x = 0; }
  /** @param {number} a
 * @returns {number}
 * @ensures Object.is(result, a) */
  f(a) { let i, j; for (i = 0, j = 0; i < 3; i++, j++) {} return a; }
}
