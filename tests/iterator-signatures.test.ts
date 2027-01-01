import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';
test('values creates an opaque iterator without consuming the input', async () => {
  await expectProofPair({
    source: `/** @ensures target: values.length >= 0 */
export function subject(values: readonly number[]): IteratorObject<number, undefined> {return values.values();}`,
    property: 'values.length >= 0',
    replacement: 'values.length > 0',
    witness: {},
  });
});
test('iterator rest has the number of arguments', async () => {
  await expectProofPair({
    source: `/** @ensures target: result === sources.length */
export function subject(...sources: Array<Iterator<number>>): number {return sources.length;}`,
    property: 'result === sources.length',
    replacement: 'result !== sources.length',
    witness: {},
  });
});
