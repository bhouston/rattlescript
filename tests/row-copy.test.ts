import { test, expect } from 'vitest';
import { checker } from './adversarial-helpers.js';
import { expectProofPair } from './proof-pair.js';
const check = checker('vs-copy-');
test('a slice copies the row length and cells', async () => {
  await expectProofPair({
    source: `/** @requires rows.length > 0
 * @ensures result.length === rows[0].length
 * @ensures target: implies(result.length > 0,Object.is(result[0],rows[0][0])) */
export function subject(rows:number[][]):number[]{return rows[0]!.slice();}`,
    property: 'implies(result.length > 0,Object.is(result[0],rows[0][0]))',
    replacement: 'implies(result.length > 0,!Object.is(result[0],rows[0][0]))',
    witness: {},
  });
});
test('a row copy requires an in-bounds row', async () => {
  const report = await check('export function first(rows:number[][]):number[]{return rows[0]!.slice();}', {}, 'ts');
  expect(report.diagnostics.map((d) => d.message)).toContain('Array index out of bounds');
});
