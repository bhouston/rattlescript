import {
  Z3_decl_kind as Op,
  type Arith,
  type Bool,
  type Context,
  type Expr as Z3Expr,
  type FP,
  type IntNum,
  type SMTArray,
} from 'z3-solver';
import { corners, hull, operations, type Binary64Range } from './binary64-range.js';
import * as fp from './float64.js';
import {
  isNumber,
  rootOfSquare,
  roundingFacts,
  scaledByReciprocal,
  squareFactorGap,
  type Operation,
} from './rounding-facts.js';
import { safe } from './terms.js';

// Z3 turns a float64 into bits and an operation on it into a circuit. The rules here say the same in terms that it
// decides at once. The engine keeps its own formulas, and `answer.ts` asks these only if a query has no quick answer.
// `tests/restate.test.ts` compares each rule with the values that Z3 calculates for the original formula.

/** Larger formulas keep their form, because the walk would take longer than the solver may save. */
const maxTerms = 20_000;
class TooLarge extends Error {}

/** A float64 that is an integer, and whether it is -0. */
interface Whole {
  z: Arith;
  minus: Bool;
  /** Whether the integer is safe, unless its form says so. Only then is it equal to the float64. */
  when?: Bool;
}
type Comparison = '<' | '<=' | '>' | '>=';
export const comparisons = new Map<Op, Comparison>([
  [Op.Z3_OP_FPA_LT, '<'],
  [Op.Z3_OP_FPA_LE, '<='],
  [Op.Z3_OP_FPA_GT, '>'],
  [Op.Z3_OP_FPA_GE, '>='],
]);
const integerComparisons = new Map<Op, Comparison | '==='>([
  [Op.Z3_OP_LT, '<'],
  [Op.Z3_OP_LE, '<='],
  [Op.Z3_OP_GT, '>'],
  [Op.Z3_OP_GE, '>='],
  [Op.Z3_OP_EQ, '==='],
]);
const mirrored: Record<Comparison, Comparison> = { '<': '>', '<=': '>=', '>': '<', '>=': '<=' };

export const kindOf = (t: Z3Expr): Op | undefined => (t.ctx.isApp(t) ? t.decl().kind() : undefined);
export const isDouble = (t: Z3Expr): t is FP => t.ctx.isFP(t) && t.sort.ebits() === 11;
export const nearest = (t: Z3Expr) => t.arg(0).eqIdentity(t.ctx.FloatRM.RNE());
const compareInts = (op: Comparison, a: Arith, b: Arith): Bool =>
  op === '<' ? a.lt(b) : op === '<=' ? a.le(b) : op === '>' ? a.gt(b) : a.ge(b);

/** The float64 x of `project(x)` in the engine: the integer part of x if that is safe, and otherwise 0. */
function cutInteger(t: Z3Expr): { x: FP } | undefined {
  if (kindOf(t) !== Op.Z3_OP_ITE || !t.ctx.isInt(t)) return;
  const [test, n, other] = t.children() as [Bool, Arith, Arith];
  if (kindOf(n) !== Op.Z3_OP_TO_INT || !test.eqIdentity(safe(n)) || !t.ctx.isIntVal(other)) return;
  const real = n.arg(0);
  if (kindOf(real) !== Op.Z3_OP_FPA_TO_REAL || !isDouble(real.arg(0))) return;
  return { x: real.arg(0) as FP };
}

/** The same quantifier with a changed body, or the term itself. Each variable is a new constant in the meantime. */
function underBinder(t: Z3Expr, change: (body: Bool) => Bool): Z3Expr {
  const { ctx } = t;
  if (!ctx.isQuantifier(t) || t.is_lambda()) return t;
  const variables = Array.from({ length: t.num_vars() }, (_, i) => ctx.FreshConst(t.var_sort(i), '#bound'));
  // The last variable has the index 0.
  const body = ctx.substituteVars(t.body(), ...variables.toReversed()) as Bool;
  const changed = change(body);
  if (changed.eqIdentity(body)) return t;
  const bound = variables as [Z3Expr] as Parameters<Context['ForAll']>[0];
  return t.is_forall() ? ctx.ForAll(bound, changed) : ctx.Exists(bound, changed);
}

/** The term with other children of the same sorts. */
function withChildren(t: Z3Expr, change: (child: Z3Expr) => Z3Expr): Z3Expr {
  const pairs = t.children().flatMap((child): [Z3Expr, Z3Expr][] => {
    const next = change(child);
    return next.eqIdentity(child) ? [] : [[child, next]];
  });
  return pairs.length ? t.ctx.substitute(t, ...pairs) : t;
}

export interface Restated {
  formulas: Bool[];
  /** What a model has to satisfy to be one of the original formulas. A proof does not need it. */
  safe: Bool[];
}

