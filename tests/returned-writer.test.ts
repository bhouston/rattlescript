import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test('a writer returns the input reference with its updated fields', async () => {
  await expectProofPair({
    source: `type Counter = { count: number };
/** @ensures target: state.count === 0
 * @ensures Object.is(result, state) && result.count === 0 */
export function subject(state: Counter): Counter {
  state.count = 0;
  return state;
}`,
    property: 'state.count === 0',
    replacement: 'state.count === 1',
    witness: {},
  });
});

test('a caller can mutate the returned parameter through a second name', async () => {
  await expectProofPair({
    source: `type Counter = { count: bigint };
/** @ensures state.count === 0n */
function reset(state: Counter): Counter {
  state.count = 0n;
  return state;
}
/** @requires state.count === 3n
 * @ensures target: state.count === 1n */
export function subject(state: Counter): void {
  const alias = reset(state);
  alias.count += 1n;
}`,
    property: 'state.count === 1n',
    replacement: 'state.count === 0n',
    witness: { 'state.count': '3' },
  });
});
