import { expect, test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test.each([
  ['-1 <= x && x <= 1', 'Math.acos(x)', '0 <= result && result <= Math.PI', 'x !== -1 || result < Math.PI', '-1'],
  ['-90 <= x && x <= 90', 'Math.cos((x * Math.PI) / 180)', 'result >= 0', 'x !== 0 || result < 1', '0'],
  ['1 <= x && x <= 1000', 'Math.floor(Math.log10(x))', '0 <= result && result <= 4', 'x !== 1 || result > 0', '1'],
])('checks the range of %s for %s', async (pre, expr, property, replacement, x) => {
  await expectProofPair({
    source: `/** @requires ${pre}
 * @ensures target: ${property} */
export function subject(x: number): number { return ${expr}; }`,
    property,
    replacement,
    witness: { x },
  });
});

test('the cosine can be zero in the model and the square root is still defined', async () => {
  await expectProofPair({
    source: `/** @requires -1.5707963 <= a && a <= 1.5707963 && 0 <= b && b <= 1
 * @ensures target: result >= 0 */
export function subject(a: number, b: number): number { return Math.sqrt(Math.cos(a) * b * b); }`,
    property: 'result >= 0',
    replacement: 'b !== 0 || result > 0',
    witness: { b: '0' },
  });
});

test('the host respects the boundary assumptions', () => {
  expect(Math.acos(-1)).toBe(Math.PI);
  for (const angle of [Math.PI / 2, -Math.PI / 2]) {
    expect(Math.cos(angle)).toBeGreaterThanOrEqual(0);
    expect(Math.cos(angle + Math.sign(angle) * Number.EPSILON)).toBeLessThan(0);
  }
  expect(Math.log10(1000)).toBeLessThan(4);
});
