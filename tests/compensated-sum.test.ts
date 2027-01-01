import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test('taking a square root after compensated summation of scaled squares', async () => {
  await expectProofPair({
    source: `/**
 * @ensures target: Number.isNaN(result) || result >= 0
 */
export function subject(x: number, y: number, z: number): number {
  const ax = Math.abs(x);
  const ay = Math.abs(y);
  const az = Math.abs(z);
  if (ax === Infinity || ay === Infinity || az === Infinity) return Infinity;
  if (ax !== ax || ay !== ay || az !== az) return ax + ay + az;
  let max = ax > ay ? ax : ay;
  if (az > max) max = az;
  if (max === 0) return max;
  let sum = 0;
  let compensation = 0;
  let n = ax / max;
  let summand = n * n - compensation;
  let preliminary = sum + summand;
  compensation = preliminary - sum - summand;
  sum = preliminary;
  n = ay / max;
  summand = n * n - compensation;
  preliminary = sum + summand;
  compensation = preliminary - sum - summand;
  sum = preliminary;
  n = az / max;
  summand = n * n - compensation;
  preliminary = sum + summand;
  sum = preliminary;
  return Math.sqrt(sum) * max;
}
`,
    property: 'Number.isNaN(result) || result >= 0',
    replacement: 'x !== 0 || y !== 0 || z !== 0 || result > 0',
    witness: { x: '0', y: '0', z: '0' },
  });
});
