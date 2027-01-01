import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';
test('some checks each constant prefix', async () => {
  await expectProofPair({
    source: `const PREFIXES=['refs/a/','refs/b/'];
/** @ensures target: implies(text === '',result === false) */
export function subject(text:string):boolean{return PREFIXES.some(prefix=>text.startsWith(prefix));}`,
    property: "implies(text === '',result === false)",
    replacement: "implies(text === '',result === true)",
    witness: { text: '""' },
  });
});
test('every compares the fields selected by a constant list', async () => {
  await expectProofPair({
    source: `type Rank={first:number;second:number};
const KEYS: readonly (keyof Rank)[]=['first','second'];
/** @ensures target: implies(a.first <= b.first && a.second <= b.second, result === true) */
export function subject(a:Rank,b:Rank):boolean{return KEYS.every(key=>a[key]<=b[key]);}`,
    property: 'implies(a.first <= b.first && a.second <= b.second, result === true)',
    replacement: 'implies(a.first <= b.first && a.second <= b.second, result === false)',
    witness: {},
  });
});
