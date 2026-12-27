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
   * The clock of the host can be set to any time, also between two calls.
   * @ensures -8640000000000000 <= result && result <= 8640000000000000
   */
  now(): float64;
}
