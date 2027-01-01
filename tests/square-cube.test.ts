import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test('a square within the unit interval leaves a nonnegative rest', async () => {
  await expectProofPair({
    source: `/** @requires 0 <= x && x <= 0.92
 * @ensures target: result >= 0 */
export function subject(x: number): number {return 1 - x ** 2;}`,
    property: 'result >= 0',
    replacement: 'x !== 0 || result < 1',
    witness: { x: '0' },
  });
});
test('the cubic easing curve goes through the origin', async () => {
  await expectProofPair({
    source: `/** @requires 0 <= t && t <= 1
 * @ensures target: t !== 0 || result === 0 */
export function subject(t: number): number {return t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2;}`,
    property: 't !== 0 || result === 0',
    replacement: 't !== 0 || result > 0',
    witness: { t: '0' },
  });
});
test('cubing preserves negative zero', async () => {
  await expectProofPair({
    source: `/** @requires Object.is(x,-0)
 * @ensures target: Object.is(result,-0) */
export function subject(x: number): number {return x ** 3;}`,
    property: 'Object.is(result,-0)',
    replacement: 'Object.is(result,0)',
    witness: { x: '-0' },
  });
});
