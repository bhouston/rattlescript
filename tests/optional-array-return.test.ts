import { test, expect } from 'vitest';
import { expectProofPair } from './proof-pair.js';
import { checker } from './adversarial-helpers.js';
const check = checker('vs-optional-');
test('a fractional property read can supply an optional return', async () => {
  await expectProofPair({
    source: `/** @ensures index <= 0 ? result === null : true
 * @ensures target: implies(index === 0.5, result === undefined) */
export function subject(xs: readonly string[], index: number): string | null | undefined {
  return index <= 0 ? null : xs[index - 1];
}`,
    property: 'implies(index === 0.5, result === undefined)',
    replacement: 'implies(index === 0.5, result === null)',
    witness: { index: '0.5' },
  });
});
test('required results still need a valid index', async () => {
  const report = await check('export function first(xs:string[]):string{return xs[0];}', {}, 'ts');
  expect(report.diagnostics.map((d) => d.message)).toContain('Array index out of bounds');
});

test('returning an element leaves its other uses in need of a valid index', async () => {
  const source = (test: string) => `/** @pure f */
export function found<T>(items: readonly T[], f: (element: T) => number): T | undefined {
  /** @invariant 0 <= i && i <= items.length */
  for (let i = 0; i ${test} items.length; i++) {
    const element = items[i];
    if (f(element) > 1) return element;
  }
  return undefined;
}`;
  const correct = await check(source('<'), {}, 'ts');
  expect(correct.diagnostics).toEqual([]);
  expect(correct.verified).toHaveLength(1);
  const wrong = await check(source('<='), {}, 'ts');
  expect(wrong.verified).toEqual([]);
  expect(wrong.diagnostics.map((d) => d.message)).toContain('Array index out of bounds');
});
test('a constant that is only returned can be missing', async () => {
  const report = await check(
    `/** @ensures implies(index === 0.5, result === undefined) */
export function at(xs: readonly string[], index: number): string | undefined {
  const found = xs[index];
  return found;
}`,
    {},
    'ts',
  );
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toHaveLength(1);
});
