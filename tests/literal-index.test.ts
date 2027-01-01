import { checker } from './adversarial-helpers.js';
import { test, expect } from 'vitest';
import { expectProofPair } from './proof-pair.js';
const check = checker('vs-literal-');
test('read an element of a literal by a computed index', async () => {
  await expectProofPair({
    source: `/** @requires Number.isInteger(i) && 0 <= i && i <= 100
 * @ensures target: result === 1 || result === 2 || result === 5 */
export function subject(i:number):number {return [1,2,5][i%3]!;}`,
    property: 'result === 1 || result === 2 || result === 5',
    replacement: 'result !== 2',
    witness: {},
  });
});

test('literal reads still check bounds', async () => {
  const report = await check("export function subject():string{return ['a','b'][2]!;}", {}, 'ts');
  expect(report.diagnostics.map((d) => d.message)).toContain('Array index out of bounds');
});
