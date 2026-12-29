import { decreases, ensures, invariant, requires } from '@verifyscript/core';

// Move one token per step. The sum stays constant as the source drains.
export function transfer(source: bigint, destination: bigint): bigint {
  requires(source >= 0n && destination >= 0n);
  ensures((result: bigint) => result === source + destination);

  let remaining = source;
  let total = destination;
  while (remaining > 0n) {
    invariant(remaining >= 0n);
    invariant(remaining + total === source + destination);
    decreases(remaining);
    total = total + 1n;
    remaining = remaining - 1n;
  }
  return total;
}
