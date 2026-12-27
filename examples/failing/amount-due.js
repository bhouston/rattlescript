// The sample on the README and the site. Each discount is valid alone, but together they can exceed the price.

/**
 * The amount left to pay after a coupon and store credit, in cents.
 * @param {bigint} price
 * @param {bigint} coupon
 * @param {bigint} credit
 * @returns {bigint}
 * @requires coupon >= 0n && coupon <= price
 * @requires credit >= 0n && credit <= price
 * @ensures result >= 0n
 */
export function amountDue(price, coupon, credit) {
  return price - coupon - credit;
}
