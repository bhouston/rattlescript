import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test('an unread optional ambient class with interface members needs no field assumptions', async () => {
  await expectProofPair({
    source: `declare global {
  interface XRFrame { readonly time: number }
  class XRFrame {}
}
/** @ensures target: Object.is(result, time) */
export function subject(time: number, frame?: XRFrame): number { return time; }`,
    property: 'Object.is(result, time)',
    replacement: '!Object.is(result, time)',
    witness: {},
  });
});
