import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test('a negative half-integer takes the floor branch', async () => {
  await expectProofPair({
    source: `/** @ensures target: implies(a === -2.5, result === -3) */
export function subject(a: number) {
  return a % 0.5 === 0 ? Math.floor(a) : Math.round(a);
}`,
    property: 'implies(a === -2.5, result === -3)',
    replacement: 'implies(a === -2.5, result === -2)',
    witness: { a: '-2.5' },
  });
});

test.each([-Number.MAX_VALUE, -(2 ** 51), -2.75, 0.125])('remainder of %s by half', async (a) => {
  const rest = a % 0.5;
  const property = 'Object.is(result, ' + (Object.is(rest, -0) ? '-0' : rest) + ')';
  await expectProofPair({
    source: `/** @requires a === ${a}
 * @ensures target: ${property}
 */
export function subject(a: number) { return a % -0.5; }`,
    property,
    replacement: '!' + property,
    witness: { a: String(a) },
  });
});
