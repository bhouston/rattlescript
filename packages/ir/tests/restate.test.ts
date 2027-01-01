import { beforeAll, describe, expect, test } from 'vitest';
import type { Arith, Bool, Context, Expr, FP } from 'z3-solver';
import { operations } from '../src/binary64-range.js';
import { contexts, getContext } from '../src/engine.js';
import { nextState } from '../src/index.js';
import * as fp from '../src/float64.js';
import {
  onlyFloats,
  ordered,
  parts,
  placeOf,
  rangesOf,
  restate,
  simpleValues,
  valueAt,
  withoutCalls,
  withoutFloats,
} from '../src/restate.js';
import { approximate, fraction } from '../src/rounding-errors.js';
import { roundingFacts, type Operation } from '../src/rounding-facts.js';
import { safe } from '../src/terms.js';

// The rules replace what Z3 calculates bit by bit, so Z3 itself is the reference here: each formula has to have the same
// value as its replacement for every combination of these inputs.
const sizes = [0, 0.25, 0.5, 1, 1 + Number.EPSILON, 2, 3, 7, 2 ** 31, 2 ** 53 - 1, 2 ** 53, 1e300];
const edges = [...sizes, Number.MIN_VALUE, 2 ** -1022, Number.MAX_VALUE, Infinity].flatMap((x) => [x, -x]);
const doubles = [...edges, NaN];
const integers = [0, 1, -1, 2, 3, 7, -7, 255, 2 ** 31, -(2 ** 31), 2 ** 53 - 2, 2 ** 53 - 1, -(2 ** 53) + 1];

let ctx: Context;
let x: FP, y: FP, i: Arith, j: Arith, c: Bool, minus: Bool;
beforeAll(async () => {
  ctx = await getContext();
  const sort = ctx.Float.sort64();
  [x, y] = [ctx.Float.const('x', sort), ctx.Float.const('y', sort)];
  [i, j] = [ctx.Int.const('i'), ctx.Int.const('j')];
  [c, minus] = [ctx.Bool.const('c'), ctx.Bool.const('minus')];
});
const float = (value: number) => ctx.Float.val(value, ctx.Float.sort64());
type Values = [Expr, Expr][];
/** Whether the formulas of each pair have the same value for the given inputs. One call of Z3 for all is much faster. */
const agree = async (pairs: [Bool, Values, Bool, Values][]) => {
  const same = pairs.map(([a, forA, b, forB]) => ctx.substitute(a, ...forA).eq(ctx.substitute(b, ...forB)) as Bool);
  if (ctx.isTrue(await ctx.simplify(ctx.And(...same)))) return;
  for (const [k, each] of same.entries()) {
    const [a, forA] = pairs[k]!;
    const inputs = forA.map(([term, value]) => `${term.sexpr()} = ${value.sexpr()}`).join();
    expect((await ctx.simplify(each)).sexpr(), `${a.sexpr()} for ${inputs}`).toBe('true');
  }
  expect.unreachable();
};
/** Each pair of values, or each value for a formula without y. */
const pairsOf = (formula: Bool) =>
  doubles.flatMap((a) => (formula.sexpr().includes('y') ? doubles : [0]).map((b) => [a, b] as const));
const orders = ['<', '<=', '>', '>='] as const;

test('the sign of a difference and of a square root is an order', async () => {
  const minusOf = (a: FP, b: FP) => a.sub(ctx.FloatRM.RNE(), b);
  for (const op of orders)
    for (const formula of [
      fp.compare(op, minusOf(x, y), float(0))!,
      fp.compare(op, float(-0), minusOf(x, y))!,
      fp.compare(op, x.sqrt(ctx.FloatRM.RNE()), float(0))!,
      fp.compare(op, ctx.If(x.lt(y), minusOf(y, x), float(0)) as FP, float(0))!,
      fp.compare('===', minusOf(x, y), float(0))!,
      fp.compare('===', x, x)!,
    ]) {
      const { formulas, safe: needed } = restate(ctx, [formula])!;
      expect(needed).toEqual([]);
      expect(formulas[0]!.sexpr()).not.toMatch(/fp\.(?:sub|sqrt)/);
      const rows = pairsOf(formula).map(([a, b]): Values => [
        [x, float(a)],
        [y, float(b)],
      ]);
      await agree(rows.map((row) => [formula, row, formulas[0]!, row]));
    }
}, 60_000);

test('a value that is `===` to a literal is that literal', async () => {
  for (const literal of doubles)
    for (const formula of [fp.compare('===', x, float(literal))!, fp.compare('===', float(literal), x)!]) {
      const changed = restate(ctx, [formula])?.formulas[0];
      expect(!!changed, String(literal)).toBe(literal !== 0);
      if (changed) {
        expect(changed.sexpr()).not.toMatch(/leq|geq/);
        const rows = doubles.map((a): Values => [[x, float(a)]]);
        await agree(rows.map((row) => [formula, row, changed, row]));
      }
    }
}, 60_000);

