import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test('the actual key chooses the rounding direction', async () => {
  await expectProofPair({
    source: `/** @requires value === 1.25
 * @ensures target: result === (type === 'floor' ? 1 : 2) */
export function subject(type:'floor'|'ceil', value:number):number {return Math[type](value);}`,
    property: "result === (type === 'floor' ? 1 : 2)",
    replacement: 'result === 1',
    witness: { type: '"ceil"' },
  });
});
