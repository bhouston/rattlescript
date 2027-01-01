import { test, expect } from 'vitest';
import { expectProofPair } from './proof-pair.js';
import { checker } from './adversarial-helpers.js';

test('forwarding a generic rest parameter preserves the fixed prefix', async () => {
  await expectProofPair({
    source: `/** @ensures result === values.length */
    function count<T>(...values:T[]):number{return values.length;}
    /** @ensures target: result === values.length + 1 */
    export function subject<T>(first:T,...values:T[]):number{return count(first,...values);}`,
    property: 'result === values.length + 1',
    replacement: 'result === values.length',
    witness: { $result: expect.any(String) },
  });
});
test('a forwarder still cannot mutate its rest parameter', async () => {
  const check = checker('vts-rest-read-');
  const source = `/** @ensures true */
  export function subject(...xs:number[]):number{xs.push(1);return xs.length;}`;
  expect((await check(source, {}, 'ts')).diagnostics[0]?.message).toMatch(/changed/);
});
