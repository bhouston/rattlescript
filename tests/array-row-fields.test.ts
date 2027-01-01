import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';
const shape = 'interface Profile {angles:number[];values:number[][];}';
test('compare matrix and vector lengths on an input record', async () => {
  await expectProofPair({
    source: `${shape}
/** @ensures target: profile.values.length === profile.angles.length */
export function subject(profile:Profile):void{
if(profile.values.length!==profile.angles.length)throw new Error('lengths');
}`,
    property: 'profile.values.length === profile.angles.length',
    replacement: 'profile.values.length !== profile.angles.length',
    witness: {},
  });
});
test('check row lengths through some', async () => {
  await expectProofPair({
    source: `${shape}
/** @ensures angles.length > 0 */
function checkAngles(angles:number[]):void{if(!angles.length)throw new Error('empty');}
/** @ensures target: profile.angles.length > 0 */
export function subject(profile:Profile):void{
checkAngles(profile.angles);
if(profile.values.some(row=>row.length!==profile.angles.length))throw new Error('bad row');
}`,
    property: 'profile.angles.length > 0',
    replacement: 'profile.angles.length === 0',
    witness: {},
  });
});
