import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';
test('map into a field of a returned literal', async () => {
  await expectProofPair({
    source: `export interface Legend {peak:number;levels:{lux:number;value:number}[]}
 /** @ensures target: Object.is(result.peak, peak) && result.levels.length === ticks.length */
 export function subject(peak:number,scale:number,ticks:number[]):Legend{return {peak,levels:ticks.map((value)=>({lux:value*scale,value}))};}`,
    property: 'Object.is(result.peak, peak) && result.levels.length === ticks.length',
    replacement: 'result.levels.length > ticks.length',
    witness: {},
  });
});
