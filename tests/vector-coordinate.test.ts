import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test('a normalized coordinate stays close to the unit interval', async () => {
  await expectProofPair({
    source: `/** @requires Math.abs(x) <= 1000 && Math.abs(y) <= 1000 && Math.abs(z) <= 1000
 * @requires Math.abs(x) >= 0.000001
 * @ensures target: Math.abs(result) <= 1.001 */
export function subject(x:number,y:number,z:number): number {
  const len = 1 / Math.sqrt(x * x + y * y + z * z);
  return x * len;
}`,
    property: 'Math.abs(result) <= 1.001',
    replacement: 'x !== 1 || y !== 0 || z !== 0 || result < 1',
    witness: { x: '1', y: '0', z: '0' },
  });
});

test('a nonzero length permits division by the length', async () => {
  await expectProofPair({
    source: `/** @requires Math.abs(x) <= 1 && Math.abs(y) <= 1 && Math.abs(z) <= 1 && 0 <= w && w <= 1
 * @ensures target: !Number.isNaN(result) */
export function subject(x:number,y:number,z:number,w:number):number {
  const r = Math.sqrt(x * x + y * y + z * z);
  /** @assert 0 <= r && r <= 2 */
  return r > 0 ? Math.atan2(r, w) / r : 0;
}`,
    property: '!Number.isNaN(result)',
    replacement: 'x !== 0 || y !== 0 || z !== 0 || result > 0',
    witness: { x: '0', y: '0', z: '0' },
  });
});
