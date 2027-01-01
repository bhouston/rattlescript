import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';
test('mapping row spreads preserves outer and inner lengths', async () => {
  await expectProofPair({
    source: `/** @ensures result.length === rows.length
 * @ensures target: implies(rows.length > 0, result[0].length === rows[0].length) */
export function subject(rows: readonly (readonly boolean[])[]): boolean[][] {
  return rows.map((row) => [...row])
}`,
    property: 'implies(rows.length > 0, result[0].length === rows[0].length)',
    replacement: 'implies(rows.length > 0, result[0].length > rows[0].length)',
    witness: {},
  });
});
