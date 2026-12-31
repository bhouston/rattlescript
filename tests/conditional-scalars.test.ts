import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test('conditional scalar input checks either branch', async () => {
  await expectProofPair({
    source: `/** @ensures target: result === (typeof value === 'string') */
    export const subject = <T extends string>(value: T extends 'a' ? string : number): boolean => typeof value === 'string'`,
    property: "result === (typeof value === 'string')",
    replacement: 'result',
    witness: {},
  });
});

test('a widening conditional result preserves the original generic value', async () => {
  await expectProofPair({
    source: `type Value<T> = T extends string ? string : number;
    /** @ensures target: Object.is(result, value) */
    export function subject<T extends string | number>(value: T): Value<T> {
      return value as unknown as Value<T>;
    }`,
    property: 'Object.is(result, value)',
    replacement: '!Object.is(result, value)',
    witness: {},
  });
});
