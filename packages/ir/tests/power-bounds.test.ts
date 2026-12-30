import { expect, test } from 'vitest';
import { getContext } from '../src/engine.js';
import { floating, powerBounds, powerOfTwo, promote } from '../src/float64.js';

test('the bounds of a power of two hold for every exponent', async () => {
  const ctx = await getContext();
  const x = ctx.Float.const('x', ctx.Float.sort64());
  const n = ctx.Int.const('n');
  const whole = { ...floating(promote(n)), integer: { sort: 'number' as const, z: n } };
  for (const exponent of [floating(x), whole])
    for (const bound of powerBounds(exponent.z, powerOfTwo(exponent).z)) {
      const solver = new ctx.Solver();
      solver.add(n.ge(-(2 ** 20)), n.le(2 ** 20), bound.not());
      expect(await solver.check(), bound.sexpr()).toBe('unsat');
      solver.release();
    }
});
