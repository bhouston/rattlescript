// Intrinsics use built-in semantics and can appear inside specifications.
interface Math {
  /**
   * @requires x >= 0
   * @ensures result >= 0
   */
  sqrt(x: float64): float64;

  /**
   * @requires x === x
   * @ensures (x < 0 || result >= 0) && (x > 0 || result <= 0)
   * @ensures x < -Float64.MAX_VALUE || x > Float64.MAX_VALUE || (-1e103 < result && result < 1e103)
   */
  cbrt(x: float64): float64;

  /**
   * @requires x === x && y === y
   * @ensures result >= 0 && (x !== 0 || y !== 0 || result === 0)
   * @ensures x < -1e150 || x > 1e150 || y < -1e150 || y > 1e150 || result < 2e150
   */
  hypot(x: float64, y: float64): float64;

  /**
   * @requires x === x
   * @ensures result >= 0 && (x > 0 || result <= 1)
   * @ensures (x < 0 || result > 0.5) && (x !== 0 || result === 1)
   * @ensures (x < -700 || result > 0) && (x > 709 || result <= Float64.MAX_VALUE)
   */
  exp(x: float64): float64;

  /**
   * @requires x >= 0
   * @ensures (x < 1 || result >= 0) && (x > 1 || result <= 0)
   * @ensures x !== 0 || result < -Float64.MAX_VALUE
   * @ensures x === 0 || x > Float64.MAX_VALUE || (-1000 < result && result < 1000)
   */
  log(x: float64): float64;

  /**
   * @requires x >= 0
   * @ensures (x < 1 || result >= 0) && (x > 1 || result <= 0)
   * @ensures x !== 0 || result < -Float64.MAX_VALUE
   * @ensures x === 0 || x > Float64.MAX_VALUE || (-1100 < result && result < 1100)
   */
  log2(x: float64): float64;

  /**
   * @requires x >= 0
   * @ensures (x < 1 || result >= 0) && (x > 1 || result <= 0)
   * @ensures x !== 0 || result < -Float64.MAX_VALUE
   * @ensures x === 0 || x > Float64.MAX_VALUE || (-400 < result && result < 400)
   * @ensures x > 1000 || result < 4
   * @ensures x < 10 || result > 0.5
   */
  log10(x: float64): float64;

  /**
   * @ensures -1 <= result && result <= 1
   * @ensures x !== 0 || result === 0
   * @ensures x < 0 || x > 1.5707963267948966 || result >= 0
   */
  sin(x: FiniteNumber): float64;

  /**
   * @ensures x !== 0 || result === 0
   * @ensures !(-Float64.MAX_VALUE <= x && x <= Float64.MAX_VALUE) || (-Float64.MAX_VALUE <= result && result <= Float64.MAX_VALUE)
   * @ensures !(0 <= x && x <= 1.57) || result >= 0
   * @ensures !(-1.57 <= x && x <= 0) || result <= 0
   */
  tan(x: float64): float64;

  /**
   * @ensures -1 <= result && result <= 1
   * @ensures x !== 0 || result === 1
   * @ensures x < -1.5707963267948966 || x > 1.5707963267948966 || result >= 0
   * @ensures x < -1.51 || x > 1.51 || result >= 0.06
   */
  cos(x: FiniteNumber): float64;

  /**
   * @requires -1 <= x && x <= 1
   * @ensures -2 < result && result < 2
   * @ensures (x < 0 || result >= 0) && (x > 0 || result <= 0)
   */
  asin(x: float64): float64;

  /**
   * @requires -1 <= x && x <= 1
   * @ensures 0 <= result && result <= 3.141592653589793
   * @ensures (x < 0 || result < 2) && (x > 0 || result > 1) && (x !== 1 || result === 0)
   */
  acos(x: float64): float64;

  /**
   * @requires x === x
   * @ensures -2 < result && result < 2
   * @ensures (x < 0 || result >= 0) && (x > 0 || result <= 0)
   */
  atan(x: float64): float64;

