/**
 * Solver statistics report a counter modulo 2^32.
 * @param {number} before
 * @param {number} after
 * @returns {number}
 * @requires before >= 0 && before <= 4294967295 && after >= 0 && after <= 4294967295
 * @ensures range: result >= 0 && result <= 4294967295
 * @ensures forward: before > after || result === after - before
 * @ensures wrapped: before <= after || result + before === after + 4294967296
 */
export function resourceDelta(before, after) {
  return (after - before) >>> 0;
}
