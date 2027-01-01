import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';
test('spread with an optional list', async () => {
  await expectProofPair({
    source: `/** @ensures planes === undefined || result.length === planes.length
 * @ensures target: implies(planes === undefined,result.length === 2) */
export function subject(planes?: readonly number[]): number[] {
  return [...(planes ?? [0, 90])];
}`,
    property: 'implies(planes === undefined,result.length === 2)',
    replacement: 'implies(planes === undefined,result.length === 1)',
    witness: {},
  });
});
test('spread with a tuple field', async () => {
  await expectProofPair({
    source: `export interface Area {width: number; heights:[number,number];}
 /** @ensures result.length === 3
 * @ensures target: Object.is(result[2], area.heights[1]) */
export function subject(area: Area): number[] {
 return [area.width,...area.heights];
}`,
    property: 'Object.is(result[2], area.heights[1])',
    replacement: '!Object.is(result[2], area.heights[1])',
    witness: {},
  });
});
