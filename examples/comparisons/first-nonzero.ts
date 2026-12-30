/**
 * @numeric int
 * @ensures 0 <= result && result <= items.length
 * @ensures forall(0, result, (i) => items[i] === 0n)
 * @ensures result === items.length || items[result] !== 0n
 * @ensures (result < items.length) === exists(0, items.length, (i) => items[i] !== 0n)
 */
export function firstNonzero(items: readonly bigint[]): number {
  let index = 0;
  /**
   * @invariant 0 <= index && index <= items.length
   * @invariant forall(0, index, (i) => items[i] === 0n)
   * @decreases items.length - index
   */
  while (index < items.length && items[index] === 0n) {
    index = index + 1;
  }
  return index;
}
