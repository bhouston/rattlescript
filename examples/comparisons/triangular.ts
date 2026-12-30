/**
 * @requires n >= 0n
 * @ensures 2n * result === n * (n + 1n)
 * @decreases n
 */
export function triangular(n: bigint): bigint {
  if (n === 0n) return 0n;
  return n + triangular(n - 1n);
}
