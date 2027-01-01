import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';
test('push an object returned from a call', async () => {
  await expectProofPair({
    source: `type Box={readonly width:number;readonly cells:readonly string[]}
 /** @ensures result.width === 1 */
 export function blank():Box{return {width:1,cells:[' ']};}
 /** @ensures target: result.length === 1 && result[0].width === 1 */
 export function subject():Box[]{const boxes:Box[]=[];boxes.push(blank());return boxes;}`,
    property: 'result.length === 1 && result[0].width === 1',
    replacement: 'result.length === 0',
    witness: {},
  });
});
test('read a record literal from a singleton array', async () => {
  await expectProofPair({
    source: `type Box={readonly width:number;readonly lines:readonly string[]}
 /** @ensures target: result.width === 1 */
 export function subject(line:string):Box{const boxes=[{width:1,lines:[line]}];return boxes[0]!;}`,
    property: 'result.width === 1',
    replacement: 'result.width === 0',
    witness: {},
  });
});
