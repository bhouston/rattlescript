// Bug: the limit check forgets what was already refunded.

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
  return requested <= paid ? requested : paid - refunded;
}
