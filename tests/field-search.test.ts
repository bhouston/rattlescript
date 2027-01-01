import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test('a search reads a scalar field at the midpoint bounded by its loop invariant', async () => {
  await expectProofPair({
    name: 'Offsets.indexOf',
    property: 'implies(this.ends.length === 0, result === 0)',
    replacement: 'implies(this.ends.length === 0, result === 1)',
    witness: { 'this.ends.length': '0' },
    source: `export class Offsets {
  private ends: number[] = [];

  /** @ensures target: implies(this.ends.length === 0, result === 0) */
  indexOf(at: number): number {
    let low = 0;
    let high = this.ends.length;
    /** @invariant 0 <= low && low <= high && high <= this.ends.length && Number.isInteger(low) && Number.isInteger(high) */
    while (low < high) {
      const mid = low + ((high - low) >>> 1);
      if (this.ends[mid] <= at) low = mid + 1;
      else high = mid;
    }
    return low;
  }
}`,
  });
});
