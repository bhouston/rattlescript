// Checkout arithmetic. Money is in whole cents, held as bigint.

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
  return price - (price * percent) / 100n;
}

/**
 * The share of an order discount that belongs to one line, rounded down.
 * @param {bigint} discount
 * @param {bigint} line
 * @param {bigint} order
 * @returns {bigint}
 * @requires 0n <= discount && discount <= order
 * @requires 0n <= line && line <= order
 * @ensures capped: 0n <= result && result <= line
 * @ensures roundsDown: order === 0n || (result * order <= discount * line && discount * line < (result + 1n) * order)
 */
export function discountShare(discount, line, order) {
  if (order === 0n) return 0n;
  return (discount * line) / order;
}

/**
 * Refund a request, limited to what was paid and not yet refunded.
 * @param {bigint} paid
 * @param {bigint} refunded
 * @param {bigint} requested
 * @returns {bigint}
 * @requires 0n <= refunded && refunded <= paid && requested >= 0n
 * @ensures neverOverpays: refunded + result <= paid
 * @ensures nonnegative: result >= 0n
 * @ensures honoured: result === requested || refunded + result === paid
 */
export function refundable(paid, refunded, requested) {
  const remaining = paid - refunded;
  return requested < remaining ? requested : remaining;
}

/**
 * How many units can be reserved, given stock on hand and units already held.
 * @param {int} onHand
 * @param {int} held
 * @param {int} wanted
 * @returns {int}
 * @requires onHand >= 0 && held >= 0 && wanted >= 0
 * @ensures bounded: 0 <= result && result <= wanted
 * @ensures neverOversells: result === 0 || held + result <= onHand
 * @ensures fills: result === wanted || held + result >= onHand
 */
export function reserve(onHand, held, wanted) {
  const available = Math.max(0, onHand - held);
  return Math.min(wanted, available);
}
