import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';
test('array identity implies equal length, but equal length does not imply identity', async () => {
  await expectProofPair({
    source: `/** @ensures target: !result || a.length === b.length */
export function subject(a:readonly number[],b:readonly number[]):boolean{return a===b;}`,
    property: '!result || a.length === b.length',
    replacement: 'result || a.length !== b.length',
    witness: {},
  });
});
test('array parameters may alias', async () => {
  await expectProofPair({
    source: `/** @ensures target: result || a.length === b.length */
export function subject(a:readonly number[],b:readonly number[]):boolean{return a!==b;}`,
    property: 'result || a.length === b.length',
    replacement: 'result',
    witness: {},
  });
});
