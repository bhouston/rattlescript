import { expect, test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test('a failed match skips a capture read', async () => {
  await expectProofPair({
    source: `/** @ensures target: text !== '' || result === '' */
export function subject(text:string):string {
 const match = /^([a-z]+):/.exec(text);
 return (match && match[1].toLowerCase()) || '';
}`,
    property: "text !== '' || result === ''",
    replacement: "text !== '' || result !== ''",
    witness: { text: expect.any(String) },
  });
});
test('a match can yield empty text and still need the fallback', async () => {
  await expectProofPair({
    source: `/** @ensures target: result === 'none' */
export function subject(text:string):string {
 const match = /^a/.exec(text);
 return (match && '') || 'none';
}`,
    property: "result === 'none'",
    replacement: "result !== 'none'",
    witness: { text: expect.any(String) },
  });
});
