import { test, expect } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test('a pure callback can take two rest arguments', async () => {
  await expectProofPair({
    source: `/** @pure func
     * @ensures target: Object.is(result,func(1,2)) */
    export function subject(func:(...args:number[])=>number):number{return func(1,2);}`,
    property: 'Object.is(result,func(1,2))',
    replacement: 'Object.is(result,func(1))',
    witness: { $result: expect.any(String) },
  });
});
test('a required prefix can precede an empty rest', async () => {
  await expectProofPair({
    source: `/** @pure f
    * @ensures target: result === f('a') */
    export function subject(f:(key:string,...args:boolean[])=>boolean):boolean{return f('a');}`,
    property: "result === f('a')",
    replacement: "result === f('a',true)",
    witness: { $result: expect.any(String) },
  });
});
