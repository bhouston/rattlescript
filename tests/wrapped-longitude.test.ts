import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test('rounding a wrapped longitude stays within the inclusive endpoints', async () => {
  const property = '-180 <= result && result <= 180';
  await expectProofPair({
    source: `/** @requires -540 <= lon && lon <= 540
 * @ensures target: ${property} */
export function subject(lon: number): number {
  const wrapped = ((((lon + 180) % 360) + 360) % 360) - 180;
  return Math.round(wrapped * 10000) / 10000;
}`,
    property,
    replacement: 'lon !== 180 || -180 < result',
    witness: { lon: '180' },
  });
});

test('a negative dividend can move the rounded shift below the interval', async () => {
  const property = 'result >= -540';
  await expectProofPair({
    source: `/** @requires lon === -1
 * @ensures target: ${property} */
export function subject(lon: number): number {
  return Math.round(((lon % 360) - 180) * 10000) / 10000;
}`,
    property,
    replacement: 'result >= -180',
    witness: { lon: '-1' },
  });
});
