import { checker } from './adversarial-helpers.js';
import { expect, test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test('identical records have the same fields', async () => {
  await expectProofPair({
    source: `interface Props { id: string }
    /** @ensures target: implies(result, a.id === b.id) */
    export const subject = (a: Props, b: Props): boolean => a === b`,
    property: 'implies(result, a.id === b.id)',
    replacement: 'implies(a.id === b.id, result)',
    witness: {},
  });
});

test('an identity check can bypass a comparison of key counts', async () => {
  await expectProofPair({
    source: `type Props = Record<string, unknown>
    /** @ensures target: implies(a === b, result) */
    export const subject = (a: Props, b: Props): boolean => {
      if (a === b) return true;
      return Object.keys(a).length === Object.keys(b).length
    }`,
    property: 'implies(a === b, result)',
    replacement: 'implies(a === b, !result)',
    witness: {},
  });
});

test('distinct record identities can have equal fields', async () => {
  await expectProofPair({
    source: `interface Props { id: string }
    /** @ensures target: implies(a.id !== b.id, result) */
    export function subject(a: Props, b: Props): boolean { return a !== b; }`,
    property: 'implies(a.id !== b.id, result)',
    replacement: 'implies(result, a.id !== b.id)',
    witness: {},
  });
});

const check = checker('record-identity-');
test('an optional-only shape can admit a scalar and gets no heap identity', async () => {
  const report = await check(
    `type Maybe = { id?: string };
    /** @ensures result */
    export function same(a: Maybe): boolean { return a === a; }`,
    {},
    'ts',
  );
  expect(report.diagnostics).toMatchObject([{ message: expect.stringContaining('Pass a record directly') }]);
});
