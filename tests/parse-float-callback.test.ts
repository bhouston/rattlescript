import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';
test.each(['parseFloat', 'Number.parseFloat'])('every with %s', async (parse) => {
  await expectProofPair({
    source: `/** @ensures target: implies(parts.length === 0, result) */
export function subject(parts:readonly string[]):boolean{return parts.every(part=>${parse}(part)===0);}`,
    property: 'implies(parts.length === 0, result)',
    replacement: 'implies(parts.length === 0, !result)',
    witness: {},
  });
});
test('different strings can give different numbers in the same map', async () => {
  await expectProofPair({
    source: `/** @requires parts.length === 2 && parts[0] === "0" && parts[1] === "1"
 * @ensures target: result.length === 2 */
export function subject(parts:string[]):number[]{return parts.map(part=>parseFloat(part));}`,
    property: 'result.length === 2',
    replacement: 'Object.is(result[0],result[1])',
    witness: {},
  });
});
