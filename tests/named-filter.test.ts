import { test, expect } from 'vitest';
import { expectProofPair } from './proof-pair.js';
test('filter with a named unary predicate', async () => {
  await expectProofPair({
    source: `/** @ensures result === (x > 0) */
function positive(x:number):boolean{return x>0;}
/** @ensures result <= xs.length
 * @ensures target: implies(xs.length===1 && xs[0]===1,result===1) */
export function subject(xs:number[]):number{return xs.filter(positive).length;}`,
    property: 'implies(xs.length===1 && xs[0]===1,result===1)',
    replacement: 'implies(xs.length===1 && xs[0]===1,result===0)',
    witness: {},
  });
});

import { checker } from './adversarial-helpers.js';
const check = checker('vs-named-filter-');
test('a predicate precondition cannot be bypassed', async () => {
  const report = await check(
    `/** @requires x>0 */
function positive(x:number):boolean{return x>0;}
export function subject(xs:number[]):number{return xs.filter(positive).length;}`,
    {},
    'ts',
  );
  expect(report.diagnostics.map((d) => d.message)).toContainEqual(expect.stringContaining('Expected filter'));
});
