export class K {
  constructor() { this.x = 0; }
  /** @param {number} a
 * @returns {number}
 * @ensures Object.is(result, a) */
  f(a) { const xs = [a]; return Array.prototype.slice.call(xs)[0]; }
}
