import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test('a returned list counts its views, including repeated references', async () => {
  await expectProofPair({
    source: `/** @ensures target: result.length === 2 */
   export function subject(bytes:Uint8Array):Uint8Array[]{ return [bytes,bytes]; }`,
    property: 'result.length === 2',
    replacement: 'result.length === 1',
    witness: {},
  });
});

test('the selected allocation determines the length of a view result', async () => {
  await expectProofPair({
    source: `/** @ensures target: result.length === (size > 65535 ? 6 : 4) */
   export function subject(size:number):Uint16Array|Uint32Array {
     return size>65535?new Uint32Array(6):new Uint16Array(4);
   }`,
    property: 'result.length === (size > 65535 ? 6 : 4)',
    replacement: 'result.length === 6',
    witness: {},
  });
});
