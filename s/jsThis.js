/** @this {{x: number}}
 * @returns {number}
 * @ensures Object.is(result, this.x) */
export function f() { return this.x; }
