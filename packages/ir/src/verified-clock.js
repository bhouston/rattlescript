/**
 * @param {NodePerformance} clock
 * @returns {float64}
 * @ensures nonnegative: result >= 0
 * @ensures finite: Number.isFinite(result)
 */
export function sampleClock(clock) {
  return clock.now();
}

/**
 * @param {NodePerformance} clock
 * @returns {float64}
 * @ensures budget: result >= 60000
 * @ensures finite: Number.isFinite(result)
 */
export function supportDeadline(clock) {
  return clock.now() + 60000;
}

/**
 * @param {NodePerformance} clock
 * @param {float64} start
 * @returns {float64}
 * @requires Number.isFinite(start) && start >= 0
 * @ensures finite: Number.isFinite(result)
 * @ensures origin: start !== 0 || result >= 0
 */
export function queryDuration(clock, start) {
  return clock.now() - start;
}