/** Formulas with the same meaning and fewer calculations with float64 values, if a rule applies. */
export function restate(ctx: Context, formulas: Bool[]): Restated | undefined {
  const terms = new Map<number, Z3Expr>();
  const wholes = new Map<number, Whole | undefined>();
  const needed = new Map<number, Bool>();
  let binders = 0;
  let unsafe = 0;
  const no = ctx.Bool.val(false);
  const zero = ctx.Int.val(0);

  // An unsafe integer has another value than the float64 made from its last 54 bits, so nothing is said about it.
  // That only adds models. Another place already checks that the integer is safe.
  const where = (test: Bool, ...sides: Whole[]): Bool | undefined => {
    const when = sides.flatMap((side) => side.when ?? []);
    if (!when.length) return test;
    // One constant cannot stand for the answers for all values of a variable.
    if (binders) return;
    for (const each of when) needed.set(each.id(), each);
    // Two comparisons with the same test can differ for an unsafe integer, so each has a constant of its own.
    return ctx.If(ctx.And(...when), test, ctx.Bool.const('#unsafe' + unsafe++)) as Bool;
  };

  function wholeOf(x: FP): Whole | undefined {
    if (!wholes.has(x.id())) wholes.set(x.id(), findWhole(x));
    return wholes.get(x.id());
  }
  function findWhole(x: FP): Whole | undefined {
    if (!isDouble(x) || !ctx.isApp(x)) return;
    const value = fp.constant(x);
    if (value !== undefined)
      return Number.isSafeInteger(value)
        ? { z: ctx.Int.val(value), minus: ctx.Bool.val(Object.is(value, -0)) }
        : undefined;
    const z = fp.promoted(x);
    if (z) {
      // `project` in the engine gives 0 for an integer that is not safe.
      const cut = kindOf(z) === Op.Z3_OP_ITE && z.arg(0).eqIdentity(safe(z.arg(1) as Arith)) && ctx.isIntVal(z.arg(2));
      return { z, minus: no, ...(!cut && { when: safe(z) }) };
    }
    const kind = kindOf(x);
    if (kind === Op.Z3_OP_ITE) {
      const [yes, other] = [wholeOf(x.arg(1) as FP), wholeOf(x.arg(2) as FP)];
      if (!yes || !other) return;
      const test = visit(x.arg(0)) as Bool;
      const always = ctx.Bool.val(true);
      return {
        z: ctx.If(test, yes.z, other.z) as Arith,
        minus: ctx.If(test, yes.minus, other.minus) as Bool,
        ...((yes.when ?? other.when) && { when: ctx.If(test, yes.when ?? always, other.when ?? always) as Bool }),
      };
    }
    if (kind !== Op.Z3_OP_FPA_NEG && kind !== Op.Z3_OP_FPA_ABS) return;
    const inner = wholeOf(x.arg(0) as FP);
    return inner && kind === Op.Z3_OP_FPA_NEG
      ? { ...inner, z: inner.z.neg(), minus: inner.z.eq(0).and(inner.minus.not()) }
      : inner && { ...inner, z: ctx.If(inner.z.lt(0), inner.z.neg(), inner.z) as Arith, minus: no };
  }

  /** The largest size of a value that is a number, if its form gives one. */
  function limit(x: Z3Expr): number {
    if (!isDouble(x)) return Infinity;
    const value = fp.constant(x);
    if (value !== undefined) return Number.isNaN(value) ? Infinity : Math.abs(value);
    const inside = (i: number) => limit(x.arg(i));
    switch (kindOf(x)) {
      case Op.Z3_OP_FPA_TO_FP:
      case Op.Z3_OP_FPA_TO_FP_UNSIGNED: {
        const bits = x.children().at(-1)!;
        return x.numArgs() === 2 && ctx.isBitVec(bits) && bits.size() <= 64 ? 2 ** bits.size() : Infinity;
      }
      case Op.Z3_OP_FPA_NEG:
      case Op.Z3_OP_FPA_ABS:
        return inside(0);
      // Rounding at most doubles a result.
      case Op.Z3_OP_FPA_ADD:
      case Op.Z3_OP_FPA_SUB:
        return 2 * (inside(1) + inside(2));
      case Op.Z3_OP_FPA_MUL:
        return 2 * Math.max(inside(1), 1) * Math.max(inside(2), 1);
      case Op.Z3_OP_ITE:
        return Math.max(inside(1), inside(2));
      default:
        return Infinity;
    }
  }
  const finite = (x: Z3Expr) => limit(x) < 2 ** 1000;

  function compare(op: Comparison, a: FP, b: FP): Bool | undefined {
    if (!isDouble(a) || !isDouble(b)) return;
    if (a.eqIdentity(b)) return op === '<' || op === '>' ? no : (visit(a.isNaN()) as Bool).not();
    const [left, right] = [wholeOf(a), wholeOf(b)];
    if (left && right) return where(compareInts(op, left.z, right.z), left, right);
    const value = fp.constant(b);
    if (value === undefined) return fp.constant(a) === undefined ? undefined : compare(mirrored[op], b, a);
    if (Number.isNaN(value)) return no;
    if (left) {
      if (!Number.isFinite(value)) return ctx.Bool.val(value > 0 === (op === '<' || op === '<='));
      const bound = op === '<' || op === '>=' ? Math.ceil(value) : Math.floor(value);
      return where(compareInts(op, left.z, ctx.Int.val(BigInt(bound))), left);
    }
    const kind = kindOf(a);
    if (kind === Op.Z3_OP_ITE) {
      const arm = (i: number) => visit(fp.compare(op, a.arg(i) as FP, b)!) as Bool;
      return ctx.If(visit(a.arg(0)) as Bool, arm(1), arm(2)) as Bool;
    }
    if (value !== 0) return;
    // Even 1 / Number.MAX_VALUE is far above half the least subnormal.
    // A positive finite divisor preserves a whole dividend's comparison with zero.
    if (kind === Op.Z3_OP_FPA_DIV && nearest(a)) {
      const divisor = fp.constant(a.arg(2) as FP);
      const whole = wholeOf(a.arg(1) as FP);
      if (whole && divisor !== undefined && divisor > 0 && Number.isFinite(divisor))
        return where(compareInts(op, whole.z, ctx.Int.val(0)), whole);
    }
    // A square root is 0 only for 0 and -0, and at least 0 or NaN.
    if (kind === Op.Z3_OP_FPA_SQRT && nearest(a)) {
      const x = a.arg(1) as FP;
      return op === '<' ? no : (visit(op === '<=' ? x.isZero() : fp.compare(op, x, b)!) as Bool);
    }
    // Subnormal numbers make every difference that is not 0 round to one that is not 0 either. The difference of two
    // equal infinities is NaN.
    if (kind === Op.Z3_OP_FPA_SUB && nearest(a)) {
      const [x, y] = [a.arg(1) as FP, a.arg(2) as FP];
      const order = visit(fp.compare(op, x, y)!) as Bool;
      if (op === '<' || op === '>') return order;
      return order.and((visit(x.isInf()) as Bool).and(visit(x.eq(y)) as Bool).not());
    }
  }

  /**
   * `k / x` as an infinity, for a literal k. `1 / x === -Infinity` is the usual test for -0. It says only that x has
   * that sign and is small enough, so it needs no bits of a quotient.
   */
  function overflow(quotient: FP, value: number | undefined): Bool | undefined {
    if (value === undefined || Number.isFinite(value) || Number.isNaN(value)) return;
    if (kindOf(quotient) !== Op.Z3_OP_FPA_DIV || !nearest(quotient)) return;
    const [k, x] = [fp.constant(quotient.arg(1) as FP), quotient.arg(2) as FP];
    if (!k || !Number.isFinite(k)) return;
    const negative = k > 0 !== value > 0;
    const most = mostToOverflow(Math.abs(k));
    const small = fp.compare(negative ? '>=' : '<=', x, ctx.Float.val(negative ? -most : most, ctx.Float.sort64()))!;
    return (visit(negative ? x.isNegative() : x.isPositive()) as Bool).and(visit(small) as Bool);
  }

  function equal(a: FP, b: FP): Bool | undefined {
    const infinite = overflow(a, literalOf(b)) ?? overflow(b, literalOf(a));
    if (infinite) return infinite;
    const [left, right] = [wholeOf(a), wholeOf(b)];
    if (left && right) return where(left.z.eq(right.z).and(left.minus.eq(right.minus)), left, right);
    const [whole, other] = left ? [left, b] : [right, a];
    // The other value is a literal, but no safe integer. A larger one is not equal to 54 bits of an unsafe one.
    if (whole && fp.constant(other) !== undefined) return where(no, whole);
  }

  /** `a === b` as the engine writes it, where one side cannot be NaN. */
  function strictEquality(t: Z3Expr): Bool | undefined {
    if (t.numArgs() !== 2) return;
    const [first, second] = [t.arg(0), t.arg(1)];
    if (kindOf(first) !== Op.Z3_OP_FPA_LE || kindOf(second) !== Op.Z3_OP_FPA_GE) return;
    const [a, b] = [first.arg(0) as FP, first.arg(1) as FP];
    if (!isDouble(a) || !a.eqIdentity(second.arg(0)) || !b.eqIdentity(second.arg(1)) || a.eqIdentity(b)) return;
    const [left, right] = [wholeOf(a), wholeOf(b)];
    if (left && right) return where(left.z.eq(right.z), left, right);
    const [x, value] = [literalOf(a), literalOf(b)];
    // Z3 replaces a term that is equal to a literal. Only 0 is `===` to another value, and NaN to none.
    if (x !== undefined || value !== undefined) return x || value ? (visit(a.eq(b)) as Bool) : undefined;
    if (!finite(a) && !finite(b)) return;
    return (visit(a.eq(b)) as Bool).or((visit(a.isZero()) as Bool).and(visit(b.isZero()) as Bool));
  }

  /**
   * The engine compares the integer of a float64 with a safe literal where a test says that it is one, and the float64
   * elsewhere. Both are the comparison of the float64 there, which needs no conversion to an integer.
   */
  function projected(t: Z3Expr): Bool | undefined {
    const [test, exact, other] = t.children() as [Bool, Bool, Bool];
    const op = integerComparisons.get(kindOf(exact)!);
    if (!op) return;
    const literal = [0, 1].find((i) => ctx.isIntVal(exact.arg(i)));
    if (literal === undefined) return;
    const { x } = cutInteger(exact.arg(1 - literal)) ?? {};
    const value = Number((exact.arg(literal) as IntNum).value());
    if (!x || !Number.isSafeInteger(value) || !fp.classify('isSafeInteger', fp.floating(x)).eqIdentity(test)) return;
    const k = ctx.Float.val(value, ctx.Float.sort64());
    const same = (literal ? fp.compare(op, x, k) : fp.compare(op, k, x))!;
    return (same.eqIdentity(other) ? visit(same) : ctx.If(visit(test) as Bool, visit(same), visit(other))) as Bool;
  }

  function atom(t: Z3Expr): Bool | undefined {
    const kind = kindOf(t)!;
    if (kind === Op.Z3_OP_ITE && ctx.isBool(t)) return projected(t);
    const op = comparisons.get(kind);
    if (op) return compare(op, t.arg(0) as FP, t.arg(1) as FP);
    if (kind === Op.Z3_OP_AND) return strictEquality(t);
    if (kind === Op.Z3_OP_EQ && isDouble(t.arg(0))) return equal(t.arg(0) as FP, t.arg(1) as FP);
    const x = t.numArgs() ? (t.arg(0) as FP) : undefined;
    if (!x) return;
    if (kind === Op.Z3_OP_FPA_IS_NAN || kind === Op.Z3_OP_FPA_IS_INF) return finite(x) ? no : undefined;
    if (kind === Op.Z3_OP_OR && kindOf(x) === Op.Z3_OP_FPA_IS_ZERO) {
      const value = x.arg(0) as FP;
      if (isDouble(value) && fp.promoted(value) && fp.classify('isInteger', fp.floating(value)).eqIdentity(t))
        return ctx.Bool.val(true);
    }
    const whole = [Op.Z3_OP_FPA_IS_ZERO, Op.Z3_OP_FPA_IS_NEGATIVE, Op.Z3_OP_FPA_IS_POSITIVE].includes(kind)
      ? wholeOf(x)
      : undefined;
    if (!whole) return;
    if (kind === Op.Z3_OP_FPA_IS_ZERO) return where(whole.z.eq(zero), whole);
    const negative = whole.z.lt(0).or(whole.minus);
    return where(kind === Op.Z3_OP_FPA_IS_NEGATIVE ? negative : negative.not(), whole);
  }

  function visit(t: Z3Expr): Z3Expr {
    const known = terms.get(t.id());
    if (known) return known;
    if (terms.size > maxTerms) throw new TooLarge();
    let result: Z3Expr;
    if (ctx.isQuantifier(t)) {
      binders++;
      result = underBinder(t, (body) => visit(body) as Bool);
      binders--;
    } else result = ctx.isApp(t) ? (atom(t) ?? withChildren(t, visit)) : t;
    terms.set(t.id(), result);
    return result;
  }

  try {
    const changed = formulas.map((formula) => visit(formula) as Bool);
    if (changed.every((formula, i) => formula.eqIdentity(formulas[i]!))) return;
    return { formulas: changed, safe: [...needed.values()] };
  } catch (error) {
    if (error instanceof TooLarge) return;
    throw error;
  }
}

