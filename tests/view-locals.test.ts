import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test('a let keeps the selected view length', async () => {
  await expectProofPair({
    source: `/** @ensures target: result === a.length || result === b.length */
    export function subject(a: Uint8Array, b: Uint8Array): number {
      let best=a;
      if (b.length>a.length) best=b;
      return best.length;
    }`,
    property: 'result === a.length || result === b.length',
    replacement: 'result === a.length',
    witness: {},
  });
});

test('a reassigned local writes through its new view', async () => {
  await expectProofPair({
    source: `/** @requires b.length > 0
      * @ensures target: b[0] === 1 */
    export function subject(a: Uint8Array, b: Uint8Array): void {
      let current=a;
      current=b;
      current[0]=1;
    }`,
    property: 'b[0] === 1',
    replacement: 'b[0] === 0',
    witness: {},
  });
});
