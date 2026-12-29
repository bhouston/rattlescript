import { type int, ensures, requires } from '@verifyscript/core';

export function increment(count: int): int {
  requires(count >= 0);
  ensures((result: int) => result > count);

  // At Number.MAX_SAFE_INTEGER this leaves the safe integer domain.
  return count + 1;
}
