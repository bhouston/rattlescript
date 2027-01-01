import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test('a matrix write updates every alias of the row', async () => {
  await expectProofPair({
    source: `/** @requires a.length === 2 && a[0].length === 2 && a[1].length === 2
 * @requires a[0] === a[1]
 * @ensures target: result === a && result.length === 2 && result[1][0] === 0 */
export function subject(a: number[][]): number[][] {
  a[0][0] = 0;
  return a;
}`,
    property: 'result === a && result.length === 2 && result[1][0] === 0',
    replacement: 'result[1][0] === 1',
    witness: {},
  });
});

test('a matrix row and a changed vector can be one array', async () => {
  await expectProofPair({
    source: `/** @requires a.length === 1 && a[0].length === 1 && b.length === 1
 * @ensures target: result.length === 1 && Object.is(result[0], old(b[0]) / old(a[0][0])) */
export function subject(a: number[][], b: number[]): number[] {
  b[0] = b[0] / a[0][0];
  return b;
}`,
    property: 'result.length === 1 && Object.is(result[0], old(b[0]) / old(a[0][0]))',
    replacement: 'result.length === 0',
    witness: {},
  });
});
