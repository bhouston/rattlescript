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
  const due = price - coupon - credit;
  return due > 0n ? due : 0n;
}