test('a literal divided by a value is infinite for the small values of one sign', async () => {
  const over = (a: FP, b: FP) => a.div(ctx.FloatRM.RNE(), b);
  // For 1, the largest such value is 2 ** -1024. Its neighbor is the first with a finite quotient.
  const near = [2 ** -1024, 2 ** -1024 + Number.MIN_VALUE, 2 ** -1023, 2 ** -1024 - Number.MIN_VALUE];
  const inputs = [...doubles, ...near.flatMap((n) => [n, -n])];
  for (const k of [1, -1, 2, 0.1, Number.MIN_VALUE, Number.MAX_VALUE])
    for (const infinity of [Infinity, -Infinity])
      for (const formula of [
        fp.compare('===', over(float(k), x), float(infinity))!,
        fp.compare('===', over(float(k), x), over(float(1), float(infinity < 0 ? -0 : 0)))!,
        fp.compare('===', over(float(1), float(0)).neg(), over(float(k), x))!,
        over(float(k), x).eq(float(infinity)),
      ]) {
        const changed = restate(ctx, [formula])!.formulas[0]!;
        expect(changed.sexpr()).not.toMatch(/fp\.div/);
        const rows = inputs.map((a): Values => [[x, float(a)]]);
        await agree(rows.map((row) => [formula, row, changed, row]));
      }
  // 0 / 0 is NaN, and an infinity divided by any number is infinite.
  for (const k of [0, Infinity, NaN])
    expect(restate(ctx, [over(float(k), x).eq(float(Infinity))]), String(k)).toBeUndefined();
}, 60_000);

test('another rounding mode keeps its difference', () => {
  expect(restate(ctx, [x.sub(ctx.FloatRM.RTP(), y).lt(0)])).toBeUndefined();
});