/** A literal, or a quotient of two such as `-(1 / 0)`. */
function literalOf(t: FP): number | undefined {
  const value = fp.constant(t);
  if (value !== undefined) return value;
  const kind = kindOf(t);
  if (kind === Op.Z3_OP_FPA_NEG) {
    const inner = literalOf(t.arg(0) as FP);
    return inner === undefined ? undefined : -inner;
  }
  if (kind !== Op.Z3_OP_FPA_DIV || !isDouble(t) || !nearest(t)) return;
  const [a, b] = [fp.constant(t.arg(1) as FP), fp.constant(t.arg(2) as FP)];
  return a === undefined || b === undefined ? undefined : a / b;
}

/** The largest x for which `k / x` is Infinity, for a positive k. That of a very small k is 0. */
function mostToOverflow(k: number): number {
  let [most, above] = [0n, top];
  while (above - most > 1n) {
    const middle = (most + above) / 2n;
    if (k / valueAt(middle) === Infinity) most = middle;
    else above = middle;
  }
  return valueAt(most);
}

/** The bits of Infinity, which are also its place in the order of the float64 values from 0 on. */
const top = 0x7ff0000000000000n;
const view = new DataView(new ArrayBuffer(8));
/** The place of a float64 in the order of all of them. 0 has the place 0 and -0 the place -1. NaN is above them. */
export function placeOf(value: number): bigint {
  if (Number.isNaN(value)) return top + 1n;
  view.setFloat64(0, value);
  const bits = view.getBigUint64(0);
  return bits < 1n << 63n ? bits : (1n << 63n) - 1n - bits;
}
/** The float64 at a place. */
export function valueAt(place: bigint): number {
  if (place > top || place < -top - 1n) return NaN;
  view.setBigUint64(0, place >= 0n ? place : (1n << 63n) - 1n - place);
  return view.getFloat64(0);
}

export interface Ordered {
  formulas: Bool[];
  /** The place of each float64 constant. */
  places: [value: FP, place: Arith][];
}

export const arithmetic = new Map<Op, Operation>([
  [Op.Z3_OP_FPA_ADD, '+'],
  [Op.Z3_OP_FPA_SUB, '-'],
  [Op.Z3_OP_FPA_MUL, '*'],
  [Op.Z3_OP_FPA_DIV, '/'],
  [Op.Z3_OP_FPA_SQRT, 'sqrt'],
]);

/** The rounding modes of Math.floor, Math.ceil and Math.trunc. */
export const integral = new Map<Op, (x: number) => number>([
  [Op.Z3_OP_FPA_RM_TOWARD_NEGATIVE, Math.floor],
  [Op.Z3_OP_FPA_RM_TOWARD_POSITIVE, Math.ceil],
  [Op.Z3_OP_FPA_RM_TOWARD_ZERO, Math.trunc],
]);

