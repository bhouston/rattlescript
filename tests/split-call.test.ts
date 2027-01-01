import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';
test('pass the result of split straight to a checked function', async () => {
  await expectProofPair({
    source: `/** @ensures result === values.length */
function count(values:readonly string[]):number{return values.length;}
/** @ensures result >= 0
 * @ensures target: implies(text === "", result === 1) */
export function subject(text:string):number{return count(text.split(" "));}`,
    property: 'implies(text === "", result === 1)',
    replacement: 'implies(text === "", result === 0)',
    witness: { text: '""' },
  });
});
