/** @ensures Object.is(result, this.x) */
export function f(this: { x: number }): number { return this.x; }
