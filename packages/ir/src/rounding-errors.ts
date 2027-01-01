import { Z3_decl_kind as Op, type Arith, type Bool, type Context, type Expr as Z3Expr, type FP } from 'z3-solver';
import { safe } from './terms.js';
import * as fp from './float64.js';
import {
  arithmetic,
  comparisons,
  integral,
  isDouble,
  kindOf,
  nearest,
  parts,
  rangesOf,
  roundInput,
  withoutFloats,
} from './restate.js';

// The third way to state a query about rounded calculations, next to their bits and their order: as real numbers. A
// result with a finite range differs from the exact result by at most half the distance between two float64 values of
// the largest size in that range. That is linear, so Z3 adds up the errors of a formula without its bits.

type Fraction = { numerator: bigint; denominator: bigint };
/** The exact value of a finite float64, divided by 2^down. */
export function fraction(value: number, down = 0): Fraction {
  let numerator = value;
  let denominator = 1n << BigInt(down);
  // Doubling is exact, also for a subnormal value.
  while (!Number.isInteger(numerator)) {
    numerator *= 2;
    denominator *= 2n;
  }
  return { numerator: BigInt(numerator), denominator };
}

/**
 * The formulas with a real number for each float64 value that is a finite number for sure, and an unknown value for
 * everything else that is calculated from a float. That only adds models, so `unsat` is a proof.
 */
