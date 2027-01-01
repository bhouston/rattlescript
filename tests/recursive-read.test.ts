import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test('a nullable parent can be read to a fixed depth', async () => {
  await expectProofPair({
    source: `interface Item { readonly id: number; readonly parent: Item | null }
/** @ensures target: item.parent !== null || result === -1 */
export function subject(item: Item): number {
  return item.parent === null ? -1 : item.parent.id;
}`,
    property: 'item.parent !== null || result === -1',
    replacement: 'item.parent !== null || result !== -1',
    witness: {},
  });
});

test('a parent and its child can have different identifiers', async () => {
  await expectProofPair({
    source: `interface Item { readonly id: number; readonly parent: Item | null }
/** @ensures target: item.parent === null || Object.is(result, item.parent.id) */
export function subject(item: Item): number {
  return item.parent === null ? -1 : item.parent.id;
}`,
    property: 'item.parent === null || Object.is(result, item.parent.id)',
    replacement: 'item.parent === null || Object.is(result, item.id)',
    witness: {},
  });
});
