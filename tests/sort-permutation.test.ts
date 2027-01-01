import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';
test.each([
  ['string', '(a,b)=>a<b?-1:a>b?1:0'],
  ['bigint', '(a,b)=>a<b?-1:a>b?1:0'],
  ['number', '(a,b)=>{const x=Number.isNaN(a)?-Infinity:a;const y=Number.isNaN(b)?-Infinity:b;return x-y;}'],
])('permutation for %s', async (type, comparator) => {
  await expectProofPair({
    source: `/** @ensures target: result.length === values.length */
export function subject(values:readonly ${type}[]):${type}[]{return values.slice().sort(${comparator});}`,
    property: 'result.length === values.length',
    replacement: 'result.length > values.length',
    witness: {},
  });
});
test('pure comparator', async () => {
  await expectProofPair({
    source: `/** @pure compare
 * @ensures target: result === values.length */
export function subject(values:readonly string[], compare:(a:string,b:string)=>number):number{const sorted=values.slice().sort(compare);return sorted.length;}`,
    property: 'result === values.length',
    replacement: 'result > values.length',
    witness: {},
  });
});
