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
test('an optional result does not widen a required callback argument', async () => {
  const source = `/** @pure getValue
 * @ensures implies(items.length === 0, result === undefined)
 */
export function select<T>(items: readonly T[], getValue:(element:T)=>number):T|undefined {
  if (!items.length) return undefined;
  const element = items[0];
  if (getValue(element) > 0) return element;
  return undefined;
}`;
  const good = await check(source, {}, 'ts');
  expect(good.diagnostics).toEqual([]);
  expect(good.verified).toContain('select');
  const bad = await check(source.replace('items[0]', 'items[1]'), {}, 'ts');
  expect(bad.diagnostics.map((d) => d.message)).toContain('Array index out of bounds');
});
test('several optional returns can share a missing element', async () => {
  await expectProofPair({
    source: `/** @ensures target: implies(xs.length === 0,result === undefined) */
export function subject(xs:readonly string[],first:boolean):string|undefined{
const x=xs[0];
if(first)return x;
return x;
}`,
    property: 'implies(xs.length === 0,result === undefined)',
    replacement: 'implies(xs.length === 0,result !== undefined)',
    witness: {},
  });
});
