import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test('a tuple result holds the fields of a possibly absent record', async () => {
  await expectProofPair({
    name: 'next',
    property: 'result[1] !== undefined && result[1].type === type',
    replacement: 'result[1] === undefined',
    witness: {},
    source: `interface Accept {type:string}
    /** @ensures target: result[1] !== undefined && result[1].type === type */
export const next = (i: number, type: string): [number, Accept | undefined] => [i + 1, { type }];`,
  });
});
