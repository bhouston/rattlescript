import { test, expect } from 'vitest';
import { checker } from './adversarial-helpers.js';
import { expectProofPair } from './proof-pair.js';
const check = checker('vs-fill-');
test('an immediate fill initializes every position', async () => {
  await expectProofPair({
    source: `/** @ensures result.length === lines.length
 * @ensures target: implies(lines.length > 0, !result[0]) */
export function subject(lines:string[]):boolean[]{return new Array<boolean>(lines.length).fill(false);}`,
    property: 'implies(lines.length > 0, !result[0])',
    replacement: 'implies(lines.length > 0, result[0])',
    witness: {},
  });
});
test.each([
  ['new Array<number>(-1).fill(0)', 'Array length must'],
  ['new Array<number>(0).fill(xs[0])', 'Array index out of bounds'],
  ['new Array<number>(3).fill(0,1)', 'Array constructor is unsupported'],
])('refuses %s', async (body, reason) => {
  const report = await check(`export function subject(xs:number[]):number[]{return ${body};}`, {}, 'ts');
  expect(report.diagnostics.map((d) => d.message)).toContainEqual(expect.stringContaining(reason));
});
