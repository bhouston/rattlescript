import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';
test('sorting a spread copy of records keeps the length', async () => {
  await expectProofPair({
    source: `type Branch={readonly name:string;readonly order:number}
 /** @ensures target: result === branches.length */
 export function subject(branches:readonly Branch[]):number{const sorted=[...branches].sort((a,b)=>a.order-b.order);return sorted.length;}`,
    property: 'result === branches.length',
    replacement: 'result > branches.length',
    witness: {},
  });
});
