import { expect, test } from 'vitest';
import { expectProofPair } from './proof-pair.js';
import { checker } from './adversarial-helpers.js';
test.each(['number[] | { x: number; y: number }[]', 'string | (string | string[])[]'])('length of %s', async (type) => {
  await expectProofPair({
    source: `/** @ensures target: result === (points.length > 0) */
export function subject(points: ${type}): boolean {return points.length > 0;}`,
    property: 'result === (points.length > 0)',
    replacement: 'result !== (points.length > 0)',
    witness: {},
  });
});
const check = checker('union-nested-list-');
test('a row can be empty, so the first element need not be a string', async () => {
  const input: (string | string[])[] = [[]];
  expect(input.map((c) => (typeof c === 'string' ? c : c[0]))).toEqual([undefined]);
  const r = await check(
    `/** @ensures implies(chars.length === 0, result.length === 0) */
export function resolve(chars: string | (string | string[])[]): string[] {
  const out: string[] = [];
  for (const c of chars) out.push(typeof c === 'string' ? c : c[0]);
  return out;
}`,
    {},
    'ts',
  );
  expect(r.verified).not.toContain('resolve');
  expect(r.diagnostics).toMatchObject([{ line: 2, message: expect.stringMatching(/nested arrays.*empty rows/) }]);
});
