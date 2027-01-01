import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test('the upper and lower fields of two bytes join by addition', async () => {
  const property = 'result === (high % 16) * 16 + Math.floor(low / 16)';
  await expectProofPair({
    source: `/**
 * @numeric int
 * @requires 0 <= high && high <= 255 && 0 <= low && low <= 255
 * @ensures target: ${property}
 */
export function subject(high: number, low: number): number {
  return ((high & 0x0f) << 4) | ((low & 0xf0) >> 4);
}`,
    property,
    replacement: 'high !== 33 || low !== 255 || result !== 31',
    witness: { high: '33', low: '255' },
  });
});

test('a contiguous mask reads negative values as two’s complement', async () => {
  const property = 'result === 0x7fff0000';
  await expectProofPair({
    source: `/** @numeric int
 * @requires x === -1
 * @ensures target: ${property} */
export function subject(x: number): number { return x & 0x7fff0000; }`,
    property,
    replacement: 'result === -65536',
    witness: { x: '-1' },
  });
});
