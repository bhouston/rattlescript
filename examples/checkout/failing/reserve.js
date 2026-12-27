// Bug: a stock correction can leave more units held than on hand.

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
  return Math.min(wanted, onHand - held);
}
