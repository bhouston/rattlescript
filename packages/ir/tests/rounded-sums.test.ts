import { expect, test } from 'vitest';
import { getContext } from '../src/engine.js';
import { roundSum, type Rounded } from '../src/float64.js';

const large = 2 ** 53;
const edges = [0, 1, 2, 3, large - 1, large - 2, large - 3, large - 6].flatMap((x) => [x, -x]);

test('a rounded sum of integers has the value that Node calculates', async () => {
  const ctx = await getContext();
  const term = (x: number): Rounded => ({ z: ctx.Int.val(x), limit: large });
  let inexact = 0;
  for (const a of edges) {
    for (const b of edges) {
      for (const c of edges.slice(2)) {
        const sum = roundSum('-', roundSum('+', term(a), term(b)), term(c))!;
        const value = a + b - c;
        if (BigInt(a) + BigInt(b) - BigInt(c) !== BigInt(value)) inexact++;
        const right = await ctx.simplify(sum.z.eq(BigInt(value)));
        expect(ctx.isTrue(right), `${a} + ${b} - ${c}`).toBe(true);
        expect(Math.abs(value)).toBeLessThanOrEqual(sum.limit);
      }
    }
  }
  expect(inexact).toBeGreaterThan(100);
});
