import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test.each(['number', 'string'])('check both branches of a %s-or-array result', async (type) => {
  const empty = type === 'number' ? '0' : "''";
  const property = `a.length !== 0 || result === ${empty}`;
  await expectProofPair({
    source: `/** @ensures target: ${property} */
    export function subject(a: number[]): ${type} | number[] {
      return a.length === 0 ? ${empty} : a;
    }`,
    property,
    replacement: `result !== ${empty}`,
    witness: {},
  });
});
