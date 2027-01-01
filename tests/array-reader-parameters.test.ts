import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test('an array write can call a reader before storing its result', async () => {
  await expectProofPair({
    source: `/** @requires a.length === 1 && b.length === 1
 * @ensures Object.is(result, a[0] * b[0]) */
export function dot(a: readonly number[], b: readonly number[]): number {
  return a[0] * b[0];
}
/** @requires out.length === 1 && a.length === 1 && b.length === 1
 * @ensures target: Object.is(out[0], old(a[0]) * old(b[0])) */
export function subject(out: number[], a: readonly number[], b: readonly number[]): void {
  out[0] = dot(a, b);
}`,
    property: 'Object.is(out[0], old(a[0]) * old(b[0]))',
    replacement: 'Object.is(out[0], old(a[0]))',
    witness: {},
  });
});

test('a reader sees prior writes to an alias', async () => {
  await expectProofPair({
    source: `/** @requires values.length === 1
 * @ensures result === values[0] */
function read(values: readonly bigint[]): bigint { return values[0]; }
/** @requires a.length === 1 && a === b
 * @ensures target: result === 2n */
export function subject(a: bigint[], b: readonly bigint[]): bigint {
  a[0] = 2n;
  return read(b);
}`,
    property: 'result === 2n',
    replacement: 'result === 1n',
    witness: {},
  });
});
