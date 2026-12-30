interface NumberConstructor {
  /** @intrinsic */
  readonly MAX_VALUE: number;
  /** @intrinsic */
  readonly MIN_VALUE: number;
  /** @intrinsic */
  readonly MAX_SAFE_INTEGER: number;
  /** @intrinsic */
  readonly MIN_SAFE_INTEGER: number;
  /** @intrinsic */
  isFinite(value: number): boolean;
  /** @intrinsic */
  isInteger(value: number): boolean;
  /** @intrinsic */
  isSafeInteger(value: number): boolean;
  /** @intrinsic */
  isNaN(value: number): boolean;
  /**
   * The result can be any number, also NaN.
   * @ensures true
   */
  parseFloat(string: string): float64;
  /**
   * The engine also models known safe decimal digit strings in radix ten.
   * @ensures true
   */
  parseInt(string: string, radix?: float64): float64;
}
