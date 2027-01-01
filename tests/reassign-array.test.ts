import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test('filter can replace an array returned by a checked function', async () => {
  await expectProofPair({
    source: `/** @ensures result.length === 2 */
function all(): readonly string[] { return ['a', 'b']; }
/** @ensures target: result.length <= 2 */
export function subject(short: boolean): readonly string[] {
  let names = all();
  if (short) names = names.filter((name) => name === 'a');
  return names;
}`,
    property: 'result.length <= 2',
    replacement: 'result.length < 2',
    witness: {},
  });
});

test('reassigning a local does not change its earlier alias', async () => {
  await expectProofPair({
    source: `/** @ensures target: result === 3 */
export function subject(): number {
  let names = ['a','b'];
  const original = names;
  names = names.slice(1);
  return original.length + names.length;
}`,
    property: 'result === 3',
    replacement: 'result === 2',
    witness: {},
  });
});
