/** Optional editor types for JavaScript projects using concise VerifyScript JSDoc. */
import type * as Numeric from './dist/annotations.js';

declare global {
  type int = Numeric.int;
  type float32 = Numeric.float32;
  type float64 = Numeric.float64;
  type uint8 = Numeric.uint8;
  type uint32 = Numeric.uint32;
  type NonNegativeInteger = Numeric.NonNegativeInteger;
  type FiniteNumber = Numeric.FiniteNumber;
  type NormalizedFloat = Numeric.NormalizedFloat;
}
