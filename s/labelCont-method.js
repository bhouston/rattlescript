export class K {
  constructor() { this.x = 0; }
  /** @param {number} a
 * @returns {number}
 * @ensures Object.is(result, a) */
  f(a) { x: for (let i = 0; i < 3; i++) { continue x; } return a; }
}
