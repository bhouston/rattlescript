import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test('sort preserves parameter identity and length', async () => {
  await expectProofPair({
    source: `/** @ensures target: result === array && array.length === old(array.length) */
export function subject(array: number[]): number[] {
  array.sort((a, b) => a - b);
  return array;
}`,
    property: 'result === array && array.length === old(array.length)',
    replacement: 'array.length < old(array.length)',
    witness: {},
  });
});

test('aliases see reordered elements from the original range', async () => {
  await expectProofPair({
    source: `/** @requires a === b && a.length === 2 && a[0] === 2 && a[1] === 1
 * @ensures target: b[0] === 1 || b[0] === 2 */
export function subject(a: number[], b: number[]): void {
  a.sort((x, y) => x - y);
}`,
    property: 'b[0] === 1 || b[0] === 2',
    replacement: 'b[0] === 2',
    witness: {},
  });
});
