import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test('concat keeps the left and right arrays in order', async () => {
  await expectProofPair({
    source: `/**
 * @ensures result.length === a.length + b.length
 * @ensures implies(a.length > 0, Object.is(result[0], a[0]))
 * @ensures target: implies(b.length > 0, Object.is(result[a.length], b[0]))
 */
export function subject(a: readonly number[], b: readonly number[]): number[] { return a.concat(b); }`,
    property: 'implies(b.length > 0, Object.is(result[a.length], b[0]))',
    replacement: 'implies(b.length > 0, !Object.is(result[a.length], b[0]))',
    witness: {},
  });
});
