import { test, expect } from 'vitest';
import { expectProofPair } from './proof-pair.js';
import { checker } from './adversarial-helpers.js';
const check = checker('vs-pattern-');
test('destructure a slice at a variable offset', async () => {
  await expectProofPair({
    source: `/** @requires i === 0 || i === 1
 * @ensures target: result > 0 */
export function subject(i:number):number {
const table = [20,90,164];
const [lo,hi] = table.slice(i,i+2);
return hi-lo;
}`,
    property: 'result > 0',
    replacement: 'result < 0',
    witness: {},
  });
});
test('destructure a sorted literal', async () => {
  await expectProofPair({
    source: `/** @requires Number.isSafeInteger(a) && Number.isSafeInteger(b)
 * @ensures target: result === Math.min(a,b) */
export function subject(a:number,b:number):number {
const [low,high]=[a,b].sort((x,y)=>x-y);
return low;
}`,
    property: 'result === Math.min(a,b)',
    replacement: 'result > Math.min(a,b)',
    witness: {},
  });
});
test('a short slice cannot supply the second element', async () => {
  const report = await check('export function subject(xs:number[]){const [a,b]=xs.slice(0,1);return b;}', {}, 'ts');
  expect(report.diagnostics.map((d) => d.message)).toContain('Array index out of bounds');
});
