import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';
test.each(['[9]', 'PREFIX'])('literal prefix %s in a typed array writer', async (arg) => {
  await expectProofPair({
    source: `const PREFIX:readonly number[]=Object.freeze([9]);
/** @ensures result === (a.length >= prefix.length && prefix.every((x, i) => a[i] === x)) */
function starts(a: Uint8Array, prefix: readonly number[]): boolean {
  return a.length >= prefix.length && prefix.every((x, i) => a[i] === x);
}
/** @ensures target: result.length === 4 */
export function subject(a: Uint8Array): Uint8Array {
  const out = new Uint8Array(4);
  if (starts(a, ${arg})) out[0] = 1;
  return out;
}`,
    property: 'result.length === 4',
    replacement: 'result.length === 3',
    witness: {},
  });
});

test.each(['[9]', 'PREFIX'])('read the actual element of %s', async (arg) => {
  await expectProofPair({
    source: `const PREFIX: readonly number[] = Object.freeze([9]);
/** @requires xs.length > 0
 * @ensures Object.is(result,xs[0]) */
function head(xs:readonly number[]):number{return xs[0];}
/** @ensures target: result === 9 */
export function subject():number{return head(${arg});}`,
    property: 'result === 9',
    replacement: 'result === 8',
    witness: {},
  });
});
