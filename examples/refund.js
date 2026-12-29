import { ensures, requires } from '@verifyscript/core';

/**
 * Refund at most the outstanding balance, in cents.
 * @param {bigint} requested
 * @param {bigint} balance
 * @returns {bigint}
 */
export function refund(requested, balance) {
  requires(requested >= 0n && balance >= 0n);
  ensures(/** @param {bigint} result */ (result) => result >= 0n);
  ensures(/** @param {bigint} result */ (result) => result <= balance);
  ensures(/** @param {bigint} result */ (result) => result <= requested);
  ensures(/** @param {bigint} result */ (result) => result === requested || result === balance);

  return requested < balance ? requested : balance;
}