  /**
   * @requires y === y && x === x
   * @ensures -4 < result && result < 4
   * @ensures (y <= 0 || result >= 0) && (y >= 0 || result <= 0)
   * @ensures x <= 0 || (-2 < result && result < 2)
   * @ensures y !== 0 || x <= 0 || result === 0
   */
  atan2(y: float64, x: float64): float64;

  /**
   * @requires x === x || y === 0
   * @ensures y !== 0 || result === 1
   * @ensures y !== 1 || result === x
   * @ensures x !== 1 || result === 1
   * @ensures y !== 2 || result >= 0
   * @ensures x < 0 || (x === 0 && y < 0) || result >= 0
   * @ensures x !== 0 || y <= 0 || result === 0
   * @ensures x < 0 || x > 1 || y < 0 || result <= 1
   * @ensures x < 1 || y > 0 || result <= 1
   * @ensures x < 1 || y < 0 || result > 0.5
   * @ensures x < 0 || x > 10 || y < 0 || y > 300 || result < 1e301
   * @ensures x < 0 || x > 1e100 || y < 0 || y > 3 || result < 1e301
   * @ensures y !== 3 || x < -1e100 || x > 1e100 || (-1e301 < result && result < 1e301)
   */
  pow(x: float64, y: FiniteNumber): float64;

  /** @ensures 0 <= result && result < 1 */
  random(): float64;

  /**
   * @requires x === x
   * @ensures (x < 0 || result >= 0) && (x > 0 || result <= 0)
   * @ensures x < -709 || x > 709 || (-Float64.MAX_VALUE <= result && result <= Float64.MAX_VALUE)
   */
  sinh(x: float64): float64;

  /**
   * @requires x === x
   * @ensures result > 0.5 && (x !== 0 || result === 1)
   * @ensures x < -709 || x > 709 || result <= Float64.MAX_VALUE
   */
  cosh(x: float64): float64;

  /**
   * @requires x === x
   * @ensures -1 <= result && result <= 1
   * @ensures (x < 0 || result >= 0) && (x > 0 || result <= 0)
   */
  tanh(x: float64): float64;

  /**
   * @requires x === x
   * @ensures (x < 0 || result >= 0) && (x > 0 || result <= 0)
   * @ensures x < -1e150 || x > 1e150 || (-1000 < result && result < 1000)
   */
  asinh(x: float64): float64;

  /**
   * @requires x >= 1
   * @ensures result >= 0 && (x !== 1 || result === 0)
   * @ensures x > 1e150 || result < 1000
   */
  acosh(x: float64): float64;

  /**
   * @requires -1 <= x && x <= 1
   * @ensures (x < 0 || result >= 0) && (x > 0 || result <= 0)
   * @ensures x === -1 || x === 1 || (-100 < result && result < 100)
   */
  atanh(x: float64): float64;

  /**
   * @requires x === x
   * @ensures result >= -1 && (x > 709 || result <= Float64.MAX_VALUE)
   * @ensures (x < 0 || result >= 0) && (x > 0 || result <= 0)
   */
  expm1(x: float64): float64;

  /**
   * @requires x >= -1
   * @ensures (x < 0 || result >= 0) && (x > 0 || result <= 0)
   * @ensures x !== -1 || result < -Float64.MAX_VALUE
   * @ensures x === -1 || x > Float64.MAX_VALUE || (-1000 < result && result < 1000)
   */
  log1p(x: float64): float64;

  /** @intrinsic */
  abs(x: number): number;
  /** @intrinsic */
  max(...values: number[]): number;
  /** @intrinsic */
  min(...values: number[]): number;
  /** @intrinsic */
  sign(x: number): number;
  /** @intrinsic */
  floor(x: number): number;
  /** @intrinsic */
  ceil(x: number): number;
  /** @intrinsic */
  round(x: number): number;
  /** @intrinsic */
  fround(x: number): number;
  /** @intrinsic */
  trunc(x: number): number;
  /** @intrinsic */
  imul(a: number, b: number): number;
  /** @intrinsic */
  clz32(x: number): number;
}
