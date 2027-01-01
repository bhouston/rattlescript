import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test('near cancellation a square root bounds the difference', async () => {
  await expectProofPair({
    source: `const K1 = 0.206;
const K2 = 0.03;
const K3 = (1 + K1) / (1 + K2);
/** @requires 0 <= x && x <= 1
 * @ensures target: result >= 0 */
export function subject(x:number): number {
 return 0.5 * (K3 * x - K1 + Math.sqrt((K3 * x - K1) * (K3 * x - K1) + 4 * K2 * K3 * x));
}`,
    property: 'result >= 0',
    replacement: 'x !== 0 || result > 0',
    witness: { x: '0' },
  });
});

test('smaller differences can still lose their square to underflow', async () => {
  await expectProofPair({
    source: `/** @requires x === 1e-200
 * @ensures target: result === 0 */
export function subject(x:number): number {
 const d = x - 2e-200;
 return Math.sqrt(d * d);
}`,
    property: 'result === 0',
    replacement: 'result >= Math.abs(x - 2e-200)',
    witness: {},
  });
});
