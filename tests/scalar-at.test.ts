import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test('at reads relative to the end of an array field', async () => {
  await expectProofPair({
    source: `interface Tilt { factors:number[] }
/** @requires tilt.factors.length > 0
 * @ensures target: Object.is(result, tilt.factors[tilt.factors.length - 1]) */
export function subject(tilt:Tilt):number { return tilt.factors.at(-1)!; }`,
    property: 'Object.is(result, tilt.factors[tilt.factors.length - 1])',
    replacement: '!Object.is(result, tilt.factors[tilt.factors.length - 1])',
    witness: {},
  });
});
test('out of range at returns undefined', async () => {
  await expectProofPair({
    source: `/** @ensures target: result === undefined */
export function subject(xs:readonly number[]):number|undefined {return xs.at(xs.length);}`,
    property: 'result === undefined',
    replacement: 'result !== undefined',
    witness: {},
  });
});
