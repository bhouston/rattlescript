import { test, expect } from 'vitest';
import { expectProofPair } from './proof-pair.js';
import { checker } from './adversarial-helpers.js';

const check = checker('vts-rest-array-');
test('JSDoc variadic arrays preserve their outer length', async () => {
  const source = `/**
   * @param {...(readonly number[])} others
   * @returns {number}
   * @ensures result === others.length
   */
  export function count(...others){return others.length;}`;
  expect((await check(source, {})).diagnostics).toEqual([]);
});
test('rest parameters count rows, not cells', async () => {
  await expectProofPair({
    source: `/** @ensures target: result === values.length */
    export function subject(...values:(readonly number[])[]):number{return values.length;}`,
    property: 'result === values.length',
    replacement: 'result === 1',
    witness: { $result: expect.any(String) },
  });
});