type Part = [part: Bool, holds: boolean];
/** The parts of a formula that all have to hold, and those that must not. */
export function parts(t: Bool, holds = true): Part[] {
  const kind = kindOf(t);
  if (kind === Op.Z3_OP_NOT) return parts(t.arg(0) as Bool, !holds);
  if (kind === (holds ? Op.Z3_OP_AND : Op.Z3_OP_OR)) return t.children().flatMap((each) => parts(each as Bool, holds));
  if (kind === Op.Z3_OP_IMPLIES && !holds) return [...parts(t.arg(0) as Bool), ...parts(t.arg(1) as Bool, false)];
  return [[t, holds]];
}

/** The cases of a part of which at least one holds. */
function casesOf([t, holds]: Part): Part[] | undefined {
  const kind = kindOf(t);
  if (kind === Op.Z3_OP_IMPLIES && holds)
    return [
      [t.arg(0) as Bool, false],
      [t.arg(1) as Bool, true],
    ];
  if (kind === (holds ? Op.Z3_OP_OR : Op.Z3_OP_AND)) return t.children().map((each) => [each as Bool, holds]);
}

const anything: Binary64Range = { min: -Infinity, max: Infinity, mayNaN: true };
/** What is in both ranges. If nothing is, the formulas contradict each other, and then either range will do. */
function overlap(a: Binary64Range, b: Binary64Range): Binary64Range {
  // NaN as an end says that the value is no number.
  if (Number.isNaN(a.min) || Number.isNaN(b.min)) return hull([NaN]);
  const [min, max] = [Math.max(a.min, b.min), Math.min(a.max, b.max)];
  return { ...(placeOf(min) <= placeOf(max) ? { min, max } : a), mayNaN: a.mayNaN && b.mayNaN };
}

/** The value of a float64 literal or of a safe integer. */
function literal(t: Z3Expr): number | undefined {
  if (isDouble(t)) return fp.constant(t);
  const value = t.ctx.isIntVal(t) ? Number(t.value()) : NaN;
  return Number.isSafeInteger(value) ? value : undefined;
}

/** What a converted integer can be: an unsafe one gives the value of its last 54 bits. */
const converted: Binary64Range = { min: -(2 ** 53), max: 2 ** 53, mayNaN: false };

/** How many comparisons in a row a limit goes through. */
const maxPasses = 3;

/** Match the whole encoding, including the correction at negative half-integers. */
export function roundInput(t: FP): FP | undefined {
  if (kindOf(t) !== Op.Z3_OP_ITE || kindOf(t.arg(1)) !== Op.Z3_OP_FPA_ROUND_TO_INTEGRAL) return;
  const x = t.arg(1).arg(1) as FP;
  return fp.math(t.ctx, 'round', [x])?.eqIdentity(t) ? x : undefined;
}

