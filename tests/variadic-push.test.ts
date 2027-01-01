import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test('push evaluates arguments before updating the shared length', async () => {
  await expectProofPair({
    source: `/** @requires a === b && a.length === 1
 * @ensures target: b.length === 3 && b[1] === 9 && b[2] === 1 */
export function subject(a: number[], b: number[]): void { a.push(9, b.length); }`,
    property: 'b.length === 3 && b[1] === 9 && b[2] === 1',
    replacement: 'b[2] === 2',
    witness: {},
  });
});
