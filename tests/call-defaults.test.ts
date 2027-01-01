import { test, expect } from 'vitest';
import { expectProofPair } from './proof-pair.js';
import { checker } from './adversarial-helpers.js';

const check = checker('vts-call-default-');
test('a checked helper can read an earlier unknown parameter', async () => {
  await expectProofPair({
    source: `/** @ensures result >= 0 */
    function kind(value:unknown):number {return Array.isArray(value) ? 1 : 0;}
    /** @ensures target: implies(type === 1, result) */
    export function subject(value:unknown,type:number=kind(value)):boolean {return type === 1;}`,
    property: 'implies(type === 1, result)',
    replacement: 'result',
    witness: { type: expect.any(String) },
  });
});
test('a caller uses the helper only if the argument is absent', async () => {
  await expectProofPair({
    source: `/** @ensures result === !flag */
    function flip(flag:boolean):boolean {return !flag;}
    /** @ensures result === other */
    function read(flag:boolean,other:boolean=flip(flag)):boolean {return other;}
    /** @ensures target: result */
    export function subject(flag:boolean):boolean {return read(flag) !== read(flag,flag);}`,
    property: 'result',
    replacement: '!result',
    witness: { $result: 'true' },
  });
});
test('a default is checked before clauses about its result', async () => {
  const source = `/** @requires x > 0
    * @ensures result > 0 */
  function positive(x:number):number {return x;}
  /** @requires y > 0
    * @ensures result > 0 */
  export function read(x:number,y=positive(x)):number{return y;}`;
  const report = await check(source, {}, 'ts');
  expect(report.diagnostics[0]?.message).toMatch(/Precondition failed calling positive/);
});

test('a throwing default cannot erase paths with an explicit argument', async () => {
  const source = `/** @ensures result === 0 */
  function positive(x:number):number{if (x <= 0) throw new Error('negative'); return 0;}
  /** @ensures x > 0 */
  export function read(x:number,y=positive(x)):number{return y;}`;
  const report = await check(source, {}, 'ts');
  expect(report.verified).not.toContain('read');
  expect(report.diagnostics[0]?.message).toMatch(/Postcondition failed/);
});
