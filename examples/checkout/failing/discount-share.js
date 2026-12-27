// Bug: an order of free items has a total of zero.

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
  return (discount * line) / order;
}
