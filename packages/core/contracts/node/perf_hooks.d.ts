// Milliseconds since process start. Each call supplies a fresh sample.
interface NodePerformance {
  /** @ensures result >= 0 */
  now(): FiniteNumber;
}

// An empty histogram has a NaN mean and a minimum above the safe integer range.
interface Histogram {
  readonly count: NonNegativeInteger;
  readonly exceeds: NonNegativeInteger;
  readonly min: float64;
  readonly max: float64;
  readonly mean: float64;
  readonly stddev: float64;

  /** @requires 0 < percentile && percentile <= 100 */
  percentile(percentile: float64): float64;
}
