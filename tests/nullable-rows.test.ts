import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test('only read a nullable row length after checking the row', async () => {
  await expectProofPair({
    source: `/** @ensures target: result >= 0 */
export function subject(rows: readonly (readonly number[] | null)[], index: number): number {
  const row = rows[index]
  return row ? row.length : 0
}`,
    property: 'result >= 0',
    replacement: 'result > 0',
    witness: {},
  });
});
