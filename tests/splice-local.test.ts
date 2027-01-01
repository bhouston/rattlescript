import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test('a local copy can only shrink after a deletion', async () => {
  await expectProofPair({
    source: `/** @requires Number.isSafeInteger(index)
 * @ensures target: result.length <= list.length */
export function subject(index: number, list: readonly number[]): number[] {
  const result = list.slice();
  result.splice(index, 1);
  return result;
}`,
    property: 'result.length <= list.length',
    replacement: 'result.length === list.length',
    witness: {},
  });
});

test('the removed slice is independent of subsequent writes', async () => {
  await expectProofPair({
    source: `/** @ensures target: result === 2n */
export function subject(): bigint {
  const copy = [1n, 2n, 3n];
  const item = copy.splice(-2, 1);
  copy[1] = 5n;
  return item[0];
}`,
    property: 'result === 2n',
    replacement: 'result === 5n',
    witness: {},
  });
});
