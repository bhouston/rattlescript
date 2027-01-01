// Every getter returns NaN for an invalid date. Local times depend on the host time zone.
interface Date {
  /** @ensures result !== result || (-8640000000000000 <= result && result <= 8640000000000000) */
  getTime(): float64;

  /** @ensures result !== result || (-8640000000000000 <= result && result <= 8640000000000000) */
  valueOf(): float64;

  /** @ensures result !== result || (-1560 <= result && result <= 1560) */
  getTimezoneOffset(): float64;

  /** @ensures result !== result || (-271821 <= result && result <= 275760) */
  getFullYear(): float64;

  /** @ensures result !== result || result === 0 || result === 1 || result === 2 || result === 3 || result === 4 || result === 5 || result === 6 || result === 7 || result === 8 || result === 9 || result === 10 || result === 11 */
  getMonth(): float64;

  /** @ensures result !== result || result === 1 || result === 2 || result === 3 || result === 4 || result === 5 || result === 6 || result === 7 || result === 8 || result === 9 || result === 10 || result === 11 || result === 12 || result === 13 || result === 14 || result === 15 || result === 16 || result === 17 || result === 18 || result === 19 || result === 20 || result === 21 || result === 22 || result === 23 || result === 24 || result === 25 || result === 26 || result === 27 || result === 28 || result === 29 || result === 30 || result === 31 */
  getDate(): float64;

  /** @ensures result !== result || result === 0 || result === 1 || result === 2 || result === 3 || result === 4 || result === 5 || result === 6 */
  getDay(): float64;

  /** @ensures result !== result || result === 0 || result === 1 || result === 2 || result === 3 || result === 4 || result === 5 || result === 6 || result === 7 || result === 8 || result === 9 || result === 10 || result === 11 || result === 12 || result === 13 || result === 14 || result === 15 || result === 16 || result === 17 || result === 18 || result === 19 || result === 20 || result === 21 || result === 22 || result === 23 */
  getHours(): float64;

  /** @ensures result !== result || (0 <= result && result <= 59) */
  getMinutes(): float64;

  /** @ensures result !== result || (0 <= result && result <= 59) */
  getSeconds(): float64;

  /** @ensures result !== result || (0 <= result && result <= 999) */
  getMilliseconds(): float64;

  /** @ensures result !== result || (-271821 <= result && result <= 275760) */
  getUTCFullYear(): float64;

  /** @ensures result !== result || result === 0 || result === 1 || result === 2 || result === 3 || result === 4 || result === 5 || result === 6 || result === 7 || result === 8 || result === 9 || result === 10 || result === 11 */
  getUTCMonth(): float64;

  /** @ensures result !== result || result === 1 || result === 2 || result === 3 || result === 4 || result === 5 || result === 6 || result === 7 || result === 8 || result === 9 || result === 10 || result === 11 || result === 12 || result === 13 || result === 14 || result === 15 || result === 16 || result === 17 || result === 18 || result === 19 || result === 20 || result === 21 || result === 22 || result === 23 || result === 24 || result === 25 || result === 26 || result === 27 || result === 28 || result === 29 || result === 30 || result === 31 */
  getUTCDate(): float64;

  /** @ensures result !== result || result === 0 || result === 1 || result === 2 || result === 3 || result === 4 || result === 5 || result === 6 */
  getUTCDay(): float64;

  /** @ensures result !== result || result === 0 || result === 1 || result === 2 || result === 3 || result === 4 || result === 5 || result === 6 || result === 7 || result === 8 || result === 9 || result === 10 || result === 11 || result === 12 || result === 13 || result === 14 || result === 15 || result === 16 || result === 17 || result === 18 || result === 19 || result === 20 || result === 21 || result === 22 || result === 23 */
  getUTCHours(): float64;

  /** @ensures result !== result || (0 <= result && result <= 59) */
  getUTCMinutes(): float64;

  /** @ensures result !== result || (0 <= result && result <= 59) */
  getUTCSeconds(): float64;

  /** @ensures result !== result || (0 <= result && result <= 999) */
  getUTCMilliseconds(): float64;
}

interface DateConstructor {
  /**
   * https://tc39.es/ecma262/multipage/numbers-and-dates.html#sec-date.now
   * Assume the host clock stays at least four days inside both time limits.
   * @ensures -8639999654400000 <= result && result <= 8639999654400000
   */
  now(): float64;

  /**
   * https://tc39.es/ecma262/multipage/numbers-and-dates.html#sec-date.utc
   * @ensures result !== result || (-8640000000000000 <= result && result <= 8640000000000000)
   * @ensures !(1970 <= year && year <= 275759 && (month === undefined || (0 <= month && month <= 11)) && (day === undefined || (1 <= day && day <= 31)) && (hour === undefined || (0 <= hour && hour <= 23)) && (minute === undefined || (0 <= minute && minute <= 59)) && (second === undefined || (0 <= second && second <= 59)) && (ms === undefined || (0 <= ms && ms <= 999))) || result >= 0
   */
  UTC(
    year: float64,
    month?: float64,
    day?: float64,
    hour?: float64,
    minute?: float64,
    second?: float64,
    ms?: float64,
  ): float64;
}

// https://tc39.es/proposal-temporal/#sec-get-temporal.zoneddatetime.prototype.dayofweek
interface TemporalZonedDateTime {
  readonly dayOfWeek: NonNegativeInteger;
}
