import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';
test('a finite key can read a missing entry of an index signature', async () => {
  await expectProofPair({
    source: `interface Props { readonly id: number; readonly [key: string]: number }
 /** @ensures target: Object.is(result, props[key]) */
export function subject(props: Props, key: 'id'|'size'): number|undefined {
  return props[key];
}`,
    property: 'Object.is(result, props[key])',
    replacement: 'result !== undefined',
    witness: {},
  });
});