/** The range of a float64 term, from the comparisons with literals that hold, also those of integers, and the ranges of its operands. */
export function rangesOf(facts: Part[]): (t: Z3Expr) => Binary64Range {
  const given = new Map<number, Binary64Range>();
  const less = new Set<string>();
  /** The pairs of float64 terms of which the first is at most the second. */
  const inOrder = new Set<string>();
  function add(t: Z3Expr, range: Binary64Range) {
    given.set(t.id(), overlap(given.get(t.id()) ?? anything, range));
    if (kindOf(t) === Op.Z3_OP_FPA_ABS) add(t.arg(0), { min: -range.max, max: range.max, mayNaN: range.mayNaN });
  }
  const partKey = ([part, holds]: Part) => (holds ? '' : '-') + part.id();
  function compared([part, holds]: Part) {
    // A split on signed zero can leave a bound unchanged in both arms.
    if (kindOf(part) === Op.Z3_OP_ITE) {
      const yes = new Set(parts(part.arg(1) as Bool, holds).map(partKey));
      for (const fact of parts(part.arg(2) as Bool, holds)) if (yes.has(partKey(fact))) compared(fact);
      return;
    }
    if (kindOf(part) === Op.Z3_OP_FPA_IS_ZERO && holds) add(part.arg(0), hull([-0, 0]));
    // An ordered comparison of abs(x) already implies !isNaN(x). Under negation,
    // the extra test from the engine must not hide the bound when NaN is possible.
    if (!holds && kindOf(part) === Op.Z3_OP_AND && part.numArgs() === 2) {
      const order = part.arg(0) as Bool;
      if (comparisons.has(kindOf(order)!)) {
        for (const value of order.children()) {
          if (kindOf(value) === Op.Z3_OP_FPA_ABS && (value.arg(0) as FP).isNaN().not().eqIdentity(part.arg(1))) {
            compared([order, false]);
            return;
          }
        }
      }
    }
    // If the ranges exclude all cases but one, that one holds, such as the limits of a cosine for a finite angle.
    const left = casesOf([part, holds])?.filter((each) => !excluded(each));
    if (left?.length === 1) parts(...left[0]!).forEach(compared);
    if (holds && kindOf(part) === Op.Z3_OP_FPA_LT) less.add(part.arg(0).id() + ':' + part.arg(1).id());
    const op = comparisons.get(kindOf(part)!) ?? integerComparisons.get(kindOf(part)!);
    if (!op || (op === '===' && !holds)) return;
    for (const [t, other, order] of [
      [part.arg(0), part.arg(1), op],
      [part.arg(1), part.arg(0), op === '===' ? op : mirrored[op]],
    ] as const) {
      const value = literal(other);
      // This is the equality of the values, which tells 0 from -0.
      if (order === '===') {
        if (value !== undefined && !Number.isNaN(value)) add(t, hull([value]));
        continue;
      }
      const below = (order === '<' || order === '<=') === holds;
      const strict = (order === '<' || order === '>') === holds;
      if (below && holds && isDouble(other)) inOrder.add(t.id() + ' ' + other.id());
      // The other side can be NaN if the comparison does not hold, and then that says nothing.
      const range = value === undefined && holds && isDouble(other) ? (given.get(other.id()) ?? anything) : undefined;
      const limit = range ? (below ? range.max : range.min) : value;
      if (limit === undefined || Number.isNaN(limit)) continue;
      // Comparisons take -0 for 0, so a limit of 0 includes both zeros, or none if it is strict.
      const end = limit === 0 ? (below === strict ? -0 : 0) : limit;
      const bound = strict ? valueAt(placeOf(end) + (below ? -1n : 1n)) : end;
      if (Number.isNaN(bound)) continue;
      // A comparison that does not hold can have NaN.
      add(t, { min: below ? -Infinity : bound, max: below ? bound : Infinity, mayNaN: !holds });
    }
  }
  const stated = new Set(facts.map(partKey));
  /** Whether the ranges or a fact say that a part of a formula cannot hold, or cannot fail. */
  function excluded([part, holds]: Part): boolean {
    if (stated.has(partKey([part, !holds]))) return true;
    const key = partKey([part, holds]);
    let result = checked.get(key);
    if (result === undefined) checked.set(key, (result = excludes([part, holds])));
    return result;
  }
  function excludes([part, holds]: Part): boolean {
    const cases = casesOf([part, holds]);
    if (cases) return cases.every(excluded);
    const all = parts(part, holds);
    if (all.length !== 1 || !all[0]![0].eqIdentity(part)) return all.some(excluded);
    const kind = kindOf(part);
    if (kind === (holds ? Op.Z3_OP_FALSE : Op.Z3_OP_TRUE)) return true;
    if (!part.ctx.isApp(part) || !part.numArgs() || !isDouble(part.arg(0))) return false;
    const x = rangeOf(part.arg(0));
    if (kind === Op.Z3_OP_FPA_IS_NAN) return holds && !x.mayNaN;
    if (kind === Op.Z3_OP_FPA_IS_INF) return holds && Number.isFinite(x.min) && Number.isFinite(x.max);
    const op = comparisons.get(kind!);
    if (!op) return false;
    const y = rangeOf(part.arg(1));
    const [low, high] = op === '<' || op === '<=' ? [x, y] : [y, x];
    const strict = op === '<' || op === '>';
    // A domain check may state x === x as x <= x && x >= x.
    if (!holds && !strict && part.arg(0).eqIdentity(part.arg(1)) && !x.mayNaN) return true;
    // A comparison with NaN does not hold.
    if (holds) return strict ? low.min >= high.max : low.min > high.max;
    return !x.mayNaN && !y.mayNaN && (strict ? low.max < high.min : low.max <= high.min);
  }
  const found = new Map<number, Binary64Range>();
  const checked = new Map<string, boolean>();
  // A limit goes from one term to the next, as in a <= b && b <= c && c <= 1.
  for (let pass = 0; pass < maxPasses; pass++) {
    facts.forEach(compared);
    found.clear();
    checked.clear();
  }
  function calculated(t: Z3Expr): Binary64Range {
    if (!isDouble(t)) return anything;
    const value = fp.constant(t);
    if (value !== undefined) return hull([value]);
    const integer = fp.promoted(t);
    if (integer) {
      const range = given.get(integer.id()) ?? anything;
      // Outside this range the integer may be unsafe. The converted value is never -0.
      const safe = Math.max(Math.abs(range.min), Math.abs(range.max)) < 2 ** 53;
      return safe ? { ...range, min: range.min || 0, mayNaN: false } : converted;
    }
    if (kindOf(t) === Op.Z3_OP_ITE && kindOf(t.arg(0)) === Op.Z3_OP_NOT) {
      const yes = t.arg(1) as FP;
      // corners includes the finite neighbours of both infinities. The fallback can still be NaN.
      if (yes.isInf().or(yes.isNaN()).not().eqIdentity(t.arg(0)))
        return hull([...corners(rangeOf(yes)).filter(Number.isFinite), ...corners(rangeOf(t.arg(2)))]);
    }
    const values = (i: number) => corners(rangeOf(t.arg(i)));
    if (kindOf(t) === Op.Z3_OP_ITE && kindOf(t.arg(0)) === Op.Z3_OP_OR) {
      const args = [t.arg(1) as FP, t.arg(2) as FP];
      for (const method of ['min', 'max'] as const) {
        if (fp.math(t.ctx, method, args)?.eqIdentity(t))
          return hull(values(1).flatMap((x) => values(2).map((y) => Math[method](x, y))));
      }
    }
    const kind = kindOf(t)!;
    const input = roundInput(t);
    if (input) return hull(corners(rangeOf(input)).map(Math.round));
    if (kind === Op.Z3_OP_ITE) return hull([...values(1), ...values(2)]);
    if (kind === Op.Z3_OP_FPA_ROUND_TO_INTEGRAL) {
      const toInteger = integral.get(kindOf(t.arg(0))!);
      if (toInteger) return hull(values(1).map(toInteger));
      // Every mode lies between the two directed roundings, also for signed zeros and infinities.
      return hull(values(1).flatMap((x) => [Math.floor(x), Math.ceil(x)]));
    }
    if (kind === Op.Z3_OP_FPA_NEG) return hull(values(0).map((x) => -x));
    if (kind === Op.Z3_OP_FPA_ABS) return hull(values(0).map(Math.abs));
    const op = arithmetic.get(kind);
    if (!op || !nearest(t)) return anything;
    if (op === 'sqrt') return hull(values(1).map(Math.sqrt));
    // A strict comparison excludes both NaN and a zero difference. The least
    // positive gap between binary64 values is itself representable.
    if (op === '-' && less.has(t.arg(2).id() + ':' + t.arg(1).id())) {
      const bound = rangeOf(t.arg(1)).max - rangeOf(t.arg(2)).min;
      return { min: Number.MIN_VALUE, max: Number.isNaN(bound) ? Infinity : bound, mayNaN: false };
    }
    const [apply, right] = [operations.get(op)!, values(2)];
    const range = hull(values(1).flatMap((x) => right.map((y) => apply(x, y))));
    // The difference of two values in order is not negative, but it can be -0 - 0, which is -0.
    return op === '-' && inOrder.has(t.arg(2).id() + ' ' + t.arg(1).id())
      ? overlap(range, { min: -0, max: Infinity, mayNaN: true })
      : range;
  }
  function rangeOf(t: Z3Expr): Binary64Range {
    let range = found.get(t.id());
    if (!range) found.set(t.id(), (range = overlap(calculated(t), given.get(t.id()) ?? anything)));
    return range;
  }
  return rangeOf;
}

/** The squares that a rounded sum adds, such as x * x and y * y in x * x + y * y. */
function squaresIn(sum: Z3Expr): Z3Expr[] {
  const found = new Set<number>();
  const squares: Z3Expr[] = [];
  const pending = [sum];
  for (let t = pending.pop(); t; t = pending.pop()) {
    const op = arithmetic.get(kindOf(t)!);
    if (found.has(t.id()) || !op || !nearest(t)) continue;
    found.add(t.id());
    if (op === '+') pending.push(t.arg(1), t.arg(2));
    if (op === '*' && t.arg(1).eqIdentity(t.arg(2))) squares.push(t);
  }
  return squares;
}

/** The most integers and literals for which the order as a float64 is stated. Each pair takes a fact. */
const maxCompared = 12;

/**
 * Compare, choose, negate and classify float64 values. Represent each value by an integer, its place in their order. A
 * place outside the range is NaN too. That only adds models with several NaN, so `unsat` is a proof.
 *
 * With `abstract`, for an attempt that can only prove, each other operation becomes a fresh function of its operands. The
 * actual operation is one of these functions, and the facts about rounding are true for it. An array with changed
 * elements becomes the array of their places with the same changes. A part of the formulas without such a form is left out.
 */
