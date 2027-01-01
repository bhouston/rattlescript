import { checker } from './adversarial-helpers.js';
import { expect, test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test.each(['every', 'some'])('literal %s checks each number', async (method) => {
  const op = method === 'every' ? '&&' : '||';
  const property = 'result === (Number.isFinite(a) ' + op + ' Number.isFinite(b))';
  for (const predicate of ['Number.isFinite', '(x) => Number.isFinite(x)']) {
    await expectProofPair({
      source: `/** @ensures target: ${property} */
export function subject(a:number,b:number): boolean {return [a,b].${method}(${predicate});}`,
      property,
      replacement: 'result === Number.isFinite(a)',
      witness: {},
    });
  }
});
const check = checker('literal-predicates-');
test('short-circuiting does not skip the second initializer', async () => {
  const report = await check(
    `/** @ensures result */
export function subject(xs:number[]):boolean {return [0,xs[0]].some(x=>x===0);}`,
    {},
    'ts',
  );
  expect(report.diagnostics[0]?.message).toMatch(/bound|index/i);
});
