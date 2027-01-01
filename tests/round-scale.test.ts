import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test('rounding to cents preserves whole inputs with a safe product', async () => {
  const property = 'implies(Number.isSafeInteger(value) && Math.abs(value) <= 1000000000, result === value)';
  await expectProofPair({
    source: `/** @ensures target: ${property} */
export function subject(value:number) { return Math.round(value * 100) / 100; }`,
    property,
    replacement: 'implies(value === 0.125, result === value)',
    witness: { value: '0.125' },
  });
});

test('a safe input can lose a unit when its scaled product is unsafe', async () => {
  await expectProofPair({
    source: `/** @requires value === 9007199254740985
 * @ensures target: result !== value
 */
export function subject(value:number) { return Math.round(100 * value) / 100; }`,
    property: 'result !== value',
    replacement: 'result === value',
    witness: { value: '9007199254740985' },
  });
});
