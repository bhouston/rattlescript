import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';
test('a matching line requires an outer record', async () => {
  await expectProofPair({
    source: `type Label = {readonly id:string;readonly lines:readonly string[]}
 /** @ensures target: !result || labels.length > 0 */
 export function subject(labels:readonly Label[],text:string):boolean{return labels.some(label=>label.lines.some(line=>line===text));}`,
    property: '!result || labels.length > 0',
    replacement: '!result',
    witness: {},
  });
});
