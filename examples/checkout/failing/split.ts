// Bug: bigint division drops the odd cent.

/**
 * Split a total between two payers. The first pays any odd cent.
 * @requires total >= 0n
 * @ensures addsUp: result.first + result.second === total
 * @ensures fair: 0n <= result.first - result.second && result.first - result.second <= 1n
 */
export function splitInTwo(total: bigint): { readonly first: bigint; readonly second: bigint } {
  const half = total / 2n;
  return { first: half, second: half };
}
