import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';
test.each(['unknown[][]', 'readonly (readonly Node[])[]'])('size of %s', async (type) => {
  await expectProofPair({
    source: `interface Node { readonly y: number }
/** @ensures target: result === rows.length */
export function subject(rows:${type}): number {return rows.length;}`,
    property: 'result === rows.length',
    replacement: 'result > rows.length',
    witness: {},
  });
});
