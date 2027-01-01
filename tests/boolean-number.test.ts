import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test('unary plus converts a negated boolean before multiplication', async () => {
  await expectProofPair({
    source: `/** @ensures target: mirror ? result === 0 : Object.is(result, height) */
export function subject(height: number, mirror: boolean): number { return mirror ? 0 : +!mirror * height; }`,
    property: 'mirror ? result === 0 : Object.is(result, height)',
    replacement: 'mirror ? result === 1 : Object.is(result, height)',
    witness: { mirror: 'true' },
  });
});
