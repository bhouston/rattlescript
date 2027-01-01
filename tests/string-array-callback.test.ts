import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';
test('trim a split field in a callback', async () => {
  await expectProofPair({
    source: `/** @ensures target: implies(field === '', result === false) */
export function subject(field:string):boolean{
const terms=field.split(',');
return terms.some(term=>term.trim()==='*');
}`,
    property: "implies(field === '', result === false)",
    replacement: "implies(field === '', result === true)",
    witness: { field: '""' },
  });
});
test('bind two parts in a callback', async () => {
  await expectProofPair({
    source: `/** @ensures target: implies(terms.length === 0,result === false) */
export function subject(terms:readonly string[]):boolean{
return terms.some(term=>{
const [range,step]=term.split('/');
return range!=='' && step!==undefined;
});
}`,
    property: 'implies(terms.length === 0,result === false)',
    replacement: 'implies(terms.length === 0,result === true)',
    witness: {},
  });
});
