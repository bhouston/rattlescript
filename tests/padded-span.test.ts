import { test, expect } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test('a padded span contains each point', () =>
  expectProofPair({
    name: 'boundsOf',
    source: `type Point = { readonly x: number; readonly y: number }

/**
 * @requires points.length >= 1 && points.every((p) => Math.abs(p.x) <= 1000 && Math.abs(p.y) <= 1000)
 * @ensures target: points.every((p) => result.left <= p.x && p.x < result.left + result.width)
 */
export function boundsOf(points: readonly Point[]): { left: number; top: number; width: number; height: number } {
  const left = Math.min(...points.map((point) => point.x))
  const top = Math.min(...points.map((point) => point.y))
  const right = Math.max(...points.map((point) => point.x))
  const bottom = Math.max(...points.map((point) => point.y))
  return { left, top, width: right - left + 1, height: bottom - top + 1 }
}
`,
    property: 'points.every((p) => result.left <= p.x && p.x < result.left + result.width)',
    replacement: 'points.every((p) => result.left < p.x && p.x < result.left + result.width)',
    witness: { points: expect.any(String) },
  }));

test('a unit of padding can disappear outside the bounded range', () =>
  expectProofPair({
    source: `/** @requires left === 0 && right === 9007199254740992.0
 * @ensures target: result === right */
export function subject(left:number,right:number):number {return left+((right-left)+1);}`,
    property: 'result === right',
    replacement: 'result > right',
    witness: { left: expect.any(String) },
  }));
