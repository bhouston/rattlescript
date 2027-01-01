import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test('a right fold of bytes checks the integer invariant and keeps the empty result', async () => {
  await expectProofPair({
    name: 'pack',
    property: 'Number.isInteger(result)',
    replacement: 'result !== 0',
    witness: {},
    source: `/** @ensures target: Number.isInteger(result) */
export const pack = (bytes: Uint8Array) => bytes.reduceRight((word, byte) => (word << 8) | byte, 0);`,
  });
});
