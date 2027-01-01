import { checker } from './adversarial-helpers.js';
import { expect, test } from 'vitest';
import { expectProofPair } from './proof-pair.js';
test('nullable union of array-like inputs exposes a numeric length', async () => {
  await expectProofPair({
    source: `/** @ensures target: implies(pairs === null,result === 0) */
export function subject(pairs: ArrayLike<number> | ArrayLike<string> | null): number { return pairs === null ? 0 : pairs.length; }`,
    property: 'implies(pairs === null,result === 0)',
    replacement: 'implies(pairs === null,result !== 0)',
    witness: {},
  });
});
test('missing numeric index remains possible', async () => {
  await expectProofPair({
    source: `/** @ensures target: result === undefined || typeof result === 'number' */
export function subject(values: ArrayLike<number>): number | undefined {return values[0];}`,
    property: "result === undefined || typeof result === 'number'",
    replacement: 'result !== undefined',
    witness: {},
  });
});

const code = `/** @ensures target: implies(values === null || values === undefined || values.length === 0, result === 0) */
export function subject(values: ArrayLike<number> | null | undefined): number {
  if (values === null || values === undefined || values.length === 0) return 0;
  return values[0] ?? 0;
}`;
test('a guarded ArrayLike can supply a fallback for a missing element', async () => {
  await expectProofPair({
    source: code,
    property: 'implies(values === null || values === undefined || values.length === 0, result === 0)',
    replacement: 'implies(values === null, result !== 0)',
    witness: {},
  });
});
const check = checker('nullable-like-');
test('positive length does not establish that the first element exists', async () => {
  const sparse: ArrayLike<number> = { length: 1 };
  expect(sparse[0]).toBeUndefined();
  const report = await check(code.replace('values[0] ?? 0', 'values[0]'), {}, 'ts');
  expect(report.diagnostics[0]?.message).toContain('ArrayLike');
});

test('a fallback does not guard a missing receiver', async () => {
  const report = await check(
    `export function subject(values: ArrayLike<number> | null):number { return values![0] ?? 0; }`,
    {},
    'ts',
  );
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]?.message).toContain('ArrayLike parameter can be missing');
});
