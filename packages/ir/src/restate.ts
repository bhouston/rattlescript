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
import * as fp from './float64.js';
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
const comparisons = new Map<Op, Comparison>([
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

const kindOf = (t: Z3Expr): Op | undefined => (t.ctx.isApp(t) ? t.decl().kind() : undefined);
const isDouble = (t: Z3Expr): t is FP => t.ctx.isFP(t) && t.sort.ebits() === 11;
const nearest = (t: Z3Expr) => t.arg(0).eqIdentity(t.ctx.FloatRM.RNE());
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

  function equal(a: FP, b: FP): Bool | undefined {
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
    const [x, value] = [fp.constant(a), fp.constant(b)];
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

/**
 * Compare, choose, negate and classify float64 values, optionally abstracting arithmetic by fresh
 * functions for a proof-only attempt. Represent each value by an integer, its place in
 * their order. A place outside the range is NaN too. That only adds models with several NaN, so `unsat` is a proof.
 */
export function ordered(ctx: Context, formulas: Bool[], abstractArithmetic = false): Ordered | undefined {
  class Calculates extends Error {}
  const terms = new Map<number, Z3Expr>();
  const places: Ordered['places'] = [];
  const int = ctx.Int.sort();
  const functions = new Map<Op, ReturnType<typeof ctx.Function.fresh>>();
  let found = false;

  const isNumber = (a: Arith) => a.ge(-top - 1n).and(a.le(top));
  // Comparisons take -0 for 0.
  const plain = (a: Arith) => ctx.If(a.eq(-1), ctx.Int.val(0), a) as Arith;
  const compare = (op: Comparison, a: Arith, b: Arith) =>
    ctx.And(isNumber(a), isNumber(b), compareInts(op, plain(a), plain(b)));
  const mirror = (a: Arith) => ctx.Int.val(-1).sub(a);

  function array(t: Z3Expr): Z3Expr {
    if (kindOf(t) !== Op.Z3_OP_UNINTERPRETED || t.numArgs()) throw new Calculates();
    return ctx.Const('#places ' + String(t.decl().name()), ctx.Array.sort(int, int));
  }
  /** Whether an array has float64 elements at integer positions. */
  const hasDoubles = (t: Z3Expr) => {
    if (!ctx.isArray(t)) return false;
    const { sort } = t as SMTArray;
    return ctx.isFPSort(sort.range());
  };

  function visit(t: Z3Expr): Z3Expr {
    const known = terms.get(t.id());
    if (known) return known;
    if (terms.size > maxTerms) throw new TooLarge();
    const result = translate(t);
    terms.set(t.id(), result);
    return result;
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
      if (!isDouble(t)) throw new Calculates();
      found = true;
      const value = fp.constant(t);
      if (value !== undefined) return ctx.Int.val(placeOf(value));
      switch (kind) {
        case Op.Z3_OP_UNINTERPRETED: {
          if (t.numArgs()) throw new Calculates();
          const own = ctx.Int.const('#place ' + String(t.decl().name()));
          places.push([t, own]);
          return own;
        }
        case Op.Z3_OP_ITE:
          return ctx.If(visit(t.arg(0)) as Bool, place(1), place(2));
        case Op.Z3_OP_SELECT:
          if (t.numArgs() !== 2 || !ctx.isInt(t.arg(1))) throw new Calculates();
          return (array(t.arg(0)) as SMTArray).select(visit(t.arg(1)) as Arith);
        case Op.Z3_OP_FPA_ADD:
        case Op.Z3_OP_FPA_SUB:
        case Op.Z3_OP_FPA_MUL:
        case Op.Z3_OP_FPA_DIV:
        case Op.Z3_OP_FPA_SQRT: {
          // For a fixed rounding mode each operation is a function of its operand places, including
          // distinct places for the two zeros. The actual operation is one possible interpretation.
          if (!abstractArithmetic || !nearest(t) || t.sort.sbits() !== 53) throw new Calculates();
          let operation = functions.get(kind);
          if (!operation) {
            operation = kind === Op.Z3_OP_FPA_SQRT ? ctx.Function.fresh(int, int) : ctx.Function.fresh(int, int, int);
            functions.set(kind, operation);
          }
          return operation.call(...(kind === Op.Z3_OP_FPA_SQRT ? [place(1)] : [place(1), place(2)]));
        }
        case Op.Z3_OP_FPA_NEG:
          return ctx.If(isNumber(place(0)), mirror(place(0)), place(0));
        case Op.Z3_OP_FPA_ABS:
          return ctx.If(isNumber(place(0)).and(place(0).lt(0)), mirror(place(0)), place(0));
        default:
          throw new Calculates();
      }
    }
    const children = t.children();
    if (children.some(hasDoubles)) throw new Calculates();
    if (!children.some((child) => ctx.isFP(child))) return withChildren(t, visit);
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
        throw new Calculates();
    }
  }

  try {
    const translated = formulas.map((formula) => visit(formula) as Bool);
    return found && (!abstractArithmetic || functions.size > 0) ? { formulas: translated, places } : undefined;
  } catch (error) {
    if (error instanceof Calculates || error instanceof TooLarge) return;
    throw error;
  }
}

/** Each term of some formulas once, also in quantifiers, unless there are too many. */
function termsOf(formulas: Z3Expr[]): Z3Expr[] | undefined {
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
 * is a proof. A quantifier about floats is one such term, because what it says can differ for each variable.
 */
export function withoutFloats(ctx: Context, formulas: Bool[]): Bool[] | undefined {
  if (!useFloats(formulas) || !termsOf(formulas)) return;
  const terms = new Map<number, Z3Expr>();
  function visit(t: Z3Expr): Z3Expr {
    let result = terms.get(t.id());
    if (!result) {
      const unknown = ctx.isApp(t) ? t.children().some(floats) : useFloats([t]);
      result = unknown ? ctx.FreshConst(t.sort, '#float') : ctx.isApp(t) ? withChildren(t, visit) : t;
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
  const values = inputs.length ? numbers : integers;
  for (const x of values) yield row(chosen.map(() => x));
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