export function ordered(ctx: Context, formulas: Bool[], abstract = false): Ordered | undefined {
  class Calculates extends Error {}
  const terms = new Map<number, Z3Expr>();
  const places: Ordered['places'] = [];
  const int = ctx.Int.sort();
  const functions = new Map<string, ReturnType<typeof ctx.Function.fresh>>();
  const bounds = new Set<bigint>();
  const calculations: [t: FP, place: Arith][] = [];
  const integers: [z: Arith, place: Arith][] = [];
  let found = false;

  // Comparisons take -0 for 0.
  const plain = (a: Arith) => ctx.If(a.eq(-1), ctx.Int.val(0), a) as Arith;
  const compare = (op: Comparison, a: Arith, b: Arith) =>
    ctx.And(isNumber(a), isNumber(b), compareInts(op, plain(a), plain(b)));
  const mirror = (a: Arith) => ctx.Int.val(-1).sub(a);

  const arrays = new Map<number, Z3Expr>();
  let changed = false;
  /** The places of the elements. */
  function array(t: Z3Expr): Z3Expr {
    let result = arrays.get(t.id());
    if (!result) arrays.set(t.id(), (result = changedArray(t)));
    return result;
  }
  function changedArray(t: Z3Expr): Z3Expr {
    const kind = kindOf(t);
    if (abstract && (kind === Op.Z3_OP_STORE || kind === Op.Z3_OP_ITE)) {
      changed = true;
      if (kind === Op.Z3_OP_ITE) return ctx.If(visit(t.arg(0)) as Bool, array(t.arg(1)), array(t.arg(2)));
      return (array(t.arg(0)) as SMTArray).store(visit(t.arg(1)) as Arith, visit(t.arg(2)) as Arith);
    }
    if (kind !== Op.Z3_OP_UNINTERPRETED || t.numArgs()) throw new Calculates();
    return ctx.Const('#places ' + String(t.decl().name()), ctx.Array.sort(int, int));
  }
  /** Whether an array has float64 elements at integer positions. */
  const hasDoubles = (t: Z3Expr) => {
    if (!ctx.isArray(t)) return false;
    const { sort } = t as SMTArray;
    return ctx.isFPSort(sort.range());
  };

  function call(key: string, operands: Z3Expr[], sort: Z3Expr['sort']): Z3Expr {
    if (!operands.length) return ctx.FreshConst(sort, '#value');
    let operation = functions.get(key);
    if (!operation) {
      operation = ctx.Function.fresh(...(operands.map((x) => x.sort) as [typeof int]), sort);
      functions.set(key, operation);
    }
    return operation.call(...(operands as [Arith]));
  }
  /** A fresh function in place of an operation. For a fixed rounding mode, the operands say what the result is. */
  function unknown(t: Z3Expr): Z3Expr {
    if (!abstract || hasDoubles(t)) throw new Calculates();
    const modes = t.children().filter((child) => ctx.isFPRM(child));
    if (modes.some((mode) => kindOf(mode) === Op.Z3_OP_UNINTERPRETED || mode.numArgs())) throw new Calculates();
    const operands = t.children().flatMap((child) => (ctx.isFPRM(child) ? [] : visit(child)));
    const key = [t.decl().id(), ...modes.map((mode) => mode.id())].join();
    return call(key, operands, ctx.isFP(t) ? int : t.sort);
  }
  function calculated(t: FP): Arith {
    const z = abstract ? fp.promoted(t) : undefined;
    const result = (z ? call('integer', [visit(z)], int) : unknown(t)) as Arith;
    if (z) integers.push([z, result]);
    else if (kindOf(t) === Op.Z3_OP_FPA_ROUND_TO_INTEGRAL || (arithmetic.has(kindOf(t)!) && nearest(t)))
      calculations.push([t, result]);
    return result;
  }

  function visit(t: Z3Expr): Z3Expr {
    const known = terms.get(t.id());
    if (known) return known;
    if (terms.size > maxTerms) throw new TooLarge();
    const result = translate(t);
    terms.set(t.id(), result);
    return result;
  }
  function unequalLiterals(part: Z3Expr): boolean {
    if (kindOf(part) !== Op.Z3_OP_EQ) return false;
    const [a, b] = [part.arg(0), part.arg(1)];
    return ctx.isIntVal(a) && ctx.isIntVal(b) && a.value() !== b.value();
  }
  function translate(t: Z3Expr): Z3Expr {
    if (ctx.isQuantifier(t)) {
      for (let i = 0; i < t.num_vars(); i++) if (!ctx.isIntSort(t.var_sort(i))) throw new Calculates();
      return underBinder(t, (body) => visit(body) as Bool);
    }
    if (!ctx.isApp(t)) return t;
    const kind = kindOf(t)!;
    const place = (i: number) => visit(t.arg(i)) as Arith;
    if (ctx.isFP(t)) {
      if (!isDouble(t)) return unknown(t);
      found = true;
      const value = fp.constant(t);
      if (value !== undefined) {
        if (abstract && Number.isInteger(value) && value !== 0 && bounds.size < maxCompared) bounds.add(placeOf(value));
        return ctx.Int.val(placeOf(value));
      }
      switch (kind) {
        case Op.Z3_OP_UNINTERPRETED: {
          if (t.numArgs()) return unknown(t);
          const own = ctx.Int.const('#place ' + String(t.decl().name()));
          places.push([t, own]);
          return own;
        }
        case Op.Z3_OP_ITE:
          // Avoid rounding facts for writes at indices that cannot match this read.
          if (abstract && kindOf(t.arg(0)) === Op.Z3_OP_AND && t.arg(0).children().some(unequalLiterals))
            return place(2);
          return ctx.If(visit(t.arg(0)) as Bool, place(1), place(2));
        case Op.Z3_OP_SELECT:
          if (t.numArgs() !== 2 || !ctx.isInt(t.arg(1))) throw new Calculates();
          return (array(t.arg(0)) as SMTArray).select(visit(t.arg(1)) as Arith);
        case Op.Z3_OP_FPA_NEG:
          return ctx.If(isNumber(place(0)), mirror(place(0)), place(0));
        case Op.Z3_OP_FPA_ABS:
          return ctx.If(isNumber(place(0)).and(place(0).lt(0)), mirror(place(0)), place(0));
        default:
          return calculated(t);
      }
    }
    // Equal places have the same integer test. Both zeros are whole and neither infinity
    // nor NaN is. Promotion from the signed 54-bit representation always yields a whole number.
    if (abstract && kind === Op.Z3_OP_OR && t.numArgs() && kindOf(t.arg(0)) === Op.Z3_OP_FPA_IS_ZERO) {
      const x = t.arg(0).arg(0);
      if (isDouble(x) && fp.classify('isInteger', fp.floating(x)).eqIdentity(t)) {
        if (fp.promoted(x)) return ctx.Bool.val(true);
        const z = visit(x) as Arith;
        const whole = call('whole', [z], ctx.Bool.sort()) as Bool;
        return z
          .gt(-top - 1n)
          .and(z.lt(top))
          .and(plain(z).eq(0).or(whole));
      }
    }
    const children = t.children();
    if (children.some(hasDoubles)) throw new Calculates();
    if (!children.some((child) => ctx.isFP(child))) return withChildren(t, visit);
    if (children.some((child) => ctx.isFP(child) && !isDouble(child))) return unknown(t);
    const op = comparisons.get(kind);
    if (op) return compare(op, place(0), place(1));
    switch (kind) {
      case Op.Z3_OP_EQ:
        return place(0).eq(place(1));
      case Op.Z3_OP_FPA_IS_NAN:
        return isNumber(place(0)).not();
      case Op.Z3_OP_FPA_IS_INF:
        return place(0)
          .eq(top)
          .or(place(0).eq(-top - 1n));
      case Op.Z3_OP_FPA_IS_ZERO:
        return place(0).eq(0).or(place(0).eq(-1));
      case Op.Z3_OP_FPA_IS_NEGATIVE:
        return isNumber(place(0)).and(place(0).lt(0));
      case Op.Z3_OP_FPA_IS_POSITIVE:
        return isNumber(place(0)).and(place(0).ge(0));
      default:
        return unknown(t);
    }
  }

  const open = new Map<number, boolean>();
  /** Whether a term has a variable of a quantifier. A fact outside the quantifier cannot name it. */
  function isOpen(t: Z3Expr): boolean {
    let result = open.get(t.id());
    if (result === undefined) {
      result = ctx.isApp(t) && (t.numArgs() ? t.children().some(isOpen) : String(t.decl().name()).startsWith('#bound'));
      open.set(t.id(), result);
    }
    return result;
  }
  function facts(split: Part[]): Bool[] {
    const rangeOf = rangesOf(split);
    const result: Bool[] = [];
    for (const [t, z] of calculations) {
      if (isOpen(t)) continue;
      if (kindOf(t) === Op.Z3_OP_FPA_ROUND_TO_INTEGRAL) {
        const x = visit(t.arg(1)) as Arith;
        // Every rounding mode preserves the sign (even of zero) and fixes integral values.
        result.push(
          isNumber(z).eq(isNumber(x)),
          isNumber(x).implies(z.lt(0).eq(x.lt(0))),
          plain(x).eq(0).implies(z.eq(x)),
        );
        for (const bound of bounds)
          result.push(
            isNumber(x).implies(
              x
                .le(bound)
                .implies(z.le(bound))
                .and(x.ge(bound).implies(z.ge(bound))),
            ),
          );
        continue;
      }
      const op = arithmetic.get(kindOf(t)!)!;
      const [x, y] = [visit(t.arg(1)) as Arith, visit(t.arg(op === 'sqrt' ? 1 : 2)) as Arith];
      result.push(...roundingFacts(op, z, x, y));
      // Multiplication commutes. Changing the sign of a zero factor can only change
      // the sign of a zero result. Keep the original places for Object.is.
      if (op === '*' && calculations.length > 1) {
        const plain = (a: Arith) => ctx.If(a.eq(-1), ctx.Int.val(0), a) as Arith;
        const product = (a: Arith, b: Arith) => call('product', [plain(a), plain(b)], int) as Arith;
        result.push(
          isNumber(z).implies(
            plain(z)
              .eq(product(x, y))
              .and(plain(z).eq(product(y, x))),
          ),
        );
      }
      if (op === '*') {
        for (const i of [1, 2]) {
          const reciprocal = t.arg(i);
          if (kindOf(reciprocal) === Op.Z3_OP_FPA_DIV && nearest(reciprocal) && literal(reciprocal.arg(1)) === 1)
            result.push(scaledByReciprocal(z, i === 1 ? y : x, visit(reciprocal.arg(2)) as Arith));
        }
      }
      if (op === '+') {
        // The returned width can be a field selected by a conditional. Only
        // use a candidate span when its actual value and origin both match.
        const width = t.arg(2);
        const choices = kindOf(width) === Op.Z3_OP_ITE ? [width.arg(1), width.arg(2)] : [width];
        for (const span of choices) {
          if (kindOf(span) !== Op.Z3_OP_FPA_ADD || !nearest(span)) continue;
          const delta = span.arg(1);
          if (kindOf(delta) !== Op.Z3_OP_FPA_SUB || !nearest(delta)) continue;
          const pad = fp.constant(span.arg(2) as FP);
          if (pad === undefined || !(pad >= 1 && pad <= 2 ** 48)) continue;
          const end = visit(delta.arg(1)) as Arith;
          const start = visit(delta.arg(2)) as Arith;
          const bounded = (a: Arith) => a.ge(placeOf(-(2 ** 48))).and(a.le(placeOf(2 ** 48)));
          // Each exact intermediate has magnitude below 2^51, so each of the
          // three roundings costs at most 1/8. A padding of at least 1 survives.
          const guard = x
            .eq(start)
            .and(y.eq(visit(span) as Arith))
            .and(bounded(start))
            .and(bounded(end));
          result.push(guard.implies(compare('>', z, end)));
        }
      }

      if (op === 'sqrt')
        for (const square of squaresIn(t.arg(1))) {
          const base = square.arg(1);
          const factor = visit(base) as Arith;
          result.push(rootOfSquare(z, x, visit(square) as Arith, factor));
          const operation = arithmetic.get(kindOf(base)!);
          if ((operation === '+' || operation === '-') && nearest(base))
            result.push(squareFactorGap(factor, visit(base.arg(1)) as Arith, visit(base.arg(2)) as Arith));
        }
      const { min, max, mayNaN } = rangeOf(t);
      if (!mayNaN) result.push(isNumber(z));
      if (!Number.isNaN(min)) result.push(isNumber(z).implies(z.ge(placeOf(min)).and(z.le(placeOf(max)))));
    }
    // A safe integer keeps its value as a float64, so the order stays the same. No other integer gives NaN or an
    // infinity.
    const compared = [-1, 0, 1].map((x): [Arith, Arith] => [ctx.Int.val(x), ctx.Int.val(placeOf(x))]);
    for (const [integer, place] of integers) {
      if (compared.length >= maxCompared) break;
      if (isOpen(integer)) continue;
      const z = visit(integer) as Arith;
      result.push(place.ge(placeOf(converted.min)).and(place.le(placeOf(converted.max))));
      result.push(
        safe(z).implies(place.ge(placeOf(Number.MIN_SAFE_INTEGER)).and(place.le(placeOf(Number.MAX_SAFE_INTEGER)))),
      );
      for (const [other, its] of compared)
        result.push(
          safe(z)
            .and(safe(other))
            .implies(
              z
                .le(other)
                .eq(place.le(its))
                .and(z.ge(other).eq(place.ge(its))),
            ),
        );
      compared.push([z, place]);
    }
    return result;
  }

  try {
    if (!abstract) {
      const translated = formulas.map((formula) => visit(formula) as Bool);
      return found ? { formulas: translated, places } : undefined;
    }
    const split = formulas.flatMap((formula) => parts(formula));
    const translated = split.flatMap(([part, holds]) => {
      try {
        const next = visit(part) as Bool;
        return holds ? next : next.not();
      } catch (error) {
        // Without this part there are only more models.
        if (error instanceof Calculates) return [];
        throw error;
      }
    });
    return functions.size || changed ? { formulas: [...translated, ...facts(split)], places } : undefined;
  } catch (error) {
    if (error instanceof Calculates || error instanceof TooLarge) return;
    throw error;
  }
}