export function approximate(ctx: Context, formulas: Bool[]): Bool[] | undefined {
  const split = formulas.flatMap((formula) => parts(formula));
  const rangeOf = rangesOf(split);
  const integers = new Set(split.flatMap(([part, holds]) => (holds && fp.integerInput(part)?.id()) || []));
  const facts: Bool[] = [];
  let rounded = false;
  const reals = new Map<number, Arith | undefined>();
  const real = (value: number, down?: number) => ctx.Real.val(fraction(value, down)) as unknown as Arith;
  type Visit = (t: Z3Expr) => Z3Expr;

  const wholes = new Map<number, boolean>();
  /** Whether a finite value is a whole number for sure. */
  function isWhole(t: Z3Expr): boolean {
    let whole = wholes.get(t.id());
    if (whole === undefined) wholes.set(t.id(), (whole = findWhole(t)));
    return whole;
  }
  function findWhole(t: Z3Expr): boolean {
    const kind = kindOf(t)!;
    const op = arithmetic.get(kind);
    // Every float64 from 2^52 is whole, so rounding a whole number gives one.
    if (op === '+' || op === '-' || op === '*') return nearest(t) && isWhole(t.arg(1)) && isWhole(t.arg(2));
    return kind === Op.Z3_OP_FPA_ROUND_TO_INTEGRAL || integers.has(t.id()) || Number.isInteger(fp.constant(t as FP));
  }

  function realOf(t: FP, visit: Visit): Arith | undefined {
    if (!reals.has(t.id())) reals.set(t.id(), findReal(t, visit));
    return reals.get(t.id());
  }
  function findReal(t: FP, visit: Visit): Arith | undefined {
    if (!isDouble(t)) return;
    const { min, max, mayNaN } = rangeOf(t);
    if (mayNaN || !Number.isFinite(min) || !Number.isFinite(max)) return;
    if (min === max) return real(min);
    const kind = kindOf(t)!;
    const of = (i: number) => realOf(t.arg(i) as FP, visit);
    if (kind === Op.Z3_OP_FPA_NEG) return of(0)?.neg();
    if (kind === Op.Z3_OP_FPA_ABS) {
      const x = of(0);
      return x && (ctx.If(x.lt(0), x.neg(), x) as Arith);
    }
    const input = roundInput(t);
    if (input) {
      const x = realOf(input, visit);
      if (!x) return;
      rounded = true;
      const n = ctx.ToReal(ctx.FreshConst(ctx.Int.sort(), '#nearest') as Arith) as unknown as Arith;
      // Math.round breaks a tie toward positive infinity.
      facts.push(n.sub(x).le(real(0.5)), x.sub(n).lt(real(0.5)));
      return n;
    }
    if (kind === Op.Z3_OP_ITE) {
      const [yes, no] = [of(1), of(2)];
      if (yes && no) return ctx.If(visit(t.arg(0)) as Bool, yes, no) as Arith;
    }
    const whole = isWhole(t);
    const value = (whole
      ? ctx.ToReal(ctx.FreshConst(ctx.Int.sort(), '#whole') as Arith)
      : ctx.FreshConst(ctx.Real.sort(), '#real')) as unknown as Arith;
    facts.push(value.ge(real(min)), value.le(real(max)));
    const integer = fp.promoted(t);
    if (integer) {
      // Outside the safe range promotion can discard low bits, so leave the exact value open.
      const n = visit(integer) as Arith;
      facts.push(safe(n).implies(value.eq(ctx.ToReal(n))));
      rounded = true;
      return value;
    }
    const op = arithmetic.get(kind);
    if (kind === Op.Z3_OP_FPA_ROUND_TO_INTEGRAL) {
      rounded = true;
      const [mode, x] = [integral.get(kindOf(t.arg(0))!), of(1)];
      if (!mode || !x) return value;
      const down = mode === Math.floor ? ctx.Bool.val(true) : mode === Math.ceil ? ctx.Bool.val(false) : x.ge(0);
      facts.push(ctx.If(down, value.le(x).and(x.lt(value.add(1))), value.ge(x).and(x.gt(value.sub(1)))) as Bool);
      return value;
    }
    if (!op || op === 'sqrt' || !nearest(t)) return value;
    const [x, y] = [of(1), of(2)];
    const exact = x && y && exactly(op, t, x, y);
    if (exact) {
      rounded = true;
      // Rounding is monotone and fixes each representable endpoint. The error
      // bound alone would allow a tiny step past an endpoint, even at zero.
      if (op === '+') facts.push(y.ge(0).implies(value.ge(x)), y.le(0).implies(value.le(x)));
      if (op === '-') facts.push(x.ge(y).implies(value.ge(0)), x.le(y).implies(value.le(0)));
      if (op === '*') {
        const within = (a: Arith, b: Arith) =>
          a
            .ge(0)
            .and(b.ge(0))
            .and(b.le(1))
            .implies(value.ge(0).and(value.le(a)));
        facts.push(within(x, y), within(y, x));
      }
      // The exact result has at most the size of the largest result, 2^e <= size < 2^(e + 1). There two neighbors have the
      // distance 2^(e - 52). A sum of subnormal numbers is exact, and any other subnormal result is off by at most 2^-1075.
      const size = Math.max(Math.abs(min), Math.abs(max));
      // Below 2^53, a sum, difference or product of whole numbers is exact. A quotient may
      // have rounded to a whole number, even if a test says the result is whole.
      const error =
        op !== '/' && whole && size < 2 ** 53
          ? real(0)
          : real(size, 53).add(op === '*' || op === '/' ? real(Number.MIN_VALUE, 1) : 0);
      facts.push(value.sub(exact).le(error), exact.sub(value).le(error));
      // A factor below 1 is at most 1 - 2^-53, and y - y * 2^-53 rounds to a value below y if y is a normal number.
      if (op === '*') {
        const [a, b] = [rangeOf(t.arg(1)), rangeOf(t.arg(2))];
        if (a.max < 1 && b.min >= 1) facts.push(value.lt(y));
        if (b.max < 1 && a.min >= 1) facts.push(value.lt(x));
      }
    }
    return value;
  }
  /** The result without rounding, if it is linear, or a number within the planes that enclose a product. */
  function exactly(op: '+' | '-' | '*' | '/', t: FP, x: Arith, y: Arith): Arith | undefined {
    if (op === '+') return x.add(y);
    if (op === '-') return x.sub(y);
    const [a, b] = [rangeOf(t.arg(1)), rangeOf(t.arg(2))];
    if (b.min === b.max && (op === '*' || b.min !== 0)) return op === '*' ? x.mul(y) : (x.div(y) as Arith);
    if (op === '/') return;
    if (a.min === a.max) return x.mul(y);
    const product = ctx.FreshConst(ctx.Real.sort(), '#product') as unknown as Arith;
    // (x - p) * (y - q) has a known sign for each end p of the range of x and each end q of that of y.
    for (const p of [a.min, a.max])
      for (const q of [b.min, b.max]) {
        const plane = y
          .mul(real(p))
          .add(x.mul(real(q)))
          .sub(real(p).mul(real(q)));
        facts.push((p === a.min) === (q === b.min) ? product.ge(plane) : product.le(plane));
      }
    return product;
  }

  function known(t: Z3Expr, visit: Visit): Z3Expr | undefined {
    const tested = ctx.isBool(t) && fp.integerInput(t);
    if (tested && isWhole(tested) && realOf(tested, visit)) return ctx.Bool.val(true);
    if (!ctx.isApp(t) || !t.numArgs() || !isDouble(t.arg(0))) return;
    const x = realOf(t.arg(0) as FP, visit);
    if (!x) return;
    const kind = kindOf(t)!;
    if (kind === Op.Z3_OP_FPA_IS_NAN || kind === Op.Z3_OP_FPA_IS_INF) return ctx.Bool.val(false);
    if (kind === Op.Z3_OP_FPA_IS_ZERO) return x.eq(0);
    if (kind === Op.Z3_OP_FPA_TO_REAL) return x;
    const op = comparisons.get(kind);
    if (!op && kind !== Op.Z3_OP_EQ) return;
    const y = realOf(t.arg(1) as FP, visit);
    if (!y) return;
    // Both zeros are the real number 0, so equal reals say nothing about the sign of a zero.
    if (!op)
      return x.eq(y).and(
        x
          .eq(0)
          .not()
          .or(ctx.FreshConst(ctx.Bool.sort(), '#zero') as Bool),
      );
    return op === '<' ? x.lt(y) : op === '<=' ? x.le(y) : op === '>' ? x.gt(y) : x.ge(y);
  }

  const result = withoutFloats(ctx, formulas, known);
  return result && rounded ? [...result, ...facts] : undefined;
}
