import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test.each([
  ['angles.map(angle => angle)', 'out[0]'],
  ['angles.slice()', 'out[0]!'],
])('compound addition on %s', async (copy, target) => {
  await expectProofPair({
    source: `/** @ensures target: result.length === angles.length */
export function subject(angles: number[]): number[] {
  const out = ${copy};
  if (out.length > 0) ${target} += 360;
  return out;
}`,
    property: 'result.length === angles.length',
    replacement: 'result.length !== angles.length',
    witness: {},
  });
});

test('compound addition uses the previous value at that index', async () => {
  await expectProofPair({
    source: `/** @ensures target: result === 7n */
export function subject(): bigint {
  const out = [2n, 5n];
  out[1] += out[0];
  return out[1];
}`,
    property: 'result === 7n',
    replacement: 'result === 5n',
    witness: {},
  });
});
