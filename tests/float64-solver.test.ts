import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import type { Bool, FP } from 'z3-solver';
import { getContext } from '../packages/ir/src/engine.js';
import {
  booleanContradiction,
  classify,
  floating,
  integerInput,
  roundedComparison,
  promote,
  promoted,
  withinError,
  zeroTest,
} from '../packages/ir/src/float64.js';
import { resourceCount, resourceLimits } from '../packages/ir/src/solver-limits.js';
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

test('propositional relaxation keeps the equality of two integers and the test of each arm', async () => {
  const ctx = await getContext();
  const [m, n] = [ctx.Int.const('m'), ctx.Int.const('n')];
  expect(await booleanContradiction(m.eq(n).and(m.eq(0)).and(n.gt(0)))).toBe(true);
  expect(await booleanContradiction(m.eq(n).and(m.ge(0)).and(n.gt(0)))).toBe(false);
  // Both arms are 1 where the test holds, which excludes the other test.
  const x = ctx.Float.const('x', ctx.Float.sort64());
  const one = ctx.Float.val(1, ctx.Float.sort64());
  const rounding = ctx.FloatRM.RNE();
  const root = (value: FP) => value.sqrt(rounding);
  const value = root(ctx.If(m.eq(0), x, ctx.If(m.eq(n), one, x)));
  const differs = ctx.Distinct(value, root(one)) as Bool;
  expect(await booleanContradiction(m.eq(n).and(n.gt(0)).and(differs))).toBe(true);
  expect(await booleanContradiction(m.eq(n).and(n.ge(0)).and(differs))).toBe(false);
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

test('the test of a calculated value for zero agrees with JavaScript', async () => {
  const ctx = await getContext();
  const sort = ctx.Float.sort64();
  const rm = ctx.FloatRM.RNE();
  const val = (n: number) => (Object.is(n, -0) ? ctx.Float.zero(sort, true) : ctx.Float.val(n, sort));
  const [x, y] = ['x', 'y'].map((name) => ctx.Float.const(name, sort)) as [FP, FP];
  const difference = x.sub(rm, y);
  const cases: [term: FP, calculate: (x: number, y: number) => number][] = [
    [x.add(rm, y), (a, b) => a + b],
    [difference, (a, b) => a - b],
    [x.mul(rm, y), (a, b) => a * b],
    [x.mul(rm, x), (a) => a * a],
    [x.sqrt(rm), (a) => Math.sqrt(a)],
    [x.abs(), (a) => Math.abs(a)],
    [difference.mul(rm, difference), (a, b) => (a - b) * (a - b)],
    [x.mul(rm, x).add(rm, y.abs()), (a, b) => a * a + Math.abs(b)],
    [x.mul(rm, x).add(rm, y.abs()).sqrt(rm), (a, b) => Math.sqrt(a * a + Math.abs(b))],
    [x.sqrt(rm).add(rm, val(-0)), (a) => Math.sqrt(a) + -0],
    [difference.sub(rm, y.abs()), (a, b) => a - b - Math.abs(b)],
    [x.abs().sub(rm, y.sqrt(rm)), (a, b) => Math.abs(a) - Math.sqrt(b)],
  ];
  const positive = [
    0,
    Number.MIN_VALUE,
    2 ** -1022,
    1e-200,
    0.1,
    1,
    1 + Number.EPSILON,
    1e200,
    Number.MAX_VALUE,
    Infinity,
  ];
  const values = [...positive, ...positive.map((n) => -n), NaN];
  const agree: Bool[] = [];
  for (const [term, calculate] of cases) {
    const { zero, minus } = zeroTest(term, [])!;
    // Whether a product underflows is open. It is so for at least the value that JavaScript has.
    const open = [...new Set((zero.sexpr() + minus.sexpr()).match(/#(?:underflow|negative)\d+/g))].map((name) =>
      ctx.Bool.const(name),
    );
    for (const a of values)
      for (const b of values) {
        const result = calculate(a, b);
        const same = zero.eq(ctx.Bool.val(result === 0)).and(minus.eq(ctx.Bool.val(Object.is(result, -0))));
        const known = ctx.substitute(same, [x, val(a)], [y, val(b)]) as Bool;
        const choices = [true, false].flatMap((first) => [true, false].map((second) => [first, second]));
        agree.push(
          ctx.Or(
            ...choices.map((choice) =>
              open.length
                ? (ctx.substitute(
                    known,
                    ...open.map((flag, i): [Bool, Bool] => [flag, ctx.Bool.val(choice[i]!)]),
                  ) as Bool)
                : known,
            ),
          ),
        );
      }
  }
  expect(ctx.isTrue(await ctx.simplify(ctx.And(...agree)))).toBe(true);
  // An operand is not calculated, and a rounding other than to nearest can give -0.
  expect(zeroTest(x, [])).toBeUndefined();
  expect(zeroTest(x.add(ctx.FloatRM.RTN(), y), [])).toBeUndefined();
});

test('the solver confirms the test of a sum and a difference for zero for all operands', async () => {
  const ctx = await getContext();
  const [x, y] = ['x', 'y'].map((name) => ctx.Float.const(name, ctx.Float.sort64())) as [FP, FP];
  const rm = ctx.FloatRM.RNE();
  for (const term of [x.add(rm, y), x.sub(rm, y), x.abs(), x.abs().add(rm, y.abs())]) {
    const { zero, minus } = zeroTest(term, [])!;
    const solver = new ctx.Solver();
    solver.add(ctx.Or(zero.neq(term.isZero()), minus.neq(term.eq(ctx.Float.zero(ctx.Float.sort64(), true)))));
    expect(await solver.check()).toBe('unsat');
    solver.release();
  }
}, 120_000);

test('only the value of a converted integer gives that integer back', async () => {
  const ctx = await getContext();
  const n = ctx.Int.const('n');
  const x = ctx.Float.const('x', ctx.Float.sort64());
  expect(promoted(promote(n))?.eqIdentity(n)).toBe(true);
  expect(promoted(promote(n.add(1)))?.eqIdentity(n.add(1))).toBe(true);
  expect([x, x.neg(), promote(n).neg(), ctx.Float.val(1, ctx.Float.sort64())].map(promoted)).toEqual(
    Array(4).fill(undefined),
  );
});

test('round comparisons use exact half-integer boundaries in both directions', async () => {
  const ctx = await getContext();
  const fp = (n: number) => ctx.Float.val(n, ctx.Float.sort64());
  const rounded = (n: number) => ({ ...floating(fp(Math.round(n))), roundedFrom: fp(n) });
  const comparisons = {
    '<': (a: number, b: number) => a < b,
    '<=': (a: number, b: number) => a <= b,
    '>': (a: number, b: number) => a > b,
    '>=': (a: number, b: number) => a >= b,
  };
  const goals: Bool[] = [];
  for (const x of [-Infinity, -1.5000000000000002, -1.5, -0.5, -0, 0.49999999999999994, 0.5, 59.5, Infinity, NaN]) {
    const n = Math.round(x);
    for (const k of [-1, 0, 60]) {
      for (const [op, compare] of Object.entries(comparisons)) {
        const left = roundedComparison(op, rounded(x), floating(fp(k)))!;
        const right = roundedComparison(op, floating(fp(k)), rounded(x))!;
        goals.push(compare(n, k) ? left : left.not(), compare(k, n) ? right : right.not());
      }
    }
  }
  expect(ctx.isTrue(await ctx.simplify(ctx.And(...goals)))).toBe(true);
  for (const bound of [0.5, 2 ** 52, -(2 ** 52), Number.MAX_VALUE])
    expect(roundedComparison('<', rounded(0.5), floating(fp(bound)))).toBeUndefined();
});

test('an empty disjunction is no integer test', async () => {
  const ctx = await getContext();
  expect(integerInput(ctx.Or())).toBeUndefined();
});
