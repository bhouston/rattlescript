import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';
test('flat normalizes a string or a list for includes', async () => {
  await expectProofPair({
    source: `/** @ensures array: implies(Array.isArray(names) && names.length===0,!result)
 * @ensures target: implies(names === name,result) */
export const subject = (names: string | string[], name: string): boolean => [names].flat().includes(name)`,
    property: 'implies(names === name,result)',
    replacement: 'implies(names === name,!result)',
    witness: {},
  });
});
