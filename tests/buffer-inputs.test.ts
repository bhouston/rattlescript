import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test.each([
  ['data: ArrayBuffer | Uint8Array', 'data instanceof Uint8Array', 'result === (data instanceof Uint8Array)', 'result'],
  ['buffer: ArrayBufferLike', 'buffer.byteLength === 0', 'result === (buffer.byteLength === 0)', '!result'],
  [
    'a:ArrayBuffer,b:ArrayBuffer',
    'a === b',
    'implies(result,a.byteLength === b.byteLength)',
    'implies(a.byteLength === b.byteLength,result)',
  ],
])('buffer input %s', async (params, body, property, replacement) => {
  await expectProofPair({
    source: `/** @ensures target: ${property} */
    export const subject=(${params}):boolean=>${body};`,
    property,
    replacement,
    witness: {},
  });
});

test('a checked call keeps the identity of a buffer', async () => {
  await expectProofPair({
    source: `/** @ensures result === (a === b) */
    function same(a:ArrayBuffer,b:ArrayBuffer):boolean{return a===b;}
    /** @ensures target: result */
    export function subject(b:ArrayBuffer):boolean{return same(b,b);}`,
    property: 'result',
    replacement: '!result',
    witness: {},
  });
});
