import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';
test('a finite Pick of a generic object', async () => {
  await expectProofPair({
    source: `/** @ensures target: Object.is(result.a, object.a) */
export function subject<T extends { a: number; b: number }>(object: T): Pick<T, 'a'> {
  return { a: object.a };
}`,
    property: 'Object.is(result.a, object.a)',
    replacement: 'result.a === 42',
    witness: {},
  });
});
test.each(["Omit<T, 'b'>", 'Partial<T>'])('identity under %s', async (type) => {
  await expectProofPair({
    source: `/** @ensures target: Object.is(result, object) */
export function subject<T extends { a: number; b: number }>(object: T): ${type} {
  return object;
}`,
    property: 'Object.is(result, object)',
    replacement: '!Object.is(result, object)',
    witness: {},
  });
});

test('a generic key can select an opaque value', async () => {
  await expectProofPair({
    source: `/** @ensures target: typeof key === 'string' || typeof key === 'number' || typeof key === 'symbol' */
export function subject<T extends object>(object: T, key: keyof T): T[keyof T] {
  return object[key];
}`,
    property: "typeof key === 'string' || typeof key === 'number' || typeof key === 'symbol'",
    replacement: 'result !== undefined',
    witness: {},
  });
});
