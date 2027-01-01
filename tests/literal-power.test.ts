import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test.each(['10 ** -3', '10 ** 24'])('a positive power of ten, %s', async (expr) => {
  await expectProofPair({
    source: `/** @ensures target: result > 0 */
export function subject(): number {return ${expr};}`,
    property: 'result > 0',
    replacement: 'result <= 0',
    witness: {},
  });
});

test('rounding zero with arbitrary precision', async () => {
  await expectProofPair({
    source: `/** @ensures target: implies(value === 0, result === 0) */
export function subject(value: number, places: number = 4): number {
const factor = 10 ** places;
return value === 0 ? 0 : Math.round(value * factor) / factor;
}`,
    property: 'implies(value === 0, result === 0)',
    replacement: 'value !== 0 || result > 0',
    witness: { value: '0' },
  });
});

test.each(['27.13 ** x', 'x * 27.13 ** inverse'])('a fractional base in %s', async (expr) => {
  await expectProofPair({
    source: `const inverse = 1 / 0.42;
/** @requires 0 <= x && x <= 100
 * @ensures target: result >= 0 */
export function subject(x:number): number {return ${expr};}`,
    property: 'result >= 0',
    replacement: 'x !== 0 || result < 0',
    witness: { x: '0' },
  });
});
