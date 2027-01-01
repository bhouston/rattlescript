import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test('ArrayBuffer.isView is stable for an unknown value and can be true', async () => {
  await expectProofPair({
    source: `/** @ensures target: result === ArrayBuffer.isView(value) */
    export function subject(value: unknown): boolean {return ArrayBuffer.isView(value);}`,
    property: 'result === ArrayBuffer.isView(value)',
    replacement: '!result',
    witness: {},
  });
});

test('ArrayBuffer.isView is false for primitives', async () => {
  await expectProofPair({
    source: `/** @ensures target: !result */
    export function subject(value: string): boolean {return ArrayBuffer.isView(value);}`,
    property: '!result',
    replacement: 'result',
    witness: {},
  });
});
