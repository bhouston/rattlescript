import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test.each([
  ['||', 'boolean', 'boolean'],
  ['&&', 'boolean', 'boolean'],
  ['??', 'string | null', 'string'],
])('checks %s= on an initialized local', async (op, input, output) => {
  const property = `result === (first ${op} second)`;
  await expectProofPair({
    source: `/** @ensures target: ${property} */
export function subject(first: ${input}, second: ${output}): ${output} {
  let found = first;
  found ${op}= second;
  return found;
}`,
    property,
    replacement: 'result === first',
    witness: {},
  });
});

test('only calls the right operand when storing it', async () => {
  await expectProofPair({
    source: `/** @requires !flag
 * @ensures result */
function fallback(flag: boolean): boolean { return true; }
/** @ensures target: result */
export function subject(first: boolean): boolean {
  let found = first;
  found ||= fallback(first);
  return found;
}`,
    property: 'result',
    replacement: 'result === first',
    witness: { first: 'false' },
  });
});
