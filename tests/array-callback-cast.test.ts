import { test, expect } from 'vitest';
import { expectProofPair } from './proof-pair.js';
import { checker } from './adversarial-helpers.js';
const check = checker('vs-cast-');
test('pass a readonly array to a pure callback under a cast', async () => {
  await expectProofPair({
    source: `/**
 * @pure callback
 * @ensures target: implies(values.length === 0, result === 0)
 */
export function subject<T>(values:readonly T[], callback:(value:T, all:T[])=>number):number{
return values.length>0?callback(values[0],values as T[]):0;
}`,
    property: 'implies(values.length === 0, result === 0)',
    replacement: 'implies(values.length === 0, result === 1)',
    witness: {},
  });
});
test('an assertion cannot change the array element sort', async () => {
  const report = await check(
    `/** @pure cb */
export function subject(xs:readonly number[],cb:(xs:string[])=>number):number{return cb(xs as any);}`,
    {},
    'ts',
  );
  expect(report.diagnostics.map((d) => d.message)).toContainEqual(
    expect.stringContaining('Expected the name of a parameter'),
  );
});
