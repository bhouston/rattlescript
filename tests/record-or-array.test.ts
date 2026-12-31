import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test('distinguish one record from an array by a runtime test', async () => {
  await expectProofPair({
    source: `interface Patch { readonly name: string }
    /** @ensures target: Array.isArray(patch) || result === 1 */
    export function subject(patch: Patch | readonly Patch[]): number {
      return Array.isArray(patch) ? patch.length : 1;
    }`,
    property: 'Array.isArray(patch) || result === 1',
    replacement: 'result === 1',
    witness: {},
  });
});
