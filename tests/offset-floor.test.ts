import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test.each(['number', 'int'])('offset plus a floored product with integer bounds returned as %s', async (type) => {
  const property = 'result >= min && result <= max';
  const bounds =
    type === 'int'
      ? 'r >= 0 && r < 1 && min >= -1000000 && min <= max && max <= 1000000'
      : 'r >= 0 && r <= 0.9999999998 && min >= 0 && min <= max && max <= 59';
  await expectProofPair({
    source: `import type { int } from '@verifyscript/core';
/** @requires ${bounds}
 * @ensures target: ${property} */
export function subject(r: number, min: int, max: int): ${type} {
  return Math.floor(r * (max - min + 1)) + min;
}`,
    property,
    replacement: 'implies(r === 0 && min === 1 && max === 2, result > min)',
    witness: { r: '0', min: '1', max: '2' },
  });
});

test('an inclusive factor of one can pass the upper endpoint', async () => {
  await expectProofPair({
    source: `import type { int } from '@verifyscript/core';
/** @requires r === 1 && min === 1 && max === 2
 * @ensures target: result > max */
export function subject(r: number, min: int, max: int): number {
  return min + Math.floor((max - min + 1) * r);
}`,
    property: 'result > max',
    replacement: 'result <= max',
    witness: { r: '1', min: '1', max: '2' },
  });
});

test('a nonnegative int fallback and a clamped floor have a common lower bound', async () => {
  await expectProofPair({
    source: `import type { int } from '@verifyscript/core';
/** @requires fallback >= 0
 * @ensures target: result >= 0 */
export function subject(value: number | undefined, fallback: int): number {
  return value === undefined || !Number.isFinite(value) ? fallback : Math.max(0, Math.floor(value));
}`,
    property: 'result >= 0',
    replacement: 'value !== undefined || result > 0',
    witness: { fallback: '0', value: 'undefined' },
  });
});
