import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import type { Bool, FP } from 'z3-solver';
import { getContext } from '../packages/core/src/engine.js';
import { booleanContradiction, classify, floating, withinError } from '../packages/core/src/float64.js';
import { resourceCount, resourceLimits } from '../packages/core/src/solver-limits.js';
import { verify } from '../packages/core/src/verify.js';

test('propositional relaxation preserves shared atoms across both conditional branches', async () => {
  const ctx = await getContext();
  const x = ctx.Float.const('x', ctx.Float.sort64());
  const a = x.isNaN();
  const b = x.isInf();
  const choice = ctx.If(ctx.Bool.const('select'), a, b);
  expect(await booleanContradiction(choice.and(a.not()).and(b.not()))).toBe(true);
  expect(await booleanContradiction(choice.and(a.not()))).toBe(false);
  // Propositional relaxation alone cannot establish that NaN excludes infinity.
  expect(await booleanContradiction(a.and(b))).toBe(false);
});

test('propositional relaxation keeps comparisons of an integer with a literal', async () => {
  const ctx = await getContext();
  const n = ctx.Int.const('n');
  expect(await booleanContradiction(n.le(0).and(n.gt(1)))).toBe(true);
  expect(await booleanContradiction(n.ge(0).and(n.le(1)))).toBe(false);
  // Other integer predicates are independent atoms.
  expect(await booleanContradiction(n.mul(n).lt(0))).toBe(false);
});

test('compares equal branches arm by arm', async () => {
  const ctx = await getContext();
  const [x, y] = ['x', 'y'].map((name) => ctx.Float.const(name, ctx.Float.sort64())) as [FP, FP];
  const rounding = ctx.FloatRM.RNE();
  const half = ctx.Float.val(0.5, ctx.Float.sort64());
  const [p, q] = [x.gt(y), y.gt(half)];
  const root = (first: FP, second: FP) => ctx.If(p, first, ctx.If(q, second, half)).sqrt(rounding);
  const branches = ctx.If(p, x.sqrt(rounding), ctx.If(q, y.sqrt(rounding), half.sqrt(rounding)));
  const differs = (a: FP, b: FP) => ctx.Distinct(a, b) as Bool;
  expect(await booleanContradiction(differs(root(x, y), branches))).toBe(true);
  expect(await booleanContradiction(differs(root(y, x), branches))).toBe(false);
  // The factors of a product have no order.
  expect(await booleanContradiction(differs(x.mul(rounding, y), y.mul(rounding, x)))).toBe(true);
  expect(await booleanContradiction(differs(x.div(rounding, y), y.div(rounding, x)))).toBe(false);
});

test('all arms share one resource limit', async () => {
  const ctx = await getContext();
  const rounding = ctx.FloatRM.RNE();
  const terms = Array.from({ length: 7 }, (_, i) => ctx.Float.const('x' + i, ctx.Float.sort64()));
  // Each term doubles the number of arms.
  const sum = (term: (x: FP) => FP) => terms.map(term).reduce((a, b) => a.add(rounding, b));
  const inside = sum((x) => ctx.If(x.isNaN(), x, x.neg()).sqrt(rounding));
  const outside = sum((x) => ctx.If(x.isNaN(), x.sqrt(rounding), x.neg().sqrt(rounding)));
  const counter = new ctx.Solver();
  const run = async () => {
    const before = resourceCount(counter);
    const proved = await booleanContradiction(ctx.Distinct(inside, outside) as Bool);
    return { proved, steps: resourceCount(counter) - before };
  };
  const limit = resourceLimits.boolean;
  try {
    const whole = await run();
    expect(whole.proved).toBe(true);
    resourceLimits.boolean = Math.floor(whole.steps / 4);
    const stopped = await run();
    expect(stopped.proved).toBe(false);
    expect(stopped.steps).toBeLessThan(whole.steps / 2);
  } finally {
    resourceLimits.boolean = limit;
    counter.release();
  }
});

test('rejects unknown numeric predicates instead of manufacturing bounds', async () => {
  const ctx = await getContext();
  const x = ctx.Float.const('x', ctx.Float.sort64());
  expect(() => classify('isPositive', floating(x))).toThrow('Unknown Number predicate');
  expect(() => withinError('unknown', [x, x, x], 0)).toThrow('Unexpected error predicate');
});

test('x - x % 1 is the integral part of x', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'verifyscript-integral-'));
  const names = async (claim: string, body = 'return value - (value % 1);') => {
    const file = join(dir, 'a.ts');
    writeFileSync(file, `/** @ensures ${claim} */\nexport function whole(value: number): number { ${body} }\n`);
    return (await verify([file])).verified;
  };
  try {
    expect(await names('Number.isNaN(result) || Number.isInteger(result)')).toEqual(['whole']);
    expect(await names('!Object.is(result, -0)')).toEqual(['whole']);
    // The infinities give NaN, and -0.5 gives 0.
    expect(await names('Number.isInteger(result)')).toEqual([]);
    expect(await names('Number.isNaN(result) || Object.is(result, Math.trunc(value))')).toEqual([]);
    // Another value keeps its fraction.
    const other = 'return value - ((value / 2) % 1);';
    expect(await names('Number.isNaN(result) || Number.isInteger(result)', other)).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 120_000);
