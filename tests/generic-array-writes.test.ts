import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test('a generic writer stores exactly the supplied value', async () => {
  await expectProofPair({
    source: `/** @requires values.length > 0
 * @ensures target: Object.is(values[0], value) */
export function subject<T>(values: T[], value: T): void { values[0] = value; }`,
    property: 'Object.is(values[0], value)',
    replacement: '!Object.is(values[0], value)',
    witness: {},
  });
});
