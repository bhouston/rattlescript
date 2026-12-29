import { assert, ensures, requires } from '@verifyscript/core';

export function clamp(x: bigint, low: bigint, high: bigint): bigint {
  requires(low <= high);
  ensures((result: bigint) => low <= result && result <= high);
  ensures((result: bigint) => x < low || x > high || result === x);

  if (x < low) return low;
  if (x > high) return high;
  return x;
}

// A caller must establish that the bounds it passes to clamp are ordered.
export function limitOffset(offset: bigint, radius: bigint): bigint {
  requires(radius >= 0n);
  ensures((result: bigint) => -radius <= result && result <= radius);

  const bounded = clamp(offset, -radius, radius);
  assert(offset !== 0n || bounded === 0n);
  return bounded;
}
