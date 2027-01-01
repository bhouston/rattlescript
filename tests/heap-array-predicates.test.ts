import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test('every in a precondition can constrain an element of a changed array', async () => {
  await expectProofPair({
    source: `/** @requires parents.length > 0 && parents.every((parent) => parent >= 0)
 * @ensures target: parents[0] === 0 && old(parents[0]) >= 0 */
export const subject = (parents: number[]) => { parents[0] = 0; };`,
    property: 'parents[0] === 0 && old(parents[0]) >= 0',
    replacement: 'parents[0] === 0 && old(parents[0]) > 0',
    witness: {},
  });
});

test('some reads the updated contents through aliases', async () => {
  await expectProofPair({
    source: `/** @requires a === b && a.length === 1
 * @ensures target: b.some((x,i) => i === 0 && x === 5n) */
export function subject(a: bigint[], b: bigint[]): void { a[0] = 5n; }`,
    property: 'b.some((x,i) => i === 0 && x === 5n)',
    replacement: 'b.some(x => x === 1n)',
    witness: {},
  });
});

test('different positions and arrays can have different values in quantified reads', async () => {
  await expectProofPair({
    source: `/** @requires a.length === 2 && b.length === 2
 * @requires a[0] === 'left' && a.every((s,i) => i === 0 || s === 'right')
 * @requires b.every(s => s === 'other')
 * @ensures target: old(a[1]) === 'right' && b[0] === 'other' */
export function subject(a: string[], b: string[]): void { a[1] = 'new'; }`,
    property: "old(a[1]) === 'right' && b[0] === 'other'",
    replacement: "old(a[1]) === 'left'",
    witness: {},
  });
});
