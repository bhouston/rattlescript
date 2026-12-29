import { assert, ensures } from '@verifyscript/core';

// Split a signed duration into whole seconds and leftover milliseconds.
// JavaScript bigint division truncates toward zero, so -1500n gives -1n.
export function wholeSeconds(milliseconds: bigint): bigint {
  ensures((result: bigint) => result * 1000n + (milliseconds % 1000n) === milliseconds);

  const remainder = milliseconds % 1000n;
  assert(-1000n < remainder && remainder < 1000n);
  assert(milliseconds >= 0n || remainder <= 0n);
  return milliseconds / 1000n;
}
