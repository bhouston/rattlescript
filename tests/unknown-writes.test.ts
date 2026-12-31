import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test('a write to a record preserves the null test of an unknown parameter', async () => {
  await expectProofPair({
    source: `/** @modifies state.count
 * @ensures state.count === 1
 * @ensures target: result === (value === null) */
export function subject(value: unknown, state: { count: number }): boolean {
  state.count = 1;
  return value === null;
}`,
    property: 'result === (value === null)',
    replacement: '!result',
    witness: { value: 'null' },
  });
});
