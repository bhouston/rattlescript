import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test('a rounded angle keeps the exponent defined', async () => {
  await expectProofPair({
    source: `/** @requires Math.abs(a) <= 100 && Math.abs(b) <= 100
 * @ensures target: result >= 0 */
export function subject(a: number, b: number): number {
  const h = Math.atan2(b, a) - 4.6;
  const d = h - Math.round(h / (2 * Math.PI)) * 2 * Math.PI;
  return Math.exp(-0.5 * (d / 0.7) ** 2);
}`,
    property: 'result >= 0',
    replacement: 'a !== 1 || b !== 0 || result < 0',
    witness: { a: '1', b: '0' },
  });
});
