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
