import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';
test('nullable union of array-like inputs exposes a numeric length', async () => {
  await expectProofPair({
    source: `/** @ensures target: implies(pairs === null,result === 0) */
export function subject(pairs: ArrayLike<number> | ArrayLike<string> | null): number { return pairs === null ? 0 : pairs.length; }`,
    property: 'implies(pairs === null,result === 0)',
    replacement: 'implies(pairs === null,result !== 0)',
    witness: {},
  });
});
test('missing numeric index remains possible', async () => {
  await expectProofPair({
    source: `/** @ensures target: result === undefined || typeof result === 'number' */
export function subject(values: ArrayLike<number>): number | undefined {return values[0];}`,
    property: "result === undefined || typeof result === 'number'",
    replacement: 'result !== undefined',
    witness: {},
  });
});
