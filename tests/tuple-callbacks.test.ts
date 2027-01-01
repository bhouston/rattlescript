import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test('only the length of a callback array is used', async () => {
  await expectProofPair({
    property: 'result === (rules.length === 0)',
    replacement: 'result !== (rules.length === 0)',
    witness: {},
    source: `/** @ensures target: result === (rules.length === 0) */
export const subject = (rules: ((path:string)=>boolean)[]): boolean => rules.length === 0;`,
  });
});
test('an inline callback occupies a tuple slot without changing the other result', async () => {
  await expectProofPair({
    property: 'result[0] === false',
    replacement: 'result[0] === true',
    witness: {},
    source: `/** @ensures target: result[0] === false */
export const subject = (): [boolean, () => void] => [false,()=>{}];`,
  });
});
