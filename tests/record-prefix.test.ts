import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test.each([
  ['[first, ...rest]', '0', 'first', 'rest[0]'],
  ['[first, ...rest]', '1', 'rest[0]', 'first'],
  ['[...rest, first]', 'rest.length', 'first', 'rest[0]'],
])('preserve the nested length at %s[%s]', async (list, index, right, wrong) => {
  const property = `result === ${right}.items.length`;
  await expectProofPair({
    source: `interface Order { id: number; items: string[] }
/** @requires rest.length > 0 && rest.length < 4294967295
 * @ensures target: ${property} */
export function subject(first: Order, rest: Order[]): number {
  const all = ${list};
  return all[${index}].items.length;
}`,
    property,
    replacement: `result === ${wrong}.items.length`,
    witness: {},
  });
});
