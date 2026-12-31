import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';
test('length of text or bytes', async () => {
  await expectProofPair({
    source: `/** @ensures target: result >= 0 */
export function subject(value: string | Uint8Array): number {
  return value.length;
}`,
    property: 'result >= 0',
    replacement: 'result > 0',
    witness: {},
  });
});
test('return text or bytes', async () => {
  await expectProofPair({
    source: `/** @ensures target: typeof value !== 'string' || result === value */
export function subject(value: string | Uint8Array): string | Uint8Array {
  return value;
}`,
    property: "typeof value !== 'string' || result === value",
    replacement: "typeof value === 'string'",
    witness: {},
  });
});
