import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test('a method can omit an optional scalar on one return and supply it on another', async () => {
  await expectProofPair({
    source: `export class Track {
      private length = 0;
      /** @ensures implies(at === undefined, Object.is(result.offset, this.length))
       * @ensures target: (at === undefined) === (result.index === undefined) */
      private resolve(at?: number): {offset: number; index?: number} {
        if (at === undefined) return { offset: this.length };
        return { offset: at, index: 1 };
      }
    }`,
    property: '(at === undefined) === (result.index === undefined)',
    replacement: 'result.index !== undefined',
    name: 'Track.resolve',
    witness: { at: 'undefined' },
  });
});
