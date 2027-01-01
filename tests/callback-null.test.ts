import { test, expect } from 'vitest';
import { expectProofPair } from './proof-pair.js';
import { checker } from './adversarial-helpers.js';

const check = checker('vts-callback-null-');
test('a pure callback can be guarded by a null test', async () => {
  await expectProofPair({
    source: `/** @pure func
     * @ensures target: func !== null || Object.is(result,value) */
    export function subject(value:number,func:((value:number)=>number)|null):number{return func?func(value):value;}`,
    property: 'func !== null || Object.is(result,value)',
    replacement: 'func !== null',
    witness: { func: 'null' },
  });
});
test('a type assertion is not a null check', async () => {
  const source = `/** @pure f
 * @ensures true */
export function subject(f: (()=>boolean)|null):boolean{return f!();}`;
  expect((await check(source, {}, 'ts')).diagnostics).not.toEqual([]);
});
test('strict equality still detects NaN on the null branch', async () => {
  const source = `/** @pure func
 * @ensures func !== null || result === value */
export function applied(value:number,func:((value:number)=>number)|null):number{return func?func(value):value;}`;
  const report = await check(source, {}, 'ts');
  expect(report.diagnostics[0]).toMatchObject({
    message: 'Postcondition failed',
    counterexample: { func: 'null', value: 'NaN' },
  });
});
test('a typeof guard distinguishes functions and null', async () => {
  const source = `/** @pure f
 * @ensures result === (f !== null) */
export function subject(f:(()=>boolean)|null):boolean{return typeof f==='function';}`;
  expect((await check(source, {}, 'ts')).diagnostics).toEqual([]);
});
