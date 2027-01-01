import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test('map preserves length when the callback ignores its inputs', async () => {
  await expectProofPair({
    source: `/** @ensures target: result.length === names.length */
export const subject = (names: string[]) => names.map(() => "..");`,
    property: 'result.length === names.length',
    replacement: 'result.length !== names.length',
    witness: {},
  });
});

test('an integer bounded by array length is safe to index', async () => {
  await expectProofPair({
    source: `/**
 * @requires Number.isInteger(index) && 0 <= index && index < values.length
 * @ensures target: Object.is(result, values[index])
 */
export function subject(values:readonly number[],index:number):number { return values[index]; }`,
    property: 'Object.is(result, values[index])',
    replacement: '!Object.is(result, values[index])',
    witness: {},
  });
});
