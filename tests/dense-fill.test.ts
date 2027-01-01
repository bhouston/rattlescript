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

test('Array.from calls the mapper for every missing element', async () => {
  await expectProofPair({
    source: `/**
 * @requires Number.isInteger(count) && 0 <= count && count <= 1000
 * @ensures target: result.length === count
 */
export const subject = (prefix: string, count: number) => Array.from({ length: count }, (_, index) => \`\${prefix}\${index}\`);`,
    property: 'result.length === count',
    replacement: 'result.length !== count',
    witness: {},
  });
});
test('Array.from gives the callback undefined and the current index', async () => {
  await expectProofPair({
    source: `/** @ensures target: result[1] === 1 */
export function subject():number[] {return Array.from({length:2},(value,index)=>value===undefined?index:3);}`,
    property: 'result[1] === 1',
    replacement: 'result[1] === 3',
    witness: {},
  });
});
