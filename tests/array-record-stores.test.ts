import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';
test('a fresh record replaces only the indexed element', async () => {
  await expectProofPair({
    source: `export interface Entry {size:number}
 /** @requires entries.length > 0
 * @ensures target: entries.length === old(entries.length) && entries[0].size === 0 */
 export function subject(entries:Entry[]):void {entries[0]={size:0};}`,
    property: 'entries.length === old(entries.length) && entries[0].size === 0',
    replacement: 'entries[0].size === 1',
    witness: {},
  });
});
