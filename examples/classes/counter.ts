import type { int } from '@verifyscript/core';

/** @invariant 0 <= this.count && this.count <= this.limit */
export class Counter {
  count: int = 0;
  readonly limit: int = 1000;

  /**
   * @requires 0 <= step && step <= this.limit - this.count
   * @ensures result === old(this.count) + step
   * @ensures this.count === result
   */
  increment(step: int): int {
    this.count += step;
    return this.count;
  }

  /**
   * @requires 0 <= step && step <= this.limit - this.count - step
   * @ensures result === old(this.count) + 2 * step
   */
  incrementTwice(step: int): int {
    this.increment(step);
    return this.increment(step);
  }
}
