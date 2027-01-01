import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test('pop shortens a nonempty parameter and leaves an empty one alone', async () => {
  await expectProofPair({
    source: `/** @ensures target: stack.length === (old(stack.length) > 0 ? old(stack.length) - 1 : 0) */
export const subject = (stack: string[]): void => { stack.pop(); }`,
    property: 'stack.length === (old(stack.length) > 0 ? old(stack.length) - 1 : 0)',
    replacement: 'stack.length === old(stack.length) - 1',
    witness: {},
  });
});

test('aliases see pop and the next push overwrites the removed cell', async () => {
  await expectProofPair({
    source: `/** @requires a === b && a.length === 2
 * @ensures target: b.length === 2 && b[0] === old(b[0]) && b[1] === 5n */
export function subject(a: bigint[], b: bigint[]): void { a.pop(); b.push(5n); }`,
    property: 'b.length === 2 && b[0] === old(b[0]) && b[1] === 5n',
    replacement: 'b.length === 3',
    witness: {},
  });
});
