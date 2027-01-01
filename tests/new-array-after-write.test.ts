import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test('return the positions of edits to an array parameter', async () => {
  await expectProofPair({
    source: `/** @ensures array.length === old(array.length)
 * @ensures target: result.length <= array.length */
export function subject(array: string[], placeholder: string): number[] {
  const result: number[] = [];
  /** @invariant 0 <= index && index <= array.length && result.length <= index */
  for (let index = 0; index < array.length; index++) {
    if (array[index] === placeholder) {
      array[index] = '__placeholder__';
      result.push(index);
    }
  }
  return result;
}`,
    property: 'result.length <= array.length',
    replacement: 'result.length < array.length',
    witness: {},
  });
});

test('a returned empty literal is distinct from the unmodified empty input', async () => {
  await expectProofPair({
    source: `/** @ensures result.length === old(array.length)
 * @ensures target: (result === array) === (array.length > 0) */
export function subject(array: number[], value: number): number[] {
  if (!array.length) return [];
  array[0] = value;
  return array;
}`,
    property: '(result === array) === (array.length > 0)',
    replacement: 'result === array',
    witness: {},
  });
});