/** Each term of some formulas once, also in quantifiers, unless there are too many. */
export function termsOf(formulas: Z3Expr[]): Z3Expr[] | undefined {
  const found = new Map<number, Z3Expr>();
  const pending = [...formulas];
  for (let t = pending.pop(); t; t = pending.pop()) {
    if (found.has(t.id())) continue;
    if (found.size >= maxTerms) return;
    found.set(t.id(), t);
    if (t.ctx.isApp(t)) pending.push(...t.children());
    else if (t.ctx.isQuantifier(t)) pending.push(t.body());
  }
  return [...found.values()];
}

/** Whether a term is a float or an array of floats. */
const floats = (t: Z3Expr): boolean =>
  t.ctx.isFP(t) || (t.ctx.isArray(t) && t.ctx.isFPSort((t as SMTArray).sort.range()));

/**
 * Whether formulas may depend on a float. The text says so without an object for each term: collecting those frees terms
 * of Z3 at other times, which changes the choices of Z3 in a long search that has nothing to do with floats.
 */
export const useFloats = (formulas: Z3Expr[]): boolean =>
  formulas.some((formula) => /FloatingPoint|to_fp|\(fp/.test(formula.sexpr()));

/** Whether a formula is only about float64 values, bits and conditions. */
export function onlyFloats(formulas: Bool[]): boolean {
  const allowed = (t: Z3Expr) => {
    const { ctx } = t;
    if (!ctx.isApp(t) || (t.numArgs() && kindOf(t) === Op.Z3_OP_UNINTERPRETED)) return false;
    return ctx.isFP(t) || ctx.isBool(t) || ctx.isBitVec(t) || ctx.isFPRM(t);
  };
  return useFloats(formulas) && !!termsOf(formulas)?.every(allowed);
}

/** Whether an unknown function gets an argument that is calculated from a square root. */
export const rootInCall = (formulas: Bool[]): boolean =>
  formulas.some((formula) => formula.sexpr().includes('(fp.sqrt ')) &&
  !!termsOf(formulas)?.some(
    (t) => kindOf(t) === Op.Z3_OP_UNINTERPRETED && t.numArgs() > 0 && t.sexpr().includes('(fp.sqrt '),
  );

/**
 * Formulas that are only about float64 values and bits, with an unknown value for each call of an unknown function. Z3
 * translates them at once. That only adds models, so `unsat` is a proof.
 */
export function withoutCalls(ctx: Context, formulas: Bool[]): Bool[] | undefined {
  const calls = termsOf(formulas)?.filter(
    (t) => isDouble(t) && kindOf(t) === Op.Z3_OP_UNINTERPRETED && t.numArgs() > 0,
  );
  if (!calls?.length) return;
  const unknown = calls.map((call): [Z3Expr, Z3Expr] => [call, ctx.FreshConst(call.sort, '#call')]);
  const plain = formulas.map((formula) => ctx.substitute(formula, ...unknown) as Bool);
  return onlyFloats(plain) ? plain : undefined;
}

/**
 * The formulas with an unknown value for each term that is calculated from a float. That only adds models, so `unsat`
 * is a proof. A quantifier about floats is one such term, because what it says can differ for each variable. For a term
 * outside quantifiers, `known` can give more than an unknown value.
 */
export function withoutFloats(
  ctx: Context,
  formulas: Bool[],
  known?: (t: Z3Expr, visit: (t: Z3Expr) => Z3Expr) => Z3Expr | undefined,
): Bool[] | undefined {
  if (!useFloats(formulas) || !termsOf(formulas)) return;
  const terms = new Map<number, Z3Expr>();
  function visit(t: Z3Expr): Z3Expr {
    let result = terms.get(t.id());
    if (!result) {
      const unknown = ctx.isApp(t) ? t.children().some(floats) : useFloats([t]);
      result = known?.(t, visit);
      result ??= unknown ? ctx.FreshConst(t.sort, '#float') : ctx.isApp(t) ? withChildren(t, visit) : t;
      terms.set(t.id(), result);
    }
    return result;
  }
  return formulas.map((formula) => visit(formula) as Bool);
}

/** Ordinary numbers first, because the first one that works is shown. */
const numbers = [1, 0, 2, 0.5, -1, 3, 32, -0, 0.1, NaN, Infinity, -Infinity, 5e-324, 2 ** 53, 1e300, -1e300];
const integers = numbers.filter((x) => Number.isSafeInteger(x) && !Object.is(x, -0));

/** The most inputs of which each gets another value than the rest. */
const maxVaried = 8;

/**
 * Values to try for the inputs of some formulas: float64 values, the elements of arrays of them, integers that are
 * converted to a float64, and strings.
 */
export function* simpleValues(ctx: Context, formulas: Bool[]): Generator<[Z3Expr, Z3Expr][]> {
  const isInput = (t: Z3Expr) => kindOf(t) === Op.Z3_OP_UNINTERPRETED && !(t as FP).numArgs();
  const all = termsOf(formulas) ?? [];
  const inputs = all.filter((t) => {
    if (isDouble(t)) return isInput(t);
    if (!ctx.isArray(t) || !isInput(t)) return false;
    const range = (t as SMTArray).sort.range();
    return ctx.isFPSort(range) && range.ebits() === 11;
  });
  const converted = all.flatMap((t) => (kindOf(t) === Op.Z3_OP_INT2BV ? (t as FP).arg(0) : [])).filter(isInput);
  const texts = all.filter((t) => ctx.isString(t) && isInput(t));
  const chosen = [...inputs, ...new Map(converted.map((t) => [t.id(), t])).values()];
  const sort = ctx.Float.sort64();
  const row = (values: number[]): [Z3Expr, Z3Expr][] => [
    ...chosen.map((t, i): [Z3Expr, Z3Expr] => {
      const x = values[i]!;
      if (ctx.isInt(t)) return [t, ctx.Int.val(integers.includes(x) ? x : 1)];
      const value = ctx.Float.val(x, sort);
      return [t, ctx.isArray(t) ? ctx.Array.K((t as SMTArray).sort.domain(), value) : value];
    }),
    ...texts.map((t): [Z3Expr, Z3Expr] => [t, ctx.String.val('')]),
  ];
  if (!chosen.length) {
    if (texts.length) yield row([]);
    return;
  }
  // The steps can run out before the turn of -0, so it comes early where the formulas tell it from 0: in a comparison
  // with -0, and in 1 / x.
  const signs = all.some(
    (t) =>
      isDouble(t) &&
      (Object.is(fp.constant(t), -0) ||
        (kindOf(t) === Op.Z3_OP_FPA_DIV &&
          fp.constant(t.arg(1) as FP) !== undefined &&
          fp.constant(t.arg(2) as FP) === undefined)),
  );
  const values = !inputs.length ? integers : signs ? [...numbers.slice(0, 2), -0, ...numbers.slice(2)] : numbers;
  for (const x of values) {
    const sample = row(chosen.map(() => x));
    yield sample;
    // Leave a string tag free when trying unit numeric fields. Its permitted
    // values may exclude the empty string.
    if (x === 1 && texts.length) yield sample.slice(0, chosen.length);
  }
  // Equal inputs hide what depends on a difference.
  if (chosen.length === 2) {
    const few = values.slice(0, 7);
    for (const x of few) for (const y of few) if (x !== y) yield row([x, y]);
  } else if (chosen.length > 2 && chosen.length <= maxVaried)
    for (const [one, rest] of [
      [0, 1],
      [1, 0],
    ] as const)
      for (const varied of chosen) yield row(chosen.map((t) => (t === varied ? one : rest)));
}