describe('converted integers', () => {
  const restates = async (formula: Bool, rows: Values[]) => {
    const { formulas, safe: needed } = restate(ctx, [formula])!;
    expect(formulas[0]!.sexpr()).not.toMatch(/int_to_bv/);
    const yes = ctx.Bool.val(true);
    await agree([
      ...rows.map((row): [Bool, Values, Bool, Values] => [formula, row, formulas[0]!, row]),
      ...needed.flatMap((each) => rows.map((row): [Bool, Values, Bool, Values] => [each, row, yes, []])),
    ]);
  };
  const flags = [true, false];

  test('compare with literals as integers', async () => {
    const value = fp.promote(i, i.eq(0).and(minus));
    const rows = [0, 1, -1, 2 ** 31, 2 ** 53 - 1].flatMap((n) =>
      flags.map((flag): Values => [
        [i, ctx.Int.val(n)],
        [minus, ctx.Bool.val(flag)],
      ]),
    );
    for (const literal of doubles)
      for (const formula of [
        ...orders.map((op) => fp.compare(op, value, float(literal))!),
        fp.compare('>', float(literal), value.neg())!,
        fp.compare('===', value.abs(), float(literal))!,
        value.eq(float(literal)),
      ])
        await restates(formula, rows);
  }, 60_000);

  test('compare with each other as integers', async () => {
    const [a, b] = [fp.promote(i, i.eq(0).and(minus)), ctx.If(c, fp.promote(j), float(3)) as FP];
    const rows = integers.flatMap((n) =>
      integers.flatMap((m) =>
        flags.map((flag): Values => [
          [i, ctx.Int.val(n)],
          [j, ctx.Int.val(m)],
          [c, ctx.Bool.val(flag)],
          [minus, ctx.Bool.val(flag)],
        ]),
      ),
    );
    for (const op of [...orders, '===', 'is']) await restates(fp.compare(op, a, b)!, rows);
  }, 60_000);

  test('have a sign and are never NaN, infinite or a fraction', async () => {
    const a = fp.promote(i, i.eq(0).and(minus));
    const whole = fp.classify('isInteger', fp.floating(fp.promote(i)));
    const rows = integers.flatMap((n) =>
      flags.map((flag): Values => [
        [i, ctx.Int.val(n)],
        [minus, ctx.Bool.val(flag)],
      ]),
    );
    for (const formula of [a.isNaN(), a.isInf(), a.isZero(), a.isNegative(), a.isPositive(), whole])
      await restates(formula, rows);
    const sum = fp.promote(i).add(ctx.FloatRM.RNE(), float(0.5));
    expect(restate(ctx, [fp.compare('===', sum, sum)!])!.formulas[0]!.sexpr()).not.toContain('fp');
  }, 60_000);

  test('equal another float64 only as the same value', async () => {
    const formula = fp.compare('===', fp.promote(i, i.eq(0).and(minus)), x)!;
    const { formulas } = restate(ctx, [formula])!;
    const rows = integers.flatMap((n) =>
      doubles.flatMap((a) =>
        flags.map((flag): Values => [
          [i, ctx.Int.val(n)],
          [x, float(a)],
          [minus, ctx.Bool.val(flag)],
        ]),
      ),
    );
    await agree(rows.map((row) => [formula, row, formulas[0]!, row]));
  }, 60_000);

  // 2^54 has the last 54 bits of 0. As an integer it is larger than 1, so the rule must not decide the comparison.
  test('say nothing for an integer that is not safe', async () => {
    const formula = fp.promote(i).lt(1);
    const { formulas, safe: needed } = restate(ctx, [formula])!;
    expect(needed.map((each) => each.sexpr())).toEqual([safe(i).sexpr()]);
    const solver = new ctx.Solver();
    try {
      solver.add(formulas[0]!, i.eq(2n ** 54n));
      expect(await solver.check()).toBe('sat');
      solver.add(...needed);
      expect(await solver.check()).toBe('unsat');
    } finally {
      solver.release();
    }
    // Two comparisons with the same test as integers can still differ there.
    const two = restate(ctx, [fp.promote(i).lt(1), fp.promote(i).lt(0.5)])!.formulas;
    expect(new Set(two.map((each) => /#unsafe\d+/.exec(each.sexpr())![0])).size).toBe(2);
  });

  test('need no test for a value that is 0 where it is not safe', () => {
    const cut = ctx.If(safe(i), i, ctx.Int.val(0)) as Arith;
    expect(restate(ctx, [fp.promote(cut).ge(0)])!.safe).toEqual([]);
  });

  test('under a quantifier only change if they are known to be safe', () => {
    const cut = ctx.If(safe(i), i, ctx.Int.val(0)) as Arith;
    expect(restate(ctx, [ctx.ForAll([i], fp.promote(i).ge(0))])).toBeUndefined();
    const { formulas } = restate(ctx, [
      ctx.ForAll([i], fp.promote(cut).ge(0)),
      ctx.Exists([i], fp.promote(cut).le(j.eq(0) ? 1 : 2)),
    ])!;
    expect(formulas.map((each) => each.sexpr()).join()).not.toContain('to_fp');
    expect(formulas.map((each) => each.sexpr().slice(0, 7))).toEqual(['(forall', '(exists']);
  });
});

describe('the order of float64 values', () => {
  test('has one place for each value', () => {
    for (const value of doubles) expect(valueAt(placeOf(value))).toBe(value);
    const sorted = edges.toSorted((a, b) => a - b || Number(Object.is(b, -0)) - Number(Object.is(a, -0)));
    for (const [k, value] of sorted.entries())
      if (k) expect(placeOf(value) > placeOf(sorted[k - 1]!), `${sorted[k - 1]} < ${value}`).toBe(true);
    expect(valueAt(placeOf(-Infinity) - 1n)).toBeNaN();
  });

  test('says the same about comparisons, choices, signs and NaN', async () => {
    const choice = ctx.If(x.isNaN(), y, x) as FP;
    for (const formula of [
      ...[...orders, '===', 'is'].map((op) => fp.compare(op, x, y)!),
      ...orders.map((op) => fp.compare(op, x.neg(), choice)!),
      x.abs().eq(y),
      x.neg().eq(y),
      x.isInf(),
      x.isZero(),
      x.isNegative().or(y.isPositive()),
      x.ge(-0),
    ]) {
      const { formulas, places } = ordered(ctx, [formula])!;
      await agree(
        pairsOf(formula).map(([a, b]) => [
          formula,
          [
            [x, float(a)],
            [y, float(b)],
          ],
          formulas[0]!,
          places.map(([value, place]) => [place, ctx.Int.val(placeOf(value.eqIdentity(x) ? a : b))]),
        ]),
      );
    }
  }, 60_000);

  test('covers the elements of arrays, also under a quantifier', async () => {
    const xs = ctx.Array.const('xs', ctx.Int.sort(), ctx.Float.sort64());
    const sorted = ctx.ForAll([i], i.ge(0).implies((xs.select(i) as FP).le(xs.select(i.add(1)) as FP)));
    const { formulas } = ordered(ctx, [sorted, (xs.select(2) as FP).lt(xs.select(0) as FP)])!;
    const solver = new ctx.Solver();
    try {
      solver.add(...formulas);
      expect(await solver.check()).toBe('unsat');
    } finally {
      solver.release();
    }
  });

  test('abstract arithmetic preserves congruence, operand order, distinct operators and signed zeros', async () => {
    const solve = async (...facts: Bool[]) => {
      const solver = new ctx.Solver();
      try {
        solver.add(...ordered(ctx, facts, true)!.formulas);
        return await solver.check();
      } finally {
        solver.release();
      }
    };
    const rm = ctx.FloatRM.RNE();
    expect(await solve(x.eq(y), x.sqrt(rm).eq(y.sqrt(rm)).not())).toBe('unsat');
    expect(await solve(x.eq(float(0)), y.eq(float(-0)), float(1).div(rm, x).eq(float(1).div(rm, y)).not())).toBe('sat');
    expect(await solve(x.add(rm, y).eq(x.sub(rm, y)).not())).toBe('sat');
    expect(await solve(x.div(rm, y).eq(y.div(rm, x)).not())).toBe('sat');
    expect(await solve(x.add(rm, y).eq(x.add(ctx.FloatRM.RTP(), y)).not())).toBe('sat');
    expect(ordered(ctx, [x.lt(y)], true)).toBeUndefined();
  });

  test('the facts about rounding are true for each pair of edge cases', async () => {
    const place = (value: number) => ctx.Int.val(placeOf(value));
    const calculations = [...operations, ['sqrt', Math.sqrt] as const];
    const near = [...sizes, Number.MIN_VALUE, 1 - Number.EPSILON / 2, 2 ** -54, 1 / 3, Number.MAX_VALUE, Infinity];
    const values = [...near.flatMap((a) => [a, -a]), NaN];
    const facts = calculations.flatMap(([op, calculate]) =>
      values.flatMap((a) =>
        (op === 'sqrt' ? [0] : values).map((b) => {
          const all = ctx.And(...roundingFacts(op as Operation, place(calculate(a, b)), place(a), place(b)));
          return [`${a} ${op} ${b}`, all] as const;
        }),
      ),
    );
    if (ctx.isTrue(await ctx.simplify(ctx.And(...facts.map(([, fact]) => fact))))) return;
    for (const [name, fact] of facts) expect((await ctx.simplify(fact)).sexpr(), name).toBe('true');
    expect.unreachable();
  }, 60_000);

  test('the actual results stay possible when arithmetic is abstract', async () => {
    let state = 7;
    const random = (below: number) => (state = nextState(state)) % below;
    const values = [...sizes, 0.1, 5, Number.MIN_VALUE, 1e200, Infinity].flatMap((a) => [a, -a]);
    const rm = ctx.FloatRM.RNE();
    // An expression as a term and as its value for the values of the inputs.
    type Made = [FP, number];
    const make = (depth: number, inputs: Made[]): Made => {
      const kind = depth ? random(9) : 0;
      if (kind < 2) return inputs[random(inputs.length)]!;
      if (kind === 2) {
        const value = values[random(values.length)]!;
        return [float(value), value];
      }
      const [a, m] = make(depth - 1, inputs);
      const [b, n] = make(depth - 1, inputs);
      if (kind === 3) return [a.sqrt(rm), Math.sqrt(m)];
      if (kind === 4) return [ctx.If(a.lt(b), a, b.neg()) as FP, m < n ? m : -n];
      if (kind === 5) return [a.add(rm, b), m + n];
      if (kind === 6) return [a.sub(rm, b), m - n];
      return kind === 7 ? [a.mul(rm, b), m * n] : [a.div(rm, b), m / n];
    };
    for (let round = 0; round < 150; round++) {
      const [a, b] = [values[random(values.length)]!, values[random(values.length)]!];
      const [m, n] = [random(9) - 4, random(3) ? random(9) - 4 : 2 ** 53 - 1];
      const inputs: Made[] = [
        [x, a],
        [y, b],
        [fp.promote(i), m],
        [fp.promote(j), n],
      ];
      const [term, value] = make(4, inputs);
      const known = [x.eq(float(a)), y.eq(float(b)), i.eq(m), j.eq(n)];
      // The bounds give ranges, and one of them is strict.
      const bounds = [x.ge(a), ctx.Or(x.gt(a), y.lt(b)).not(), y.le(Math.max(b, 1)), x.gt(Math.min(a, -1) * 2)];
      const facts = [...known, ...(a > -Infinity ? bounds : []), term.eq(float(value))];
      const found = ordered(ctx, facts, true);
      if (!found) continue;
      const solver = new ctx.Solver();
      try {
        solver.add(...found.formulas);
        expect(await solver.check(), `${term.sexpr()} for ${[a, b, m, n].join()}`).toBe('sat');
      } finally {
        solver.release();
      }
    }
  }, 60_000);

  test('an attempt in a context of its own makes no terms in the other one', async () => {
    // Nothing is freed in a new context, so the next term gets the next id.
    const own = await contexts.create();
    const z = own.Float.const('z', own.Float.sort64());
    const goal = z.mul(own.FloatRM.RNE(), z).ge(0).or(z.isNaN()).not();
    const next = () => own.FreshConst(own.Int.sort()).id();
    const [first, second] = [next(), next()];
    const answer = await contexts.aside([goal], async (copies, other) => {
      expect(other).not.toBe(own);
      expect(copies.map((copy) => copy.sexpr())).toEqual([goal.sexpr()]);
      const solver = new other.Solver();
      solver.add(...ordered(other, copies, true)!.formulas);
      return solver.check();
    });
    expect(answer).toBe('unsat');
    expect(next() - second).toBe(second - first);
  });

  test('the facts about roots, factors and whole numbers end at their limits', async () => {
    const rm = ctx.FloatRM.RNE();
    const answer = async (formulas: Bool[] | undefined) => {
      const solver = new ctx.Solver();
      try {
        solver.add(...formulas!);
        return await solver.check();
      } finally {
        solver.release();
      }
    };
    const between = (z: FP, min: number, max: number) => [z.ge(min), z.le(max)];
    const root = x.mul(rm, x).add(rm, y.mul(rm, y)).sqrt(rm);
    const share = (least: number) =>
      answer(ordered(ctx, [...between(x, least, 1), ...between(y, 0, 1), x.div(rm, root).gt(1)], true)?.formulas);
    expect(await share(2 ** -511)).toBe('unsat');
    const small = 7.916116223513856e-155;
    expect(small / Math.sqrt(small * small)).toBeGreaterThan(1);
    expect(await share(small)).toBe('sat');

    const product = (most: number, least: number) =>
      answer(approximate(ctx, [...between(x, 0, most), ...between(y, least, 60), x.mul(rm, y).ge(y)]));
    expect(await product(1 - 2 ** -53, 1)).toBe('unsat');
    expect(await product(1, 1)).toBe('sat');
    expect(await product(1 - 2 ** -53, 0)).toBe('sat');

    // The binary64 approximation to one third is below the exact fraction. The quotient rounds to 3.
    const quotient = x.div(rm, float(1 / 3));
    expect(
      await answer(
        approximate(ctx, [
          ...between(x, 1, 2),
          x.toReal().eq(1),
          fp.classify('isInteger', fp.floating(quotient)),
          quotient.toReal().eq(3),
        ]),
      ),
    ).toBe('sat');

    const whole = fp.classify('isInteger', fp.floating(x));
    const step = (most: number, ...facts: Bool[]) =>
      answer(approximate(ctx, [...facts, ...between(x, 0, most), x.add(rm, 1).le(x)]));
    expect(await step(2 ** 53 - 2, whole)).toBe('unsat');
    expect(2 ** 53 + 1).toBe(2 ** 53);
    expect(await step(2 ** 53, whole)).toBe('sat');
    // Even for fractions, adding 1 below this bound always increases x. It need not increase
    // it by exactly 1. Compare the real difference to distinguish integer and fractional inputs.
    const short = (...facts: Bool[]) =>
      answer(approximate(ctx, [...facts, ...between(x, 0, 1), x.add(rm, 1).toReal().lt(x.toReal().add(1))]));
    expect(await short(whole)).toBe('unsat');
    expect(0.4 + 1 - 0.4).toBeLessThan(1);
    expect(await short()).toBe('sat');
  });

  test('the actual results stay possible with real numbers and rounding errors', async () => {
    let state = 11;
    const random = (below: number) => (state = nextState(state)) % below;
    const rm = ctx.FloatRM.RNE();
    const real = (value: number) => ctx.Real.val(fraction(value)) as unknown as Arith;
    // Numbers of any size, and some with the same exponent.
    const any = () => {
      const size = (1 + random(2 ** 30) / 2 ** 30) * 2 ** (random(3) ? random(8) - 4 : random(2098) - 1074);
      const chosen = random(3) ? size : random(2) ? Math.trunc(size) : 2 ** 53 + 1 - random(4);
      return random(2) ? chosen : -chosen;
    };
    type Made = [FP, number];
    const make = (depth: number, inputs: Made[]): Made => {
      const kind = depth ? random(11) : 0;
      if (kind < 2) return inputs[random(inputs.length)]!;
      const [a, m] = make(depth - 1, inputs);
      const method = (['floor', 'ceil', 'trunc'] as const)[kind - 8];
      if (method) return [fp.math(ctx, method, [a])!, Math[method](m)];
      const [b, n] = make(depth - 1, inputs);
      if (kind === 2) return [ctx.If(a.lt(b), a.abs(), b.neg()) as FP, m < n ? Math.abs(m) : -n];
      if (kind === 3) return [a.add(rm, b), m + n];
      if (kind === 4) return [a.sub(rm, b), m - n];
      return kind < 7 ? [a.mul(rm, b), m * n] : [a.div(rm, inputs[2]![0]), m / inputs[2]![1]];
    };
    let stated = 0;
    for (let round = 0; round < 300; round++) {
      const [a, b, k] = [any(), any(), any()];
      const [term, value] = make(3, [
        [x, a],
        [y, b],
        [float(k), k],
      ]);
      const around = (z: FP, v: number) => [z.ge(v - Math.abs(v) * random(4)), z.le(v + Math.abs(v) * random(4))];
      const bounds = [...around(x, a), ...around(y, b)];
      // The value of each input is given as a real number, so the ranges do not have it.
      const given = [x.toReal().eq(real(a)), y.toReal().eq(real(b)), a <= b ? x.le(y) : y.le(x)];
      if (Number.isInteger(a)) given.push(fp.classify('isInteger', fp.floating(x)));
      if (Number.isInteger(b)) given.push(fp.classify('isInteger', fp.floating(y)));
      const claim = Number.isFinite(value) ? term.toReal().eq(real(value)) : term.isInf().or(term.isNaN());
      const found = approximate(ctx, [...bounds, ...given, claim]);
      if (!found) continue;
      stated++;
      const solver = new ctx.Solver();
      try {
        solver.add(...found);
        expect(await solver.check(), `${term.sexpr()} for ${[a, b, k].join()}`).toBe('sat');
      } finally {
        solver.release();
      }
    }
    expect(stated).toBeGreaterThan(100);
  }, 60_000);

  test('abstract arithmetic keeps what does not depend on a quantifier, and leaves out what it cannot say', async () => {
    const rm = ctx.FloatRM.RNE();
    const xs = ctx.Array.const('xs', ctx.Int.sort(), ctx.Float.sort64());
    const at = (index: Arith) => xs.select(index) as FP;
    const rule = ctx.ForAll([i], at(i).mul(rm, at(i)).le(at(i)));
    const other = ctx.ForAll([x], x.lt(y));
    const stored = (xs.store(0, x).select(j) as FP).lt(1);
    const goal = at(j).mul(rm, at(j)).le(at(j)).not();
    const { formulas } = ordered(ctx, [rule, other, stored, goal], true)!;
    expect(formulas.map((each) => each.sexpr()).join()).not.toMatch(/fp\.|FloatingPoint/);
    const solver = new ctx.Solver();
    try {
      solver.add(...formulas);
      expect(await solver.check()).toBe('unsat');
    } finally {
      solver.release();
    }
  });
  test('abstract arithmetic keeps the elements of a changed array', async () => {
    const rm = ctx.FloatRM.RNE();
    const xs = ctx.Array.const('xs', ctx.Int.sort(), ctx.Float.sort64());
    const changed = (value: FP) => ctx.If(c, xs.store(i, value), xs) as typeof xs;
    const at = (array: typeof xs, index: Arith) => array.select(index) as FP;
    const sum = x.add(rm, y);
    const [first, last] = [at(changed(sum), j), at(changed(x), i)];
    // Reading through a conditional write only skips arithmetic at a provably different index.
    const read = (index: Arith) => ctx.If(index.eq(2).and(c), sum, x) as FP;
    const answers: [Bool[], string][] = [
      [[i.gt(j), first.eq(at(xs, j)).not()], 'unsat'],
      [[c, read(ctx.Int.val(2)).eq(x).not()], 'sat'],
      [[c, read(i).eq(x).not()], 'sat'],
      [[first.eq(at(xs, j)).not()], 'sat'],
      [[c, last.eq(x).not()], 'unsat'],
      [[last.eq(x).not()], 'sat'],
      // The actual result is one that the abstract form allows.
      ...pairsOf(x.eq(y)).map(([a, b]): [Bool[], string] => [
        [c, i.eq(j), x.eq(float(a)), y.eq(float(b)), first.eq(float(a + b))],
        'sat',
      ]),
    ];
    for (const [formulas, answer] of answers) {
      const solver = new ctx.Solver();
      try {
        solver.add(...ordered(ctx, formulas, true)!.formulas);
        expect(await solver.check(), formulas.map((each) => each.sexpr()).join()).toBe(answer);
      } finally {
        solver.release();
      }
    }
    // Without `abstract`, a changed array has no such form.
    expect(ordered(ctx, [last.eq(x).not()])).toBeUndefined();
  }, 60_000);
  test('is not enough for a calculation, a function, another format or a bound float64', () => {
    const single = ctx.Float.const('single', ctx.Float.sort32());
    const sort = ctx.Float.sort64();
    const f = ctx.Function.declare('f', sort, sort);
    const g = ctx.Function.declare('g', sort, ctx.Int.sort());
    const xs = ctx.Array.const('xs', ctx.Int.sort(), sort);
    const nested = ctx.Array.const('nested', ctx.Int.sort(), ctx.Array.sort(ctx.Int.sort(), sort));
    for (const formula of [
      x.add(ctx.FloatRM.RNE(), y).lt(1),
      (f.call(x) as FP).lt(1),
      (g.call(x) as Arith).lt(1),
      single.isNaN(),
      xs.eq(xs.store(0, x)),
      (xs.store(0, x).select(i) as FP).lt(1),
      ((nested.select(0) as typeof xs).select(0) as FP).lt(1),
      ctx.ForAll([x], x.lt(y)),
    ])
      expect(ordered(ctx, [formula as Bool]), formula.sexpr()).toBeUndefined();
    expect(ordered(ctx, [i.lt(1)])).toBeUndefined();
  });
});

test('a query about float64 values alone has no integers, arrays, functions or quantifiers', () => {
  const f = ctx.Function.declare('f', ctx.Float.sort64(), ctx.Float.sort64());
  expect(onlyFloats([x.lt(y), c, x.toIEEEBV().uge(1n)])).toBe(true);
  for (const formula of [c, i.lt(1), (f.call(x) as FP).lt(1), ctx.ForAll([i], x.lt(y)), fp.promote(i).lt(1)])
    expect(onlyFloats([formula as Bool]), formula.sexpr()).toBe(false);
});

test('a safe float64 compares with a literal without its integer', async () => {
  const n = ctx.ToInt(x.toReal());
  const cut = ctx.If(safe(n), n, ctx.Int.val(0)) as Arith;
  const test = fp.classify('isSafeInteger', fp.floating(x));
  for (const k of [0, 7, -1, 2 ** 53 - 1])
    for (const [exact, plain] of [
      [cut.le(k), fp.compare('<=', x, float(k))!],
      [ctx.Int.val(k).lt(cut), fp.compare('<', float(k), x)!],
      [cut.eq(k), fp.compare('===', x, float(k))!],
    ] as const)
      for (const other of [plain, c]) {
        const formula = ctx.If(test, exact, other) as Bool;
        const [result] = restate(ctx, [formula])!.formulas;
        expect(result!.sexpr()).not.toContain('to_int');
        // The value of an integer that is made from NaN or an infinity is open, and the test excludes both.
        const rows = doubles
          .filter((a) => Number.isFinite(a))
          .map((a): Values => [
            [x, float(a)],
            [c, ctx.Bool.val(false)],
          ]);
        await agree(rows.map((row) => [formula, row, result!, row]));
      }
  // Another test or an integer that is not the one of x says nothing.
  expect(restate(ctx, [ctx.If(c, cut.le(7), x.le(float(7))) as Bool])).toBeUndefined();
  expect(restate(ctx, [ctx.If(test, i.le(7), x.le(float(7))) as Bool])).toBeUndefined();
});

test('without calls, each result of an unknown function is unknown', () => {
  const sort = ctx.Float.sort64();
  const f = ctx.Function.declare('f', sort, sort);
  const same = withoutCalls(ctx, [(f.call(x) as FP).lt(f.call(x) as FP)])!;
  expect(same[0]!.sexpr()).not.toContain('(f ');
  const [a, b] = same[0]!.children();
  expect(a!.eqIdentity(b!)).toBe(true);
  // A quantifier or an integer keeps the form.
  expect(withoutCalls(ctx, [ctx.ForAll([x], (f.call(x) as FP).lt(y))])).toBeUndefined();
  expect(withoutCalls(ctx, [(f.call(x) as FP).lt(y), i.lt(j)])).toBeUndefined();
  expect(withoutCalls(ctx, [x.lt(y)])).toBeUndefined();
});

test('without floats, each term about one is unknown', async () => {
  const xs = ctx.Array.const('xs', ctx.Int.sort(), ctx.Float.sort64());
  const f = ctx.Function.declare('f', ctx.Float.sort64(), ctx.Int.sort());
  const formulas = [
    i.lt(j),
    x.lt(y).or(i.eq(f.call(x) as Arith)),
    ctx.ForAll([i], i.ge(0)),
    ctx.ForAll([i], (xs.select(i) as FP).lt(y)),
    x.lt(y).not(),
  ];
  const rest = withoutFloats(ctx, formulas)!;
  expect(rest[0]!.eqIdentity(formulas[0]!) && rest[2]!.eqIdentity(formulas[2]!)).toBe(true);
  expect(rest.map((each) => each.sexpr()).join()).not.toMatch(/fp|FloatingPoint/);
  const answer = async (...facts: Bool[]) => {
    const solver = new ctx.Solver();
    try {
      solver.add(...facts);
      return await solver.check();
    } finally {
      solver.release();
    }
  };
  // Equal terms stay equal, and what a quantifier says about each variable is not one value for all of them.
  expect(await answer(rest[1]!, rest[4]!, i.gt(j))).toBe('sat');
  expect(await answer(...withoutFloats(ctx, [x.lt(y), x.lt(y).not()])!)).toBe('unsat');
  const some = ctx.Exists([i], (xs.select(i) as FP).lt(y).and(i.gt(3)));
  const others = ctx.Exists([i], (xs.select(i) as FP).lt(y).not());
  expect(await answer(...withoutFloats(ctx, [some, others])!)).toBe('sat');
  expect(withoutFloats(ctx, [i.lt(j)])).toBeUndefined();
});

test('simple values cover floats, their arrays and text', () => {
  const xs = ctx.Array.const('xs', ctx.Int.sort(), ctx.Float.sort64());
  const s = ctx.String.const('s');
  const first = (...formulas: Bool[]) =>
    simpleValues(ctx, formulas)
      .next()
      .value?.map(([term, value]: [Expr, Expr]) => `${term.sexpr()} = ${value.sexpr()}`.replaceAll(/\s+/g, ' '))
      .toSorted();
  const one = '(fp #b0 #b01111111111 #x0000000000000)';
  expect(first(ctx.ForAll([i], (xs.select(i) as FP).lt(x)), s.length().gt(0))).toEqual([
    's = ""',
    `x = ${one}`,
    `xs = ((as const (Array Int (_ FloatingPoint 11 53))) ${one})`,
  ]);
  // A discriminant can select a nonempty tag while all numeric fields are one.
  const tagged = simpleValues(ctx, [s.eq(ctx.String.val('rect')), x.gt(0)]);
  tagged.next();
  expect(tagged.next().value?.map(([t, v]: [Expr, Expr]) => [t.sexpr(), v.sexpr()])).toEqual([['x', one]]);
  expect(first(s.length().gt(0))).toEqual(['s = ""']);
  expect(first(i.lt(1))).toBeUndefined();
  // An integer counts if it becomes a float64, and then it only gets integers.
  expect(first(fp.promote(i).lt(x), j.lt(1))).toEqual(['i = 1', `x = ${one}`]);
  const given = [...simpleValues(ctx, [fp.promote(i).lt(1)])].map((row) => row.map(([, value]) => value.sexpr()));
  expect(given).toEqual([['1'], ['0'], ['2'], ['(- 1)'], ['3'], ['32']]);
  // Two inputs also get different values.
  const pairs = [...simpleValues(ctx, [x.lt(y)])].map((row) => row.map(([, value]) => value.sexpr()));
  expect(pairs.some(([a, b]) => a !== b)).toBe(true);
  // Among three, each also differs from the two others.
  const z = ctx.Float.const('z', ctx.Float.sort64());
  const rows = [...simpleValues(ctx, [x.lt(y), z.lt(0)])].map((row) => row.map(([, value]) => value.sexpr()));
  expect(rows.filter((row) => new Set(row).size === 2)).toHaveLength(6);
});

test('formulas without a rule or with too many terms keep their form', () => {
  expect(restate(ctx, [x.lt(y), i.lt(j)])).toBeUndefined();
  let long: Bool = x.sub(ctx.FloatRM.RNE(), y).lt(0);
  for (let k = 0; k < 21; k++) long = ctx.And(...Array.from({ length: 1000 }, (_, n) => i.eq(1000 * k + n)), long);
  expect(restate(ctx, [long])).toBeUndefined();
  expect(ordered(ctx, [long.and(x.lt(y))])).toBeUndefined();
  expect(onlyFloats([long])).toBe(false);
  expect(withoutFloats(ctx, [long])).toBeUndefined();
  expect([...simpleValues(ctx, [long])]).toEqual([]);
});

test('a plain NaN check shares the rounded product used in a sign test', () => {
  const product = (b: typeof y) => fp.arithmetic(ctx, '*', fp.floating(x), fp.floating(b))!;
  const plain = product(y);
  expect(fp.classify('isNaN', plain).eqIdentity(plain.z.isNaN())).toBe(true);
  const chosen = product(ctx.If(c, y, float(2)));
  expect(fp.classify('isNaN', chosen).eqIdentity(chosen.z.isNaN())).toBe(false);
});

test('NaN classification of products agrees with IEEE multiplication', async () => {
  for (const [a, b] of [
    [x, y],
    [x, ctx.If(c, y, float(1))],
  ] as const) {
    const product = fp.arithmetic(ctx, '*', fp.floating(a), fp.floating(b))!;
    const test = fp.classify('isNaN', product);
    const expected = a.mul(ctx.FloatRM.RNE(), b).isNaN();
    for (const useFactor of b === y ? [true] : [true, false]) {
      await agree(
        pairsOf(expected).map(([m, n]) => {
          const env: Values = [
            [x, float(m)],
            [y, float(n)],
            [c, ctx.Bool.val(useFactor)],
          ];
          return [test, env, expected, env];
        }),
      );
    }
  }
});

// The range of x is only wrong if it leaves out a value of x that some value of y allows.
test('a finite guard restricts only its own branch and operand', () => {
  const guard = x.isInf().or(x.isNaN()).not();
  const outside = x.abs().gt(1e6);
  const bounds = rangesOf(parts(outside.and(x.isNaN().not()).not()));
  expect(bounds(x)).toEqual({ min: -1e6, max: 1e6, mayNaN: true });
  const unrelated = rangesOf(parts(outside.and(y.isNaN().not()).not()));
  expect(unrelated(x).max).toBe(Infinity);
  const choose = (yes: FP, no: FP) => ctx.If(guard, yes, no) as FP;
  expect(bounds(choose(x, float(0)))).toEqual({ min: -1e6, max: 1e6, mayNaN: false });
  expect(bounds(choose(x, float(NaN))).mayNaN).toBe(true);
  expect(bounds(choose(y, float(0))).mayNaN).toBe(true);
  expect(bounds(choose(float(0), x)).mayNaN).toBe(true);
  expect(rangesOf([])(choose(x, float(0)))).toEqual({
    min: -Number.MAX_VALUE,
    max: Number.MAX_VALUE,
    mayNaN: false,
  });
});

test('a conditional gives only bounds that both arms require with the same polarity', () => {
  const upper = x.le(4);
  const lower = y.ge(0);
  const yes = upper.and(lower);
  const no = upper.and(lower.not());
  const range = rangesOf(parts(ctx.If(c, yes, no) as Bool));
  expect(range(x)).toEqual({ min: -Infinity, max: 4, mayNaN: false });
  expect(range(y)).toEqual({ min: -Infinity, max: Infinity, mayNaN: true });
  const negated = rangesOf(parts(ctx.If(c, upper.not().or(lower), upper.not().or(lower.not())) as Bool, false));
  expect(negated(x)).toEqual(range(x));
  expect(negated(y)).toEqual(range(y));
});

test('a range uses an implication only if the ranges decide its condition', () => {
  type Claim = [formula: Bool, holds: (a: number, b: number) => boolean];
  const not = ([formula, holds]: Claim): Claim => [formula.not(), (a, b) => !holds(a, b)];
  const both = ([f, m]: Claim, [g, n]: Claim): Claim => [f.and(g), (a, b) => m(a, b) && n(a, b)];
  const either = ([f, m]: Claim, [g, n]: Claim): Claim => [f.or(g), (a, b) => m(a, b) || n(a, b)];
  const implies = ([f, m]: Claim, [g, n]: Claim): Claim => [f.implies(g), (a, b) => !m(a, b) || n(a, b)];
  const about: Claim[] = [
    [y.isNaN(), (_, b) => Number.isNaN(b)],
    [y.isInf(), (_, b) => Math.abs(b) === Infinity],
    [y.isZero(), (_, b) => b === 0],
    ...[0, 1, NaN].flatMap((k): Claim[] => [
      [y.lt(float(k)), (_, b) => b < k],
      [y.le(float(k)), (_, b) => b <= k],
      [y.gt(float(k)), (_, b) => b > k],
      [y.ge(float(k)), (_, b) => b >= k],
    ]),
  ];
  const claims = [...about, ...about.map(not)];
  const limit: Claim = [x.le(1), (a) => a <= 1];
  const limits = [limit, not(limit), both(limit, [x.ge(0), (a) => a >= 0])];
  const values = [NaN, Infinity, 3, 1, 0.5, Number.MIN_VALUE, 0].flatMap((a) => [a, -a]);
  let [decided, open] = [0, 0];
  // `y >= 0 && y <= 1`, `y > 0 && y <= 1` and `y >= 0 && y < 1`
  for (const given of [...claims, both(about[6]!, about[8]!), both(about[5]!, about[8]!), both(about[6]!, about[7]!)])
    for (const condition of claims)
      for (const then of limits)
        for (const rule of [implies(condition, then), either(then, condition), not(both(not(then), condition))]) {
          const facts = [given, rule];
          const rangeOf = rangesOf(facts.flatMap(([formula]) => parts(formula)));
          for (const [t, at] of [
            [x, 0],
            [y, 1],
          ] as const) {
            const { min, max, mayNaN } = rangeOf(t);
            const contains = (value: number) =>
              Number.isNaN(value) ? mayNaN : placeOf(min) <= placeOf(value) && placeOf(value) <= placeOf(max);
            for (const a of values)
              for (const b of values)
                if (!contains([a, b][at]!) && facts.every(([, holds]) => holds(a, b)))
                  expect.unreachable(`${facts.map(([f]) => f.sexpr()).join()} allows x = ${a} and y = ${b}`);
          }
          if (rangeOf(x).mayNaN && rangeOf(x).max === Infinity && rangeOf(x).min === -Infinity) open++;
          else decided++;
        }
  expect(decided).toBeGreaterThan(100);
  expect(open).toBeGreaterThan(100);
}, 60_000);

test('a self comparison in a domain guard needs an input known to exclude NaN', () => {
  const bounds = x
    .le(x)
    .and(x.ge(x))
    .implies(y.ge(-4).and(y.le(4)));
  const result = (facts: Bool[]) => rangesOf([...facts, bounds].flatMap((fact) => parts(fact)))(y);
  expect(result([x.abs().le(100)])).toEqual({ min: -4, max: 4, mayNaN: false });
  expect(result([]).mayNaN).toBe(true);
  expect(result([x.gt(100).not()]).mayNaN).toBe(true);
});
