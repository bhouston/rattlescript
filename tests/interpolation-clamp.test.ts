import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test('clamped cubic interpolation at its left endpoint for either sign of zero', async () => {
  const property = 'implies(x <= 0, result === left[1])';
  await expectProofPair({
    source: `type Point = readonly [number, number];
/** @requires left[0] === 0 && right[0] === 1 && Math.abs(left[1]) <= 100 && Math.abs(right[1]) <= 100 && Math.abs(m) <= 100 && Math.abs(n) <= 100
 * @ensures target: ${property} */
export function subject(x: number, left: Point, right: Point, m: number, n: number) {
  const width = right[0] - left[0];
  const u = Math.min(1, Math.max(0, (x - left[0]) / width));
  const square = u * u;
  const cube = square * u;
  return (2 * cube - 3 * square + 1) * left[1] +
    (cube - 2 * square + u) * width * m +
    (-2 * cube + 3 * square) * right[1] +
    (cube - square) * width * n;
}`,
    property,
    replacement:
      'implies(x === 1 && Object.is(left[0], 0) && left[1] === 1 && right[1] === 2 && m === 1 && n === 1, result === left[1])',
    witness: { x: '1' },
  });
});
