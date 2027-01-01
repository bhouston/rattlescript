import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test('a checked nonempty span fits in 32 bits', async () => {
  const property = '!result || (start >= 0 && size > 0 && start + size <= 4294967296)';
  await expectProofPair({
    source: `/** @ensures target: ${property} */
export function subject(start: number, size: number): boolean {
  return Number.isSafeInteger(start) && start >= 0 && Number.isSafeInteger(size) && size > 0 && start <= 4294967296 - size;
}`,
    property,
    replacement: 'implies(start === 1 && size === 4294967295, !result || start + size < 4294967296)',
    witness: { start: '1', size: '4294967295' },
  });
});
