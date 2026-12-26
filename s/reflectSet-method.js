export class K {
  constructor() { this.x = 0; }
  /** @param {number} a
 * @returns {number}
 * @ensures Object.is(result, a) */
  f(a) { const o = { x: a }; Reflect.set(o, 'x', a); return a; }
}
