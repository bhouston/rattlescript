/**
 * @requires n >= 0n
 * @ensures sum: result.low + result.high === n
 * @ensures ordered: result.low <= result.high
 */
export function halves(n: bigint): { readonly low: bigint; readonly high: bigint } {
  const low = n / 2n;
  return { low, high: n - low };
}

/**
 * @requires n >= 0n
 * @ensures 2n * result >= n
 */
export function largerHalf(n: bigint): bigint {
  const pair = halves(n);
  return pair.high;
}
