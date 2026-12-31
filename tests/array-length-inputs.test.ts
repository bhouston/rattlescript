import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test.each(['readonly (string | number)[]', 'ReadonlyArray<{ value: unknown }>', 'number[] | { x:number; y:number }[]'])(
  'read only the length of %s',
  async (type) => {
    await expectProofPair({
      source: `/** @ensures target: result === (xs.length === 0) */
      export function subject(xs:${type}):boolean { return xs.length === 0; }`,
      property: 'result === (xs.length === 0)',
      replacement: 'result !== (xs.length === 0)',
      witness: {},
    });
  },
);
