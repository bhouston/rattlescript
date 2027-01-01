import { expect, test } from 'vitest';
import { expectProofPair } from './proof-pair.js';
test('forEach may update a captured scalar local', async () => {
  await expectProofPair({
    source: `/** @ensures target: result >= 0 */
export function subject(values: readonly number[]): number {
  let total = 0;
  values.forEach(value => {
    if (value > 0) total += value;
  });
  return total > 0 ? total : 0;
}`,
    property: 'result >= 0',
    replacement: 'result > 0',
    witness: {},
  });
});
const check = checker('for-each-local-');
test('a return inside forEach cannot return from the enclosing function', async () => {
  const report = await check(
    `export function subject(xs: number[]):number {
xs.forEach(x=>{ if (x>0) return; });
return 1;
}`,
    {},
    'ts',
  );
  expect(report.diagnostics.map((d) => d.message)).toContainEqual(
    expect.stringContaining('Unsupported array method forEach'),
  );
});
import { checker } from './adversarial-helpers.js';
