import { ensures, requires } from '@verifyscript/core';

export function brokenClamp(x: bigint, low: bigint, high: bigint): bigint {
  requires(low <= high);
  ensures((result: bigint) => low <= result && result <= high);

  if (x < low) return low;
  if (x > high) return x; // Bug: this branch should return high.
  return x;
}
