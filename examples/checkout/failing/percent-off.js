// Bug: dividing first drops the cents before the percentage is applied.

/**
 * Take a percentage off a price. A fraction of a cent goes to the store.
 * @param {bigint} price
 * @param {bigint} percent
 * @returns {bigint}
 * @requires price >= 0n && 0n <= percent && percent <= 100n
 * @ensures inRange: 0n <= result && result <= price
 * @ensures capped: (price - result) * 100n <= price * percent
 * @ensures withinOneCent: price * percent < (price - result + 1n) * 100n
 */
export function percentOff(price, percent) {
  return price - (price / 100n) * percent;
}
