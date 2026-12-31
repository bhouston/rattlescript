import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';
test('a singleton or an array from a field', async () => {
  await expectProofPair({
    source: `type Input = { position: number | readonly number[] }
 /** @ensures target: implies(typeof a.position === 'number', result === 1) */
export function subject(a: Input): number {
  const position = typeof a.position === 'number' ? [a.position] : a.position
  return position.length
}`,
    property: "implies(typeof a.position === 'number', result === 1)",
    replacement: 'result === 1',
    witness: {},
  });
});
