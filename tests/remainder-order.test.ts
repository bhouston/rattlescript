import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test('rounding a nonnegative safe integer down to a multiple cannot increase it', async () => {
  const property = 'implies(Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff, result <= value)';
  await expectProofPair({
    source: `/** @ensures target: ${property} */
export function subject(value: number) { return value - (value % 512); }`,
    property,
    replacement: 'implies(value === 512, result < value)',
    witness: { value: '512' },
  });
});
test('subtracting the remainder of a negative dividend moves it toward zero', async () => {
  const property = 'implies(Number.isFinite(x) && x < 0 && d > 0, result >= x && result <= 0)';
  await expectProofPair({
    source: `/** @ensures target: ${property} */
export function subject(x: number, d: number) { return x - (x % d); }`,
    property,
    replacement: 'implies(x === -1 && d === 0, result >= x)',
    witness: { x: '-1' },
  });
});
