import { limitSolver, resourceCount, resourceLimits } from './solver-limits.js';
import { resourceDelta } from './verified-resources.js';
import {
  Z3_decl_kind as Op,
  type Expr,
  type Arith,
  type BitVec,
  type Bool,
  type Context,
  type FP,
  type Model,
} from 'z3-solver';
import { maxTime } from './dates.js';
import { corners, hull, operations, type Binary64Range } from './binary64-range.js';
import type { Word, WordParts } from './int32.js';

import { trigArity } from './verified-math.js';

/** The deterministic Math calls shared by executable code and contracts. */
export const abstractMathArity = (method: string): number =>
  method === 'hypot' ? 2 : method === 'log10' ? 1 : trigArity(method);

export type IntegerTerm = { sort: 'number' | 'bigint'; z: Arith; negativeZero?: Bool; original?: FP; word?: Word };
/**
 * A sum or a difference of two integers that are binary64 values, or a longer nonnegative sum of these. If its size is
 * at most 2^53, every rounded step is exact. Otherwise the rounded value also has at least that size, with the same sign,
 * because rounding is monotone. So it compares with a safe integer as the exact sum does. Two such sums can round to the
 * same value.
 */
export interface Sum {
  z: Arith;
  nonnegative: boolean;
}

export interface Rounded {
  z: Arith;
  limit: number;
}

/** The binary64 sum or difference of two whole numbers as an integer: round to nearest, and to even in a tie. */
export function roundSum(op: '+' | '-', a?: Rounded, b?: Rounded): Rounded | undefined {
  if (!a || !b) return;
  const exact = op === '+' ? a.z.add(b.z) : a.z.sub(b.z);
  const { ctx } = exact;
  const limit = a.limit + b.limit;
  // From 2^53 to 2^54, the binary64 values are the multiples of 2, then of 4 up to 2^55, and so on.
  const round = (size: number, unit: number): Arith => {
    const quotient = exact.div(unit);
    const rest = exact.sub(quotient.mul(unit));
    const up = rest
      .mul(2)
      .gt(unit)
      .or(rest.mul(2).eq(unit).and(quotient.mod(2).eq(1)));
    const z = unit === 1 ? exact : ctx.If(up, quotient.add(1), quotient).mul(unit);
    return size >= limit
      ? z
      : (ctx.If(exact.ge(-BigInt(size)).and(exact.le(BigInt(size))), z, round(size * 2, unit * 2)) as Arith);
  };
  // ponytail: four sizes are enough for the sum of eight safe integers. A longer one uses the bits of the value.
  return limit > 2 ** 56 ? undefined : { z: round(2 ** 53, 1), limit };
}

export interface FloatTerm {
  sort: 'float64';
  z: FP;
  /** The original argument of Math.round. */
  roundedFrom?: FP;
  /** Rounding a scaled input and dividing by the same scale preserves whole inputs within this magnitude. */
  roundTrip?: { input: FP; limit: number };
  /** The original argument of Math.floor. */
  floorOf?: FP;
  nonnegativeOrNaN?: boolean;
  /** A constant upper bound from extrema or selection, unless the value is NaN. */
  upperBoundOrNaN?: number;
  atMostOneOrNaN?: boolean;
  atLeastMinusOneOrNaN?: boolean;
  nanCondition?: Bool;
  /** Avoid constructing classification terms in unrelated arithmetic queries. */
  productNaN?: () => Bool;
  finiteCondition?: Bool;
  /** The value is a quotient of integers, also in a conditional. */
  ratio?: boolean;
  /** Whether the value is 0 or -0. */
  zeroCondition?: Bool;
  integer?: IntegerTerm;
  /** The operands of a division of two safe integers. */
  quotient?: { dividend: IntegerTerm; divisor: IntegerTerm };
  /** An integer divided by a nonzero finite literal. Its zero gives a zero quotient. */
  zeroDividend?: Arith;
  /** An integer plus such a quotient, compared by strict equality. */
  shiftedInteger?: { base: Arith; dividend: Arith };
  /** The exact value base * 2^exponent of a scaled safe integer. */
  scaled?: { base: IntegerTerm; exponent: number };
  /** The exact sum or difference of safe integers, of which the value is the rounded one. */
  sum?: Sum;
  /** The value of sums and differences of safe integers, with each step rounded. Its size is at most `limit`. */
  rounded?: Rounded | undefined;
  /** An integer calculation that agrees with the float64 when the guard holds and the integer is safe. */
  guardedSum?: { guard: Bool; z: Arith };
  /** The value is a known integer on some paths, as a call returns it. See `sameInteger` in the engine. */
  partly?: boolean;
  /** The value is a finite whole number of at most 2^bits, possibly rounded and possibly -0. */
  bits?: number | undefined;
  /** The value is a whole number of any size, an infinity or NaN. */
  integral?: boolean;
  /** The low 32 bits, for arithmetic with the result of a 32-bit operator. Builds no Z3 term before the first call. */
  word?: (() => WordParts | undefined) | undefined;
  /** The value is a binary32 value, so Math.fround returns it unchanged. */
  binary32?: boolean;
  /** The exact condition under which rounding this value to binary32 changes it. */
  binary32Loss?: Bool;
  /** A product of a floating factor and a safe-integer term. */
  product?: { factor: FloatTerm; bound: IntegerTerm };
  /** Math.floor applied to such a product. */
  floorProduct?: { factor: FloatTerm; bound: IntegerTerm };
  /** The integer range of an offset plus a floored product, when the guard holds. */
  floorRange?: { guard: Bool; low: Arith; high: Arith };
  /** The value is that of the first test that holds, and NaN if none does. */
  choices?: { test: Bool; value: number }[];
  /** The value as an integer, for a time value and what is calculated from one. */
  whole?: Whole;
  /** The floor of a whole number divided by a positive safe integer. */
  floor?: Whole;
  /** The value is a remainder of a division by `±divisor`. `rest` is its size where the dividend is not smaller. */
  remainder?: { dividend: FP; divisor: FP; applies: Bool; rest: FP };
  /** The value is this safe integer, and not -0, if the text that it comes from has only digits. */
  digits?: { when: Bool; z: Arith };
  /** The value is `Number(s)` of a string, so its text can be any number. */
  parsed?: boolean;
  /** The value is this one % 1. */
  fractionOf?: FP;
  /** The value is a time value. The engine finds its integer when it needs it. */
  time?: boolean;
  /** A clipped time plus an offset that vanishes under a sufficient condition. */
  unchangedTime?: { when: Bool; time: FP };
  /** An enclosure of the value that holds whenever 0 <= unit && unit < 1, or over [0, closedLimit] if specified. */
  scaledUnit?: { unit: FP; range: Binary64Range; closedLimit?: number; directShift?: boolean };
}

/**
 * A value that is `z` if it is valid, and NaN if it is not. It is -0 only where `minusZero` holds. If `z` can pass
 * 2^53, the value is `z` after one rounding, so it compares with a safe integer as `z` does. See `Sum`.
 */
export interface Whole {
  valid: Bool;
  z: Arith;
  /** The largest size of `z`. */
  limit: number;
  minusZero?: Bool;
}
/** What is known without an assumption: a value of this kind, a literal or a safe integer. */
export function wholeOf(x: FloatTerm): Whole | undefined {
  if (x.whole) return x.whole;
  const { ctx } = x.z;
  const valid = ctx.Bool.val(true);
  const literal = constant(x.z);
  if (literal !== undefined)
    return Number.isSafeInteger(literal) && !Object.is(literal, -0)
      ? { valid, z: ctx.Int.val(literal), limit: Math.abs(literal) }
      : undefined;
  if (x.integer) return { valid, z: x.integer.z, limit: Number.MAX_SAFE_INTEGER, minusZero: x.integer.negativeZero };
}
export function fromWhole(whole: Omit<Whole, 'minusZero'>): FloatTerm {
  const { valid, z } = whole;
  const { ctx } = z;
  const value = ctx.If(valid, promote(z), ctx.Float.NaN(ctx.Float.sort64()));
  return { ...floating(value), nanCondition: valid.not(), finiteCondition: valid, whole };
}

/** The `bits` of a term, also of a safe integer. */
export function bitsOf(x: FloatTerm): number | undefined {
  if (x.bits || x.integer) return x.bits ?? 53;
  const value = constant(x.z);
  return value !== undefined && Number.isInteger(value) && Math.abs(value) <= 2 ** 53 ? 53 : undefined;
}

/**
 * The `bits` of a sum, a difference or a product. Rounding a whole number gives a whole number, because every value from
 * 2^53 on is one, and rounding is monotone. The limit is far from the largest value, 2^1024.
 */
export function resultBits(op: string, a: FloatTerm, b: FloatTerm): number | undefined {
  const [x, y] = [bitsOf(a), bitsOf(b)];
  if (!x || !y) return;
  const bits = op === '+' || op === '-' ? Math.max(x, y) + 1 : op === '*' ? x + y : Infinity;
  return bits <= 1000 ? bits : undefined;
}

/**
 * Whether a value is a whole number, an infinity or NaN. A sum, a difference and a product of such values is one too, as
 * for `resultBits`.
 */
export const isIntegral = (x: FloatTerm): boolean => !!x.integral || bitsOf(x) !== undefined;

/**
 * How large a sum or a difference of rounded quotients can be, as in `Math.ceil(a / k) - Math.floor(b / k) + 1`, and each
 * of these terms with a free value for it. A bound of the exact result is a power of two or the dividend, which rounding
 * does not go past. `size` is the free value of the whole sum. Other sums get no facts. A term can use another one
 * twice, as `x + x` does, so a walk without a limit can take exponential time.
 */
export function sizeFacts(z: FP): { relaxed: [FP, FP][]; facts: Bool[]; size?: FP } {
  const { ctx } = z;
  const isA = (x: FP, ...kinds: Op[]) => ctx.isApp(x) && kinds.includes(x.decl().kind());
  const isSum = (x: FP) => isA(x, Op.Z3_OP_FPA_ADD, Op.Z3_OP_FPA_SUB);
  const parts = (x: FP) => x.children().slice(1) as FP[];
  const fits = (x: FP, depth: number): boolean =>
    isSum(x)
      ? depth > 0 && parts(x).every((part) => fits(part, depth - 1))
      : isA(x, Op.Z3_OP_FPA_ROUND_TO_INTEGRAL) || constant(x) !== undefined;
  // One rounded value is easy for the solver without this.
  if (!isSum(z) || !fits(z, 4)) return { relaxed: [], facts: [] };
  const relaxed: [FP, FP][] = [];
  const facts: Bool[] = [];
  const free = (x: FP) => {
    const value = ctx.Float.const('#size' + x.id(), ctx.Float.sort64());
    relaxed.push([x, value]);
    return value;
  };
  /** If each operand is at most 2^32 or 2^53, the result is at most twice that for each sum inside. */
  const bound = (operands: FP[], inner: number, x: FP, sums: number) => {
    for (const bits of [32, 53]) {
      const small = operands.map((operand) => operand.abs().le(2 ** (bits + inner)));
      facts.push(ctx.And(...small).implies(x.abs().le(2 ** (bits + sums))));
    }
  };
  /** Returns how many sums are inside each other. */
  const visit = (x: FP): number => {
    if (isSum(x)) {
      const inner = Math.max(...parts(x).map(visit));
      bound(parts(x), inner, x, inner + 1);
      free(x);
      return inner + 1;
    }
    if (!isA(x, Op.Z3_OP_FPA_ROUND_TO_INTEGRAL)) return 0;
    const [from] = parts(x) as [FP];
    if (isA(from, Op.Z3_OP_FPA_DIV)) {
      const [a, b] = parts(from) as [FP, FP];
      facts.push(b.abs().ge(1).and(a.abs().le(Number.MAX_VALUE)).implies(from.abs().le(a.abs())));
      free(from);
    }
    bound([from], 0, x, 0);
    free(x);
    return 0;
  };
  visit(z);
  return { relaxed, facts, size: relaxed.at(-1)![1] };
}

/**
 * The sign of `a / k - b / k` for a constant k of at least 1. Rounding keeps the order of the quotients, and they are
 * finite if `a` and `b` are.
 */
export function quotientOrder(z: FP): Bool[] {
  const { ctx } = z;
  const isA = (x: FP, kind: Op) => ctx.isApp(x) && x.decl().kind() === kind;
  if (!isA(z, Op.Z3_OP_FPA_SUB)) return [];
  const [p, q] = [z.arg(1) as FP, z.arg(2) as FP];
  if (!isA(p, Op.Z3_OP_FPA_DIV) || !isA(q, Op.Z3_OP_FPA_DIV)) return [];
  const [a, b] = [p.arg(1) as FP, q.arg(1) as FP];
  const divisor = constant(p.arg(2) as FP);
  if (divisor === undefined || !(divisor >= 1 && divisor < Infinity) || divisor !== constant(q.arg(2) as FP)) return [];
  const finite = a.abs().le(Number.MAX_VALUE).and(b.abs().le(Number.MAX_VALUE));
  return [finite.and(b.le(a)).implies(z.ge(0)), finite.and(a.le(b)).implies(z.le(0))];
}

/** An exact integer of magnitude at most 2^53 as a sum of one part. */
export function part(z: Arith): Sum {
  const { ctx } = z;
  const length = ctx.isApp(z) && z.decl().kind() === Op.Z3_OP_SEQ_LENGTH;
  return { z, nonnegative: length || (ctx.isIntVal(z) && z.value() >= 0n) };
}

/** The exact integer of a safe integer times a power of two, which can be larger than 2^53. */
export function scaledPart({ scaled }: FloatTerm): Sum | undefined {
  return scaled && scaled.exponent >= 0 ? part(scaled.base.z.mul(2n ** BigInt(scaled.exponent))) : undefined;
}

export function floating(z: FP): FloatTerm {
  return { sort: 'float64', z };
}

// The smallest positive input has a normal square root. A finite
// nonnegative input therefore never underflows or overflows here.
export function sqrt(input: FloatTerm): FloatTerm {
  const x = input.z;
  const invalid = input.nonnegativeOrNaN ? classify('isNaN', input) : x.ge(0).not();
  return {
    ...floating(x.sqrt(x.ctx.FloatRM.RNE())),
    nonnegativeOrNaN: true,
    nanCondition: invalid,
    finiteCondition: invalid.or(x.isInf()).not(),
  };
}

// Compare a rounded square root to a power of two p without expanding
// the operation. Keep p² and both its neighbours normal. With e = 2^-52,
// the lower rounding midpoint at p has square p²(1 - e/2 + e²/16),
// strictly above the predecessor of p². The upper midpoint has square
// p²(1 + e + e²/4), strictly between its first and second successors.
// Neither tie is representable. Negative inputs and NaN fail both tests.
export function rootLowerBound(op: string, left: FP, right: FP): Bool | undefined {
  if (op !== '>' && op !== '>=' && op !== '<' && op !== '<=') return;
  const [root, bound] = op === '>' || op === '>=' ? [left, right] : [right, left];
  if (!root.ctx.isApp(root) || root.decl().kind() !== Op.Z3_OP_FPA_SQRT) return;
  if (!root.arg(0).eqIdentity(root.ctx.FloatRM.RNE())) return;
  const p = constant(bound);
  if (p === undefined || !(p >= 2 ** -510 && p <= 2 ** 511) || p !== 2 ** Math.round(Math.log2(p))) return;
  const threshold = op === '>' || op === '<' ? p * p * (1 + 2 * Number.EPSILON) : p * p;
  return (root.arg(1) as FP).ge(threshold);
}

// Math.round breaks half ties toward positive infinity, including -0.5.
// A strict upper bound or inclusive lower bound on the rounded result starts
// at k - 1/2. The other two comparisons change at k + 1/2. Restrict the
// shortcut to integers for which both half-integers are exactly binary64.
export function roundedComparison(op: string, a: FloatTerm, b: FloatTerm): Bool | undefined {
  if (op !== '<' && op !== '<=' && op !== '>' && op !== '>=') return;
  if ((op === '>' && a.floorOf?.eqIdentity(b.z)) || (op === '<' && b.floorOf?.eqIdentity(a.z)))
    return a.z.ctx.Bool.val(false);
  const x = a.roundedFrom ?? b.roundedFrom;
  if (!x) return;
  const k = constant(a.roundedFrom ? b.z : a.z);
  if (k === undefined || !Number.isInteger(k) || Math.abs(k) >= 2 ** 52) return;
  const order = a.roundedFrom ? op : { '<': '>', '<=': '>=', '>': '<', '>=': '<=' }[op];
  switch (order) {
    case '<':
      return x.lt(k - 0.5);
    case '>=':
      return x.ge(k - 0.5);
    case '<=':
      return x.lt(k + 0.5);
    case '>':
      return x.ge(k + 0.5);
  }
}

export function sharedEquality(op: string, a: FloatTerm, b: FloatTerm): Bool | undefined {
  if (op !== '===' && op !== '!==') return;
  const { ctx } = a.z;
  // Repeating an IEEE operation is equal to itself exactly when it is not
  // NaN. Lift a matching arm so the branch guard can eliminate the other
  // comparison before the solver expands a rounded division.
  for (const [choice, other] of [
    [a, b],
    [b, a],
  ]) {
    const z = choice.z;
    if (!ctx.isApp(z) || z.decl().kind() !== Op.Z3_OP_ITE) continue;
    const [test, yes, no] = z.children() as [Bool, FP, FP];
    const match = yes.eqIdentity(other.z);
    if (!match && !no.eqIdentity(other.z)) continue;
    const nan = classify('isNaN', other);
    return ctx.If(match ? test : test.not(), op === '===' ? nan.not() : nan, compare(op, match ? no : yes, other.z)!);
  }
}

// IEEE comparison treats zeros as equal and NaN as unordered. SMT structural
// equality instead matches Object.is, including NaN and the two distinct zeros.
export function compare(op: string, a: FP, b: FP): Bool | undefined {
  switch (op) {
    case '===':
      return a.le(b).and(a.ge(b));
    case '!==':
      return a.le(b).and(a.ge(b)).not();
    case '<':
      return a.lt(b);
    case '<=':
      return a.le(b);
    case '>':
      return a.gt(b);
    case '>=':
      return a.ge(b);
    case 'is':
      return a.eq(b);
  }
}

// isFPVal also accepts compound terms, whose value() is 0. Only a literal is
// identical to the numeral rebuilt from its value.
export function constant(x: FP): number | undefined {
  const ctx = x.ctx;
  if (ctx.isFPVal(x) && ctx.Float.val(x.value(), ctx.Float.sort64()).eqIdentity(x)) return x.value();
  if (!ctx.isApp(x) || x.decl().kind() !== Op.Z3_OP_FPA_NEG) return;
  const value = constant(x.arg(0) as FP);
  return value === undefined ? undefined : -value;
}

/** The symbol in `x`, `x + n`, `n + x` or `x - n` for a small integer n. */
export function shifted(x: FP): { input: FP; by: number } | undefined {
  const { ctx } = x;
  if (!ctx.isApp(x)) return;
  const symbol = (z: FP) => ctx.isApp(z) && z.decl().kind() === Op.Z3_OP_UNINTERPRETED && !z.numArgs();
  if (symbol(x)) return { input: x, by: 0 };
  const kind = x.decl().kind();
  if (kind !== Op.Z3_OP_FPA_ADD && kind !== Op.Z3_OP_FPA_SUB) return;
  const [left, right] = [x.arg(1) as FP, x.arg(2) as FP];
  const swapped = kind === Op.Z3_OP_FPA_ADD && symbol(right);
  const [input, n] = swapped ? [right, constant(left)] : [left, constant(right)];
  if (symbol(input) && n !== undefined && Number.isInteger(n) && Math.abs(n) < 2 ** 32)
    return { input, by: kind === Op.Z3_OP_FPA_ADD ? n : -n };
}

/** When a value is 0 or -0, and when it is -0. */
interface Zero {
  zero: Bool;
  minus: Bool;
  /** Whether the value is at least 0, or NaN. */
  nonnegative: boolean;
  /** Whether the value is calculated, so that `zero` says more than the value itself. */
  calculated: boolean;
}

/**
 * The test of a calculated value for zero, as a test of its operands. Nothing for a value that is not calculated. It
 * holds for all inputs, NaN, infinities and both zeros included. Whether a product of other numbers underflows to 0 is
 * a free constant, so that the solver need not expand it. Hence this only proves goals, and a model proves nothing. The
 * operands that are not calculated themselves go to `inputs`.
 */
export function zeroTest(value: FP, inputs: FP[]): Omit<Zero, 'calculated'> | undefined {
  const { ctx } = value;
  const no = ctx.Bool.val(false);
  const finite = (x: FP) => x.isInf().or(x.isNaN()).not();
  const cache = new Map<number, Zero>();
  function find(z: FP): Zero {
    const known = cache.get(z.id());
    if (known) return known;
    const negative = ctx.Float.zero(ctx.Float.sort64(), true);
    const found = calculated(z);
    const literal = found ? undefined : constant(z);
    if (!found && literal === undefined) inputs.push(z);
    const result = found
      ? { ...found, calculated: true }
      : { zero: z.isZero(), minus: z.eq(negative), nonnegative: literal! >= 0, calculated: false };
    cache.set(z.id(), result);
    return result;
  }
  function calculated(z: FP): Omit<Zero, 'calculated'> | undefined {
    if (!ctx.isApp(z)) return;
    const op = z.decl().kind();
    if (op === Op.Z3_OP_ITE && ctx.isApp(z.arg(0)) && z.arg(0).decl().kind() === Op.Z3_OP_FPA_IS_ZERO) {
      const base = z.arg(0).arg(0) as FP;
      if (!square(floating(base)).z.eqIdentity(z)) return;
      return { zero: find(base).zero.or(ctx.Bool.const('#underflow' + z.id())), minus: no, nonnegative: true };
    }
    if (op === Op.Z3_OP_FPA_ABS) return { zero: find(z.arg(0) as FP).zero, minus: no, nonnegative: true };
    if (z.numArgs() < 2 || !z.arg(0).eqIdentity(ctx.FloatRM.RNE())) return;
    const x = z.arg(1) as FP;
    // The square root of -0 is -0, and that of the smallest double is far from 0.
    if (op === Op.Z3_OP_FPA_SQRT) return { ...find(x), nonnegative: true };
    if (![Op.Z3_OP_FPA_ADD, Op.Z3_OP_FPA_SUB, Op.Z3_OP_FPA_MUL].includes(op)) return;
    const y = z.arg(2) as FP;
    const [a, b] = [find(x), find(y)];
    if (op === Op.Z3_OP_FPA_MUL) {
      const underflow = ctx.Bool.const('#underflow' + z.id());
      if (x.eqIdentity(y)) return { zero: a.zero.or(underflow), minus: no, nonnegative: true };
      const zero = a.zero
        .and(finite(y))
        .or(b.zero.and(finite(x)))
        .or(underflow);
      return { zero, minus: zero.and(ctx.Bool.const('#negative' + z.id())), nonnegative: false };
    }
    // Addition does not underflow. In round to nearest a zero sum is -0 only as -0 + -0 or -0 - 0.
    const both = a.zero.and(b.zero);
    const cancel = finite(x).and(compare('===', x, op === Op.Z3_OP_FPA_SUB ? y : y.neg())!);
    const zero = a.calculated || b.calculated ? both.or(cancel) : cancel;
    if (op === Op.Z3_OP_FPA_SUB)
      return {
        zero,
        minus: a.minus.and(b.zero).and(b.minus.not()),
        nonnegative: false,
      };
    const nonnegative = a.nonnegative && b.nonnegative;
    return {
      zero: nonnegative ? both : zero,
      minus: a.minus.and(b.minus),
      nonnegative,
    };
  }
  return calculated(value);
}

function roundedProduct(x: FP) {
  return x.ctx.isApp(x) && x.decl().kind() === Op.Z3_OP_FPA_MUL && x.arg(0).eqIdentity(x.ctx.FloatRM.RNE());
}

// Recognize a literal scale or a single rounded product of literals.
export function constantFactor(x: FP): number | undefined {
  const value = constant(x);
  if (value !== undefined || !roundedProduct(x)) return value;
  const a = constant(x.arg(1) as FP);
  const b = constant(x.arg(2) as FP);
  if (a !== undefined && b !== undefined) return a * b;
}

// Multiplying a finite nonzero value by at least two strictly increases
// its magnitude, even for subnormals and on overflow. Both infinities and
// both zeros compare equal to their products. NaN never compares equal.
export function magnifies(scaled: FP, input: FP): boolean {
  let product = scaled;
  const large = (n: number | undefined) => n !== undefined && Number.isFinite(n) && n >= 2;
  while (roundedProduct(product)) {
    const a = product.arg(1) as FP;
    const b = product.arg(2) as FP;
    if (large(constantFactor(b))) product = a;
    else if (large(constantFactor(a))) product = b;
    else return false;
    if (product.eqIdentity(input)) return true;
  }
  return false;
}

// Adding a finite positive value can round back to x but cannot decrease
// x. The opposite ordering holds for a negative step. The premise excludes
// NaN and the step excludes cancellation of opposite infinities.
export function stepImplies(op: string, sum: FP, bound: FP): Bool | undefined {
  if (op !== '>=' && op !== '<=') return;
  const before = (value: FP): FP | undefined => {
    if (!value.ctx.isApp(value)) return;
    const method = value.decl().kind();
    if (method !== Op.Z3_OP_FPA_ADD && method !== Op.Z3_OP_FPA_SUB) return;
    const step = constant(value.arg(2) as FP);
    if (step === undefined || !Number.isFinite(step)) return;
    const amount = method === Op.Z3_OP_FPA_ADD ? step : -step;
    if (op === '>=' ? amount >= 0 : amount <= 0) return value.arg(1) as FP;
  };
  // A conditional step may instead leave the accumulator unchanged.
  const choice = arms(sum);
  let x: FP | undefined;
  if (choice) {
    const [, yes, no] = choice;
    if (before(yes)?.eqIdentity(no)) x = no;
    else if (before(no)?.eqIdentity(yes)) x = yes;
  } else x = before(sum);
  if (x) return op === '>=' ? x.ge(bound) : x.le(bound);
}

// Bound constant * unit and later operations with constants. The product can
// round up to the constant itself, as 5e-324 * (1 - 2^-53) does, so evaluate
// the rounded operations at the corners of the input range. The largest double
// below 1 is 1 - 2^-53, and -0 satisfies 0 <= unit.
export function scaleUnit(op: string, left: FloatTerm, right: FloatTerm): FloatTerm['scaledUnit'] {
  const apply = operations.get(op);
  const a = constant(left.z);
  const b = constant(right.z);
  if (!apply || (a === undefined) === (b === undefined)) return;
  const term = a === undefined ? left : right;
  // After shifting a nonnegative remainder, carry its range through later scaling and rounding.
  const limit = (op === '+' || op === '-') && term.remainder ? constant(term.remainder.divisor) : undefined;
  const input =
    term.scaledUnit ??
    (limit !== undefined && limit > 0 && Number.isFinite(limit)
      ? { unit: term.z, range: hull([-0, limit]), closedLimit: limit }
      : undefined) ??
    (op === '*' && !term.integer ? { unit: term.z, range: hull([-0, 1 - Number.EPSILON / 2]) } : undefined);
  if (!input) return;
  const results = corners(input.range).map((x) => (a === undefined ? apply(x, b!) : apply(a, x)));
  return { ...input, directShift: limit !== undefined, range: hull(results) };
}

// These functions are monotone, including the order of the two zeros.
export function roundUnit(method: 'floor' | 'ceil' | 'trunc' | 'round' | 'sign', term: FloatTerm) {
  const { scaledUnit } = term;
  return (
    scaledUnit && {
      ...scaledUnit,
      directShift: false,
      range: hull(corners(scaledUnit.range).map((x) => Math[method](x))),
    }
  );
}

// A safe integer product is exact. Rounding leaves it unchanged, and dividing by its nonzero scale
// gives the original input exactly. Compute the bound by integer division to avoid rounding it up.
function roundTrip(product: FP | undefined, scale: number | undefined) {
  if (!product || !roundedProduct(product) || !scale || !Number.isSafeInteger(scale)) return;
  for (const i of [1, 2])
    if (constant(product.arg(i) as FP) === scale)
      return {
        input: product.arg(3 - i) as FP,
        limit: Number(BigInt(Number.MAX_SAFE_INTEGER) / BigInt(Math.abs(scale))),
      };
}

// Adding either signed zero preserves strict equality with an integer. A
// nonzero offset can round away too, so this only suffices for equality.
export function unchangedInteger(op: string, a: FloatTerm, b: FloatTerm): Bool | undefined {
  if (op !== '===') return;
  for (const [term, input] of [
    [a, b],
    [b, a],
  ] as const) {
    const round = term.roundTrip;
    if (round?.input.eqIdentity(input.z)) return classify('isInteger', input).and(input.z.abs().le(round.limit));
  }
  const [sum, other] = a.shiftedInteger ? [a.shiftedInteger, b.integer] : [b.shiftedInteger, a.integer];
  if (!sum || !other) return;
  return sum.dividend.eq(0).and(sum.base.eq(other.z));
}

// A sufficient condition for the comparison. The caller must keep the original
// test for every other input, so this never depends on who established it.
export function unitImplies(op: string, a: FloatTerm, b: FloatTerm): Bool | undefined {
  const [term, other] = a.scaledUnit ? [a, b] : [b, a];
  const bound = constant(other.z);
  // shiftedRemainder already gives tighter bounds for both signs before any further arithmetic.
  if (!term.scaledUnit || term.scaledUnit.directShift || bound === undefined) return;
  const { unit, range, closedLimit } = term.scaledUnit;
  const holds = (value: number) => {
    const [x, y] = term === a ? [value, bound] : [bound, value];
    return op === '<' ? x < y : op === '<=' ? x <= y : op === '>' ? x > y : op === '>=' && x >= y;
  };
  if (range.mayNaN || !holds(range.min) || !holds(range.max)) return;
  // For a scaled quotient, include the closed endpoint only if the
  // comparison holds at scale * 1 as well. Avoid bit-blasting division.
  if (
    roundedProduct(term.z) &&
    unit.ctx.isApp(unit) &&
    unit.decl().kind() === Op.Z3_OP_FPA_DIV &&
    unit.arg(0).eqIdentity(unit.ctx.FloatRM.RNE())
  ) {
    for (const i of [1, 2]) {
      if (!term.z.arg(i).eqIdentity(unit)) continue;
      const scale = constant(term.z.arg(3 - i) as FP);
      if (scale === undefined || !holds(scale)) continue;
      const x = unit.arg(1) as FP,
        y = unit.arg(2) as FP;
      return x.ge(0).and(x.le(y)).and(y.gt(0)).and(y.isInf().not());
    }
  }
  const sort = unit.ctx.Float.sort64();
  return unit.ctx.Float.val(0, sort)
    .le(unit)
    .and(closedLimit === undefined ? unit.lt(1) : unit.le(closedLimit));
}

// Multiplying or dividing by 1 returns every binary64 value unchanged,
// including NaN, infinities and both zeros. Apply that only to float32,
// integer and scaled values: rewriting a general product would break the
// structural match with an identical product elsewhere, such as in a
// contract. A power-of-two factor 2^k only
// rounds on overflow or underflow. A nonzero safe integer scaled by at most
// 2^64 either way stays within [2^-64, 2^117], so the result is exact. Scaling
// by a positive factor keeps the sign of zero.
export function scale(
  op: '*' | '/',
  left: FloatTerm,
  factor: number | undefined,
  result: FloatTerm,
): FloatTerm | undefined {
  if (factor === 1 && (left.binary32 || left.integer || left.scaled)) return left;
  if (factor === undefined || !(factor > 0)) return;
  const k = Math.round(Math.log2(factor));
  const base = left.scaled?.base ?? left.integer;
  if (2 ** k !== factor || !base) return;
  const exponent = (left.scaled?.exponent ?? 0) + (op === '*' ? k : -k);
  if (Math.abs(exponent) > 64) return;
  if (exponent === 0) return { ...floating(result.z), integer: base };
  return { ...floating(result.z), scaled: { base, exponent } };
}

/** A choice between a few numbers. Calculating with each of them spares the solver the rounding. */
export function choose(ctx: Context, choices: NonNullable<FloatTerm['choices']>, f = (x: number) => x): FloatTerm {
  const val = (x: number) => ctx.Float.val(x, ctx.Float.sort64());
  const made = choices.map(({ test, value }) => ({ test, value: f(value) }));
  const z = made.reduceRight((other, { test, value }) => ctx.If(test, val(value), other), val(NaN) as FP);
  return { ...floating(z), choices: made };
}

/** The test and the two values of a conditional. */
export function arms(x: FP): [Bool, FP, FP] | undefined {
  return x.ctx.isApp(x) && x.decl().kind() === Op.Z3_OP_ITE ? (x.children() as [Bool, FP, FP]) : undefined;
}

/** `f` of a value, applied to the arms of a conditional. The depth is limited, because arms can share terms. */
export function each<T extends Arith | Bool>(x: FP, f: (x: FP) => T, depth = 4): T {
  const found = depth ? arms(x) : undefined;
  if (!found) return f(x);
  const [test, yes, no] = found;
  return x.ctx.If(test, each(yes, f, depth - 1), each(no, f, depth - 1)) as T;
}

/** The values of an integer that a conditional picks from literals, as in `x < 0 ? -1 : 1`. The arms can share terms. */
export function literals(x: Arith, depth = 4): FloatTerm['choices'] {
  const { ctx } = x;
  if (!depth || !ctx.isApp(x) || x.decl().kind() !== Op.Z3_OP_ITE) return;
  const [test, ...arms] = x.children() as [Bool, Arith, Arith];
  const [yes, no] = arms.map((arm) => {
    const minus = ctx.isApp(arm) && arm.decl().kind() === Op.Z3_OP_UMINUS;
    const z = minus ? (arm.arg(0) as Arith) : arm;
    if (!ctx.isIntVal(z)) return literals(arm, depth - 1);
    return [{ test: ctx.Bool.val(true), value: Number(minus ? -z.value() : z.value()) }];
  });
  return yes && no && [...yes.map((choice) => ({ ...choice, test: test.and(choice.test) })), ...no];
}

// A sufficient condition for a sum of optional offsets to be zero. In particular,
// multiplying a zero by an infinite scale would give NaN, so require finite scales.
function zeroOffset(x: FP, depth = 0): Bool | undefined {
  if (depth >= 12 || !x.ctx.isApp(x)) return;
  const kind = x.decl().kind();
  const at = (i: number) => x.arg(i) as FP;
  if (kind === Op.Z3_OP_ITE && constant(at(1)) === 0) return x.arg(0) as Bool;
  if (kind === Op.Z3_OP_FPA_MUL) {
    if (Number.isFinite(constant(at(1)))) return zeroOffset(at(2), depth + 1);
    if (Number.isFinite(constant(at(2)))) return zeroOffset(at(1), depth + 1);
  }
  if (kind === Op.Z3_OP_FPA_ADD || kind === Op.Z3_OP_FPA_SUB) {
    const a = zeroOffset(at(1), depth + 1);
    const b = a && zeroOffset(at(2), depth + 1);
    if (a && b) return a.and(b);
  }
}

export function arithmetic(ctx: Context, op: string, left: FloatTerm, right: FloatTerm): FloatTerm | undefined {
  const a = left.z;
  const b = right.z;
  const calculate = operations.get(op);
  const [x, y] = [left.choices && constant(b), right.choices && constant(a)];
  if (calculate && x !== undefined) return choose(ctx, left.choices!, (value) => calculate(value, x));
  if (calculate && y !== undefined) return choose(ctx, right.choices!, (value) => calculate(y, value));
  const rounding = ctx.FloatRM.RNE();
  // Multiplication and division by +1 preserve both zero signs and NaN.
  const one = ctx.Float.val(1, ctx.Float.sort64());
  if ((op === '*' || op === '/') && b.eqIdentity(one)) return left;
  if (op === '*' && a.eqIdentity(one)) return right;
  // Rounding a product may overflow or underflow, but only NaN operands
  // and zero times infinity produce NaN. Keep the actual product for its value.
  let classified: Bool | undefined;
  const productNaN = () =>
    (classified ??= classify('isNaN', left)
      .or(classify('isNaN', right))
      .or(a.isZero().and(b.isInf()))
      .or(a.isInf().and(b.isZero())));
  // Lift a conditional unit factor or divisor out of the arithmetic.
  if ((op === '*' || op === '/') && ctx.isApp(b) && b.decl().kind() === Op.Z3_OP_ITE) {
    const [condition, factor, other] = b.children();
    if (ctx.isBool(condition) && ctx.isFP(factor) && other.eqIdentity(one)) {
      const scaled = op === '*' ? a.mul(rounding, factor) : a.div(rounding, factor);
      const result = floating(ctx.If(condition, scaled, a));
      if (op === '*') result.productNaN = productNaN;
      return result;
    }
  }
  // Doubling a binary32 value is exact in binary64, even for subnormals.
  // The only finite values whose doubles do not fit binary32 have exponent
  // 127. Infinities and NaN are unchanged by rounding.
  function doubled(value: FP, input: FP): FloatTerm {
    return {
      ...floating(value),
      binary32Loss: input
        .abs()
        .ge(2 ** 127)
        .and(input.isInf().not()),
    };
  }
  switch (op) {
    case '+':
      if (left.time) {
        const when = zeroOffset(b);
        if (when) return { ...floating(a.add(rounding, b)), unchangedTime: { when, time: a } };
      }
      if (left.binary32 && a.eqIdentity(b)) return doubled(a.add(rounding, b), a);
      // Two nonnegative values cannot produce opposite infinities. This
      // preserves an exact NaN test even if a sum of squares overflows.
      if (left.nonnegativeOrNaN && right.nonnegativeOrNaN)
        return {
          ...floating(a.add(rounding, b)),
          nonnegativeOrNaN: true,
          nanCondition: classify('isNaN', left).or(classify('isNaN', right)),
        };
      return floating(a.add(rounding, b));
    case '-':
      // x % 1 is exact, so x - x % 1 is the integral part of x. A zero is never -0, because x - x is 0.
      if (right.fractionOf?.eqIdentity(a)) {
        const whole = math(ctx, 'trunc', [a])!;
        const sort = ctx.Float.sort64();
        const finite = classify('isFinite', left);
        const value = ctx.If(finite, ctx.If(whole.isZero(), ctx.Float.zero(sort), whole), ctx.Float.NaN(sort));
        return { ...floating(value), nanCondition: finite.not(), finiteCondition: finite };
      }
      // Correct rounding is monotone and +1 is exactly representable.
      if (right.atMostOneOrNaN && a.eqIdentity(one))
        return { ...floating(a.sub(rounding, b)), nonnegativeOrNaN: true, nanCondition: classify('isNaN', right) };
      return {
        ...floating(a.sub(rounding, b)),
        nanCondition: a
          .isNaN()
          .or(b.isNaN())
          .or(a.isInf().and(a.eq(b))),
      };
    case '*': {
      if (a.eqIdentity(b))
        return {
          ...floating(a.mul(rounding, b)),
          nonnegativeOrNaN: true,
          atMostOneOrNaN: left.atMostOneOrNaN && left.atLeastMinusOneOrNaN,
          nanCondition: classify('isNaN', left),
        };
      // Binary64 multiplication is commutative even for signed zero and
      // infinities. SMT has one NaN. Canonicalize operands, never regroup.
      const product = a.id() < b.id() ? a.mul(rounding, b) : b.mul(rounding, a);
      if (left.binary32 && constant(b) === 2) return doubled(product, a);
      if (right.binary32 && constant(a) === 2) return doubled(product, b);
      // Expand classification only for a choice of factors. With ordinary operands
      // the native test shares the product already used in comparisons and loop invariants.
      const selected = (value: FP) => ctx.isApp(value) && value.decl().kind() === Op.Z3_OP_ITE;
      return selected(a) || selected(b) ? { ...floating(product), productNaN } : floating(product);
    }
    case '/': {
      // Division by a positive finite constant is monotone. Rounding preserves the exact endpoints 0/d and d/d.
      const divisor = constant(b);
      const positive = divisor !== undefined && divisor > 0 && Number.isFinite(divisor);
      // Keep the actual rounded quotient for every value-dependent query.
      return {
        ...floating(a.div(rounding, b)),
        roundTrip: roundTrip(left.roundedFrom, divisor),
        nonnegativeOrNaN: positive && left.nonnegativeOrNaN,
        atMostOneOrNaN: positive && left.upperBoundOrNaN !== undefined && left.upperBoundOrNaN <= divisor,
        nanCondition: classify('isNaN', left)
          .or(classify('isNaN', right))
          .or(a.isZero().and(b.isZero()))
          .or(a.isInf().and(b.isInf())),
      };
    }
    case '%': {
      if (divisorSize(b) !== 1) return remainder(left, right);
      // Subtracting the integral part is exact, and an infinity minus itself is NaN. A zero has the sign of a.
      const whole = classify('isInteger', left);
      const finite = classify('isFinite', left);
      const sort = ctx.Float.sort64();
      const zero = ctx.If(a.isNegative(), ctx.Float.zero(sort, true), ctx.Float.zero(sort));
      const rest = a.sub(rounding, math(ctx, 'trunc', [a])!);
      // This holds for every finite a that is not whole. Restating it spares the solver the subtraction
      // where only the range matters, as in 0 <= x % 1 && x % 1 < 1.
      const inRange = rest.abs().lt(1).and(rest.isNegative().eq(a.isNegative()));
      return {
        ...floating(ctx.If(whole.or(finite.and(inRange.not())), zero, rest)),
        nanCondition: finite.not(),
        zeroCondition: whole,
        fractionOf: a,
      };
    }
  }
}

/** The size of a literal divisor. Its sign does not change a remainder. */
export const divisorSize = (divisor: FP) => {
  const value = constant(divisor);
  return value === undefined ? undefined : Math.abs(value);
};

/** Whether `x % divisor` has an exact model for every x: a power of two from 2^-64 to 2^64. */
export const isExactDivisor = (divisor: number | undefined): divisor is number =>
  divisor !== undefined && divisor >= 2 ** -64 && divisor <= 2 ** 64 && 2 ** Math.round(Math.log2(divisor)) === divisor;

// For a power of two up to 2^32 the low word decides divisibility, even for negative inputs.
// A mask can then settle the test without converting its bits to an integer and taking a modulus.
function divisibleByPowerOfTwo(base: IntegerTerm, divisor: bigint): Bool {
  if (base.word?.native && divisor <= 2n ** 32n) {
    const bits = base.word.bits();
    return bits.and(bits.ctx.BitVec.val(divisor - 1n, 32)).eq(bits.ctx.BitVec.val(0, 32));
  }
  return base.z.mod(divisor).eq(0);
}

/**
 * The remainder of a division by anything but 1. JavaScript truncates the quotient, where fp.rem rounds it to nearest.
 * The exact remainder is always a binary64 value, and the sign of the divisor does not matter. This is exact for a power
 * of two from 2^-64 to 2^64, and otherwise for a dividend below twice the divisor. Elsewhere the same operands give the same
 * unknown number in the right range, so a model proves nothing.
 */
function remainder(left: FloatTerm, right: FloatTerm): FloatTerm {
  const x = left.z;
  const { ctx } = x;
  const sort = ctx.Float.sort64();
  const rounding = ctx.FloatRM.RNE();
  const val = (n: number) => ctx.Float.val(n, sort);
  const literal = divisorSize(right.z);
  const divisor = literal === undefined ? right.z.abs() : val(literal);
  const size = x.abs();
  const positive = literal !== undefined && literal > 0;
  const finite = classify('isFinite', left);
  const defined = positive ? finite : finite.and(classify('isNaN', right).or(right.z.isZero()).not());
  const reached = size.ge(divisor).and(x.isInf().not());
  let rest: FP;
  let zeroCondition: Bool | undefined;
  if (isExactDivisor(literal)) {
    zeroCondition =
      left.integer && Number.isSafeInteger(literal)
        ? divisibleByPowerOfTwo(left.integer, BigInt(literal))
        : integer(x, Math.log2(literal));
    // Scaling by a power of two is exact here. The quotient is at least 1, so it does not underflow.
    const quotient = math(ctx, 'trunc', [size.mul(rounding, val(1 / literal))])!;
    const difference = size.sub(rounding, quotient.mul(rounding, divisor));
    // Scaling up can overflow. From 2^52 times the divisor, all binary64 values are already multiples.
    rest = literal < 1 ? (ctx.If(size.ge(2 ** 52 * literal), val(0), difference) as FP) : difference;
  } else {
    const any = ctx.Function.declare('#remainder', sort, sort, sort).call(size, divisor) as FP;
    const known = ctx.If(any.ge(0).and(any.lt(divisor)), any, val(0)) as FP;
    // For divisor <= size <= 2 * divisor the difference is exact, by Sterbenz's lemma. A variable divisor needs no double:
    // rounding is monotone, so the difference is below the divisor for just those sizes.
    const difference = size.sub(rounding, divisor);
    const below = literal === undefined ? difference.ge(0).and(difference.lt(divisor)) : size.lt(val(2 * literal));
    rest = ctx.If(below, difference, known) as FP;
  }
  // A zero has the sign of the dividend.
  const signed = ctx.If(x.isNegative(), rest.neg(), rest);
  return {
    ...floating(ctx.If(size.lt(divisor), x, ctx.If(defined, signed, val(NaN))) as FP),
    nanCondition: defined.not(),
    finiteCondition: defined,
    ...(zeroCondition && { zeroCondition }),
    remainder: { dividend: x, divisor, applies: positive ? reached : reached.and(right.z.isZero().not()), rest },
  };
}

/** Bounds of a remainder, which spare the solver the subtraction. */
export function remainderFacts({ divisor, applies, rest }: NonNullable<FloatTerm['remainder']>): Bool {
  return applies.implies(rest.ge(0).and(rest.lt(divisor)));
}

/** Bounds of a remainder plus or minus a finite number, from its rounded endpoints. Rounding is monotone. */
export function shiftedRemainder(op: string, a: FloatTerm, b: FloatTerm, z: FP): Bool[] | undefined {
  if (op === '-' && b.remainder?.dividend.eqIdentity(a.z)) {
    // A defined remainder has the dividend's sign and at most its magnitude. Subtracting it
    // moves the dividend toward zero. Both endpoints are representable, so rounding cannot pass them.
    const x = a.z;
    const defined = classify('isFinite', b);
    return [defined.and(x.ge(0)).implies(z.ge(0).and(z.le(x))), defined.and(x.le(0)).implies(z.le(0).and(z.ge(x)))];
  }
  const apply = op === '+' || op === '-' ? operations.get(op)! : undefined;
  const [term, other] = a.remainder ? [a, b] : [b, a];
  const step = constant(other.z);
  const divisor = term.remainder && constant(term.remainder.divisor);
  if (!apply || step === undefined || !Number.isFinite(step) || divisor === undefined || !(divisor > 0)) return;
  // The largest remainder is the number just below the divisor.
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, divisor);
  view.setBigUint64(0, view.getBigUint64(0) - 1n);
  const largest = view.getFloat64(0);
  const bounds = (from: number, to: number) => {
    const { min, max } = hull([from, to].map((x) => (term === a ? apply(x, step) : apply(step, x))));
    return z.ge(min).and(z.le(max));
  };
  return [
    z.isNaN().eq(term.z.isNaN()),
    term.z.ge(0).implies(bounds(0, largest)),
    term.z.le(0).implies(bounds(-largest, 0)),
  ];
}

/**
 * `x ** 2`. JavaScript lets an engine approximate a power, so this is not x * x. Only the cases that the specification
 * fixes are exact: NaN, the infinities and both zeros. Trust the host to keep a square in [0, 1] for |x| <= 1.
 */
export function square(base: FloatTerm): FloatTerm {
  const x = base.z;
  const { ctx } = x;
  const sort = ctx.Float.sort64();
  const zero = ctx.Float.zero(sort);
  const any = ctx.Function.declare('#square', sort, sort).call(x) as FP;
  // Restrict this refinement to an input or literal. Comparing a whole coordinate difference to 1
  // makes the solver expand the subtraction even for a query about overflow alone.
  const allowed = ctx.isConst(x) ? any.gt(0).and(x.abs().gt(1).or(any.le(1))) : any.gt(0);
  const finite = ctx.If(allowed, any, zero);
  const known = ctx.If(x.isInf(), ctx.Float.val(Infinity, sort), ctx.If(x.isNaN(), x, finite));
  return {
    ...floating(ctx.If(x.isZero(), zero, known) as FP),
    nonnegativeOrNaN: true,
    nanCondition: classify('isNaN', base),
  };
}

// An odd power preserves both signed zeros, infinities and NaN. Leave other values abstract.
export function cube(base: FloatTerm): FloatTerm {
  const x = base.z;
  const { ctx } = x;
  const sort = ctx.Float.sort64();
  const any = ctx.Function.declare('#cube', sort, sort).call(x) as FP;
  return floating(ctx.If(x.isZero().or(x.isInf()).or(x.isNaN()), x, any) as FP);
}

/**
 * A positive normal x is m * 2^e. For m below 1.5, log2(m) lies in [0, 0.585).
 * Otherwise it lies in (0.584, 1). Allow the engine ample approximation error in either case.
 */
export function log2Bounds(x: FP, result: FP): Bool {
  const { ctx } = x;
  const bits = x.toIEEEBV();
  const e = bits.extract(62, 52).zeroExt(1).sub(1023);
  const middle = e.add(bits.extract(51, 51).zeroExt(11));
  const limit = (offset: number) =>
    ctx.substitute(conversions(ctx).smallInteger, [ctx.BitVec.const('value', 12), middle.add(offset)]) as FP;
  return x
    .isNormal()
    .and(x.isPositive())
    .implies(result.gt(limit(-1)).and(result.lt(limit(1))));
}

/**
 * A finite base above one. Keep the result abstract except at zero, NaN and infinities.
 * The bounds leave room for host approximation, overflow and underflow.
 */
export function literalPower(base: number, exponent: FloatTerm): FloatTerm {
  const x = exponent.z;
  const { ctx } = x;
  const sort = ctx.Float.sort64();
  const val = (n: number) => ctx.Float.val(n, sort);
  const any = ctx.Function.declare('#literalPower', sort, sort, sort).call(val(base), x) as FP;
  const threshold = base <= 10 ? 300 : base <= 1e100 ? 3 : 0;
  const above = any.gt(0.5).and(x.gt(threshold).or(any.lt(1e301)));
  const below = any
    .ge(0)
    .and(any.le(1))
    .and(x.lt(-threshold).or(any.gt(0)));
  const approximate = ctx.If(ctx.If(x.gt(0), above, below), any, val(1));
  const finite = ctx.If(x.isZero(), val(1), approximate);
  const power = ctx.If(x.isNaN(), x, ctx.If(x.isInf(), ctx.If(x.isNegative(), val(0), val(Infinity)), finite));
  return { ...floating(power as FP), nonnegativeOrNaN: true, nanCondition: classify('isNaN', exponent) };
}

/** The binary64 value of 2 ** n for an n from -1074 to 1023. */
const fromExponent = (n: BitVec<12>): FP => {
  const { ctx } = n;
  return ctx.substitute(conversions(ctx).exponent, [ctx.BitVec.const('value', 12), n]) as FP;
};

/**
 * `2 ** x`. The specification fixes 1 for both zeros, NaN for NaN, and `Infinity` and 0 for the infinities. For a whole
 * x from -1074 to 1023 the power is a binary64 value, which engines give exactly, as they do for a power of constants. Any
 * other one is an unknown number that is not negative, and within the ranges that the ES pack gives for `Math.pow`.
 */
export function powerOfTwo(exponent: FloatTerm): FloatTerm {
  const { z: x, integer: known } = exponent;
  const { ctx } = x;
  const sort = ctx.Float.sort64();
  const val = (n: number) => ctx.Float.val(n, sort);
  const literal = constant(x);
  if (literal !== undefined && Number.isInteger(literal) && literal >= -1074 && literal <= 1023)
    return floating(val(2 ** literal));
  const whole = known
    ? known.z.ge(-1074).and(known.z.le(1023))
    : classify('isInteger', exponent).and(x.ge(-1074)).and(x.le(1023));
  const bits = known
    ? ctx.Int2BV(known.z, 12)
    : (ctx.substitute(conversions(ctx).signed, [ctx.Float.const('value', sort), x]) as BitVec<12>);
  const any = ctx.Function.declare('#powerOfTwo', sort, sort).call(x) as FP;
  const above = any.gt(0.5).and(x.gt(300).or(any.lt(1e301)));
  const inRange = ctx.If(x.gt(0), above, any.ge(0).and(any.le(1)));
  const other = ctx.If(x.isInf(), ctx.If(x.isNegative(), val(0), val(Infinity)), ctx.If(inRange, any, val(1)));
  // The integer of a small power, for an exponent that is one.
  const integerPower =
    known &&
    Array.from({ length: 53 }, (_, n) => n).reduceRight<Arith>(
      (rest, n) => ctx.If(known.z.eq(n), ctx.Int.val(2 ** n), rest) as Arith,
      ctx.Int.val(0),
    );
  const power = ctx.If(whole, fromExponent(bits as BitVec<12>), ctx.If(x.isNaN(), x, other)) as FP;
  return {
    ...(integerPower && {
      partly: true,
      guardedSum: { guard: known.z.ge(0).and(known.z.le(52)), z: integerPower },
    }),
    ...floating(power),
    // An exponent that is not positive gives such a power.
    scaledUnit: { unit: power, range: hull([-0, 1]), closedLimit: 1 },
    nonnegativeOrNaN: true,
    nanCondition: classify('isNaN', exponent),
  };
}

/** What holds for every `power` that {@link powerOfTwo} gives for the exponent x. */
export const powerBounds = (x: FP, power: FP): Bool[] => [
  power.isNaN().eq(x.isNaN()),
  x.isZero().implies(power.eq(x.ctx.Float.val(1, x.sort))),
  x.le(0).implies(power.ge(0).and(power.le(1))),
  x.ge(0).implies(power.gt(0.5)),
  x.ge(0).and(x.le(300)).implies(power.lt(1e301)),
];

// For unbiased exponent e in [0,51] the low 52-e fraction bits
// must be zero. Both zeros are integers, nonzero subnormals never are.
// For a multiple of 2^power, the exponents are higher by the power.
function integer(x: FP, power = 0): Bool {
  const bits = x.toIEEEBV();
  const exponent = bits.extract(62, 52);
  const fraction = bits.extract(51, 0);
  const whole = exponent
    .uge(1023 + power)
    .and(
      exponent.uge(1075 + power).or(fraction.shl(exponent.sub(1023 + power).zeroExt(41)).eq(x.ctx.BitVec.val(0, 52))),
    );
  return x.isZero().or(x.isNormal().and(whole));
}

/** The x of `Number.isInteger(x)`, as `integer` writes this test. */
export function integerInput(test: Bool): FP | undefined {
  const isA = (t: Bool | FP, kind: Op) => t.ctx.isApp(t) && t.decl().kind() === kind;
  if (!isA(test, Op.Z3_OP_OR) || !test.numArgs() || !isA(test.arg(0) as Bool, Op.Z3_OP_FPA_IS_ZERO)) return;
  const x = test.arg(0).arg(0) as FP;
  return x.sort.ebits() === 11 && x.sort.sbits() === 53 && integer(x).eqIdentity(test) ? x : undefined;
}

export function classify(method: string, term: FloatTerm): Bool {
  const x = term.z;
  if (term.digits) {
    const { digits, ...rest } = term;
    return x.ctx.If(digits.when, x.ctx.Bool.val(method !== 'isNaN'), classify(method, rest));
  }
  if (term.integer) return x.ctx.Bool.val(method !== 'isNaN');
  if (term.whole && term.whole.limit <= Number.MAX_SAFE_INTEGER)
    return method === 'isNaN' ? term.whole.valid.not() : term.whole.valid;
  if (term.sum && method === 'isSafeInteger') {
    // A rounded sum is safe exactly where the mathematical sum is.
    // For finiteness, use the bit bound below. A long sequence of
    // nonnegative additions can eventually overflow to infinity.
    const { z } = term.sum;
    return z.ge(Number.MIN_SAFE_INTEGER).and(z.le(Number.MAX_SAFE_INTEGER));
  }
  if (term.scaled) {
    const { base, exponent } = term.scaled;
    if (method === 'isNaN' || method === 'isFinite') return x.ctx.Bool.val(method === 'isFinite');
    const whole = exponent > 0 ? x.ctx.Bool.val(true) : base.z.mod(2n ** BigInt(-exponent)).eq(0);
    if (method === 'isInteger' || exponent <= 0) return whole;
    const bound = Math.floor(Number.MAX_SAFE_INTEGER / 2 ** exponent);
    return base.z.le(bound).and(base.z.ge(-bound));
  }
  if (term.bits && method !== 'isSafeInteger') return x.ctx.Bool.val(method !== 'isNaN');
  switch (method) {
    case 'isNaN':
      return term.nanCondition ?? term.productNaN?.() ?? x.isNaN();
    case 'isFinite':
      return term.finiteCondition ?? x.isInf().or(x.isNaN()).not();
    case 'isInteger':
      return integer(x);
    case 'isSafeInteger':
      return integer(x).and(x.abs().le(Number.MAX_SAFE_INTEGER));
    default:
      throw new Error('Unknown Number predicate');
  }
}

export function math(ctx: Context, method: string, args: FP[]): FP | undefined {
  const x = args[0];
  const val = (n: number) => ctx.Float.val(n, ctx.Float.sort64());
  switch (method) {
    case 'floor':
    case 'ceil':
    case 'trunc':
    case 'round': {
      const value = ctx.Float.const('value', ctx.Float.sort64());
      const integral = (op: 'floor' | 'ceil' | 'trunc' | 'round') =>
        ctx.substitute(conversions(ctx)[op], [value, x]) as FP;
      if (method !== 'round') return integral(method);
      // RNA rounds ties away from zero. JS breaks ties toward +Infinity,
      // so a negative half-integer instead rounds toward zero (including
      // -0.5 -> -0). Removing the integral part is exact for finite x.
      const trunc = integral('trunc');
      return ctx.If(x.sub(ctx.FloatRM.RNE(), trunc).eq(val(-0.5)), trunc, integral('round'));
    }
    case 'abs':
      return x.abs();
    case 'sign':
      return ctx.If(x.isZero().or(x.isNaN()), x, ctx.If(x.isNegative(), val(-1), val(1)));
    case 'min':
    case 'max': {
      const min = method === 'min';
      return args.reduce((a, b) => {
        // Prefer -0 for min and +0 for max regardless of argument order.
        const tie = a
          .isZero()
          .and(b.isZero())
          .and(min ? a.isNegative() : a.isPositive());
        const prefer = (min ? a.lt(b) : a.gt(b)).or(tie);
        return ctx.If(a.isNaN().or(prefer), a, b);
      });
    }
  }
}

// fp.to_ieee_bv is unspecified for NaN. Test NaN first, then decode the
// precise 64 bits, since decimal numeral conversion can lose a zero sign.
export function modelFloat(ctx: Context, model: Model, x: FP): number | undefined {
  if (ctx.isTrue(model.eval(x.isNaN(), true))) return NaN;
  const bits = model.eval(x.toIEEEBV(), true);
  // The value can depend on a quantifier, such as whether an array includes it.
  if (!ctx.isBitVecVal(bits)) return;
  const bytes = new DataView(new ArrayBuffer(8));
  bytes.setBigUint64(0, bits.value());
  return bytes.getFloat64(0);
}

export function displayFloat(ctx: Context, model: Model, x: FP): string {
  const value = modelFloat(ctx, model, x);
  if (value === undefined) return 'unknown';
  return Object.is(value, -0) ? '-0' : String(value);
}

// The JS binding has no high-level constructor for these SMT conversions.
// Parse only fixed templates once per context and substitute typed ASTs.
// A signed 54-bit vector represents the entire safe integer interval.
const templates = new WeakMap<
  Context,
  Record<'promote' | 'widen' | 'fround' | 'round' | 'ceil' | 'floor' | 'trunc' | 'exponent' | 'smallInteger', FP> & {
    signed: Expr;
  }
>();
function conversions(ctx: Context) {
  let result = templates.get(ctx);
  if (!result) {
    const parse = (input: string, body: string) => {
      const eq = ctx.ast_from_string(`(declare-const value ${input})(assert (= ${body} (_ +zero 11 53)))`);
      if (!ctx.isBool(eq)) throw new Error('Invalid conversion formula');
      const term = eq.arg(0);
      if (!ctx.isFP(term)) throw new Error('Invalid conversion result');
      return term;
    };
    // The bits of a whole number from -1074 to 1023.
    const cut = ctx.ast_from_string(
      '(declare-const value (_ FloatingPoint 11 53))(assert (= ((_ fp.to_sbv 12) RTZ value) (_ bv0 12)))',
    ) as Bool;
    let smallInteger: FP | undefined;
    result = {
      signed: cut.arg(0),
      // Below 2^-1022, a power is subnormal: one bit of the significand is set.
      exponent: parse(
        '(_ BitVec 12)',
        `(ite (bvslt value (bvneg (_ bv1022 12)))
          (fp #b0 (_ bv0 11) (bvshl (_ bv1 52) ((_ sign_extend 40) (bvadd value (_ bv1074 12)))))
          (fp #b0 ((_ extract 10 0) (bvadd value (_ bv1023 12))) (_ bv0 52)))`,
      ),
      // Allocate the extra terms only for log2. Term numbering can change the search in unrelated proofs.
      get smallInteger() {
        return (smallInteger ??= parse('(_ BitVec 12)', '((_ to_fp 11 53) RNE value)'));
      },
      promote: parse('Int', '((_ to_fp 11 53) RNE ((_ int_to_bv 54) value))'),
      floor: parse('(_ FloatingPoint 11 53)', '(fp.roundToIntegral RTN value)'),
      ceil: parse('(_ FloatingPoint 11 53)', '(fp.roundToIntegral RTP value)'),
      trunc: parse('(_ FloatingPoint 11 53)', '(fp.roundToIntegral RTZ value)'),
      round: parse('(_ FloatingPoint 11 53)', '(fp.roundToIntegral RNA value)'),
      widen: parse('(_ FloatingPoint 8 24)', '((_ to_fp 11 53) RNE value)'),
      fround: parse('(_ FloatingPoint 11 53)', '((_ to_fp 11 53) RNE ((_ to_fp 8 24) RNE value))'),
    };
    templates.set(ctx, result);
  }
  return result;
}

export function promote(x: Arith, negativeZero?: Bool): FP {
  const ctx = x.ctx;
  const sort = ctx.Float.sort64();
  const value = ctx.isIntVal(x)
    ? ctx.Float.val(Number(x.value()), sort)
    : (ctx.substitute(conversions(ctx).promote, [ctx.Int.const('value'), x]) as FP);
  return negativeZero ? ctx.If(negativeZero, ctx.Float.zero(sort, true), value) : value;
}

/** The integer that `promote` made this value from. The two are equal if the integer is safe. */
export function promoted(x: FP): Arith | undefined {
  const { ctx } = x;
  if (!ctx.isApp(x) || x.decl().kind() !== Op.Z3_OP_FPA_TO_FP) return;
  const bits = x.children().at(-1)!;
  const z = ctx.isApp(bits) && bits.decl().kind() === Op.Z3_OP_INT2BV ? (bits.arg(0) as Arith) : undefined;
  return z && promote(z).eqIdentity(x) ? z : undefined;
}

/** Any binary64 value as a time value, which is NaN or an integer in range and not -0. */
export function dateTime(x: FP): FloatTerm {
  const { ctx } = x;
  const valid = x.abs().le(maxTime).and(integer(x)).and(x.isZero().and(x.isNegative()).not());
  return { ...floating(ctx.If(valid, x, ctx.Float.NaN(ctx.Float.sort64()))), time: true };
}
/** The time value of `new Date(x)` for a number, as TimeClip gives it (ECMA-262 §21.4.1.31). */
export function timeClip(x: FP): FP {
  const { ctx } = x;
  const whole = math(ctx, 'trunc', [x])!;
  const zero = ctx.Float.val(0, ctx.Float.sort64());
  return ctx.If(x.abs().le(maxTime), ctx.If(whole.isZero(), zero, whole), ctx.Float.NaN(ctx.Float.sort64()));
}

/** Every value of a float32 heap cell is a binary32 input widened exactly
 * to binary64. This avoids solving a symbolic round-trip constraint. */
export function singleInput(ctx: Context, name: string): FloatTerm {
  const sort = ctx.Float.sort32();
  const z = ctx.substitute(conversions(ctx).widen, [ctx.Float.const('value', sort), ctx.Float.const(name, sort)]) as FP;
  return { ...floating(z), binary32: true };
}

export function fround(x: FP): FP {
  const ctx = x.ctx;
  return ctx.substitute(conversions(ctx).fround, [ctx.Float.const('value', ctx.Float.sort64()), x]) as FP;
}

// Reducing endpoint weights before bit-blasting avoids a symbolic 53-bit
// multiplication. All rewrites preserve signed zero and exceptional values.
export function specialize(test: Bool, variable: FP, value: 0 | 1): Bool {
  const ctx = test.ctx;
  if (!ctx.isConst(variable) || variable.decl().kind() !== Op.Z3_OP_UNINTERPRETED) return test;
  const sort = ctx.Float.sort64();
  const positive = ctx.Float.zero(sort);
  const negative = ctx.Float.zero(sort, true);
  const one = ctx.Float.val(1, sort);
  const zero = (x: FP) => x.eqIdentity(positive) || x.eqIdentity(negative);
  function substitute(replacement: FP): Bool {
    const zeroOrNaN = new Set<number>();
    const cache = new Map<number, Expr>();
    function rewrite(term: Expr): Expr {
      if (term.eqIdentity(variable)) return replacement;
      if (!ctx.isApp(term) || !term.numArgs()) return term;
      const prior = cache.get(term.id());
      if (prior) return prior;
      const args = term.children().map(rewrite);
      const [rm, a, b] = args;
      const op = term.decl().kind();
      let result: Expr | undefined;
      if (args.length === 3 && ctx.isFP(a) && ctx.isFP(b) && rm.eqIdentity(ctx.FloatRM.RNE())) {
        if (op === Op.Z3_OP_FPA_SUB && a.eqIdentity(one)) {
          if (b.eqIdentity(one)) result = positive;
          if (zero(b)) result = one;
        }
        if (op === Op.Z3_OP_FPA_ADD && (zeroOrNaN.has(a.id()) || zeroOrNaN.has(b.id()))) {
          // In round-to-nearest, adding a signed zero preserves the other operand,
          // except that opposite zeros sum to +0. Keep NaN from either operand.
          const [z, x] = zeroOrNaN.has(a.id()) ? [a, b] : [b, a];
          result = ctx.If(z.isNaN(), z, ctx.If(z.eq(positive).and(x.isZero()), positive, x));
        }
        if (op === Op.Z3_OP_FPA_MUL) {
          if (a.eqIdentity(one)) result = b;
          if (b.eqIdentity(one)) result = a;
          if (zero(a) || zero(b)) {
            const [z, x] = zero(a) ? [a, b] : [b, a];
            const known = constant(x);
            if (known !== undefined && Number.isFinite(known)) {
              const minus = z.eqIdentity(negative) !== (known < 0 || Object.is(known, -0));
              result = minus ? negative : positive;
            } else {
              const signed = ctx.If(x.isNegative(), z.neg(), z);
              result = ctx.If(x.isNaN().or(x.isInf()), ctx.Float.val(NaN, sort), signed);
            }
            zeroOrNaN.add(result.id());
          }
        }
      }
      // `call` takes as many arguments as the declaration has, but `and`, `or`, `+` and others can have more.
      result ??= ctx.substitute(term, ...term.children().map((child, i): [Expr, Expr] => [child, args[i]!]));
      cache.set(term.id(), result);
      return result;
    }
    return rewrite(test) as Bool;
  }
  // JavaScript strict equality does not distinguish the two zeros.
  return value === 1 ? substitute(one) : ctx.If(variable.eq(positive), substitute(positive), substitute(negative));
}

// Look through conjunctions only. Limit the walk on long paths.
function* conjuncts(path: Bool) {
  const pending = [path];
  const seen = new Set<number>();
  for (const fact of pending) {
    if (seen.size >= 64) break;
    if (seen.has(fact.id()) || !fact.ctx.isApp(fact)) continue;
    seen.add(fact.id());
    yield fact;
    if (fact.decl().kind() === Op.Z3_OP_AND) pending.push(...(fact.children() as Bool[]));
  }
}

/** A safe integer divided by a power of two on a path that tests divisibility. */
export function dividedInteger(path: Bool, x: FloatTerm): FloatTerm | undefined {
  if (!x.scaled || x.scaled.exponent >= 0) return;
  const { base, exponent } = x.scaled;
  const d = 2n ** BigInt(-exponent);
  const divisible = divisibleByPowerOfTwo(base, d);
  for (const fact of conjuncts(path))
    if (fact.eqIdentity(divisible))
      return { ...x, integer: { sort: 'number', z: base.z.div(d), negativeZero: base.negativeZero } };
}

// A zero conjunct on the path fixes the input up to its sign.
export function specializeZero(path: Bool, test: Bool): Bool {
  for (const fact of conjuncts(path)) {
    const kind = fact.decl().kind();
    if (kind === Op.Z3_OP_AND && fact.numArgs() === 2) {
      const left = fact.arg(0);
      if (
        fact.ctx.isApp(left) &&
        left.decl().kind() === Op.Z3_OP_FPA_LE &&
        constant(left.arg(1) as FP) === 0 &&
        fact.eqIdentity(compare('===', left.arg(0) as FP, left.arg(1) as FP)!)
      )
        return specialize(test, left.arg(0) as FP, 0);
    }
    if (kind === Op.Z3_OP_FPA_IS_ZERO) return specialize(test, fact.arg(0) as FP, 0);
  }
  return test;
}

// Find a comparison of x with a promoted integer, including a signed zero.
export function upperInteger(path: Bool, x: FP) {
  for (const bound of conjuncts(path)) {
    if (bound.decl().kind() !== Op.Z3_OP_FPA_LE || !bound.arg(0).eqIdentity(x)) continue;
    const upper = bound.arg(1) as FP;
    const choice = arms(upper);
    if (choice && constant(choice[1]) !== 0) continue;
    const n = promoted(choice ? choice[2] : upper);
    if (n) return { bound, n, limit: choice ? x.ctx.If(choice[0], x.ctx.Int.val(0), n) : n };
  }
}

// Preserve identical arguments across calls without assuming that a given
// platform rounds Math functions correctly. The ES declarations
// still provide domain checks and bounds at executable call sites.
export function abstractMath(ctx: Context, method: string, args: FP[]): FloatTerm {
  const sort = ctx.Float.sort64();
  const fn =
    args.length === 1
      ? ctx.Function.declare('Math.' + method, sort, sort).call(args[0])
      : ctx.Function.declare('Math.' + method, sort, sort, sort).call(args[0], args[1]);
  return floating(fn);
}

function roundedOperands(x: FP, kind: Op) {
  const ctx = x.ctx;
  if (ctx.isApp(x) && x.decl().kind() === kind && x.arg(0).eqIdentity(ctx.FloatRM.RNE()))
    return [x.arg(1) as FP, x.arg(2) as FP] as const;
}

// For 1 <= a <= b finite, (a*t)/b or (a/b)*t exceeds the real sine or cosine
// by at most 2^-40 (the host error) plus 2^-50 for rounding when 0 <= t <= 1.
// Two angles d apart in the first quadrant differ in sine (or cosine) by at
// least 1-cos(d) >= 2*d^2/pi^2. Thus d = 2^-18 already exceeds the possible
// displacement toward the endpoint. Allow 2^-17 for the inverse and subtraction too.
export function inverseTrigBound(name: 'Math.asin' | 'Math.acos', x: FP, result: FP): Bool | undefined {
  const ctx = x.ctx;
  const quotient = roundedOperands(x, Op.Z3_OP_FPA_DIV);
  const product = roundedOperands(quotient?.[0] ?? x, Op.Z3_OP_FPA_MUL);
  if (!product) return;
  const cosine = name === 'Math.acos';
  for (const [t, factor] of [product, [product[1], product[0]]] as const) {
    if (!ctx.isApp(t) || t.numArgs() !== 1 || !ctx.isFP(t.arg(0))) continue;
    const angle = t.arg(0) as FP;
    if (!abstractMath(ctx, cosine ? 'cos' : 'sin', [angle]).z.eqIdentity(t)) continue;
    const ratio = quotient ? ([factor, quotient[1]] as const) : roundedOperands(factor, Op.Z3_OP_FPA_DIV);
    if (!ratio) continue;
    const [a, b] = ratio;
    const guard = ctx.And(
      a.ge(1),
      a.le(b),
      b.isInf().not(),
      angle.ge(0),
      angle.le(Math.PI / 2),
      t.ge(0),
      t.le(1),
      x.ge(0),
      x.le(1),
    );
    const rm = ctx.FloatRM.RNE();
    const difference = cosine ? result.sub(rm, angle) : angle.sub(rm, result);
    return guard.implies(difference.ge(-(2 ** -17)));
  }
}

// Given absolute implementation error <= 2^-52 on |x| <= 2^-10 radians,
// |sin(x)-x| <= |x|^3/6 and 1-cos(x) <= x^2/2 leave slack for both
// implementation error and endpoint rounding (at most 2^-63 here).
export function smallAngleBound(method: 'sin' | 'cos', x: FP, result: FP): Bool {
  const ctx = x.ctx;
  const radius = ctx.Float.val(2 ** -10, ctx.Float.sort64());
  const within = x.abs().le(radius);
  if (method === 'cos') return within.implies(result.ge(ctx.Float.val(1 - 2 ** -20, ctx.Float.sort64())));
  const delta = ctx.Float.val(2 ** -32, ctx.Float.sort64());
  const rm = ctx.FloatRM.RNE();
  return within.implies(result.ge(x.sub(rm, delta)).and(result.le(x.add(rm, delta))));
}

// In exponential interpolation the weight t and its complement 1-t
// are both in [0,1]. Multiplying a finite value by either cannot overflow.
export function interpolationFacts(op: string, x: FP, y: FP, z: FP): Bool[] | undefined {
  const finite = (a: FP) => a.isNaN().or(a.isInf()).not();
  const unit = (a: FP) => a.ge(0).and(a.le(1));
  if (op === '-' && constant(x) === 1) return [unit(y).implies(unit(z))];
  if (op === '+') return [finite(x).and(finite(y)).implies(z.isNaN().not())];
  if (op !== '*') return;
  return [
    finite(x).and(finite(y)).implies(z.isNaN().not()),
    x
      .le(0)
      .and(y.ge(0))
      .or(x.ge(0).and(y.le(0)))
      .implies(z.isNaN().or(z.le(0))),
    unit(x)
      .and(finite(y))
      .or(unit(y).and(finite(x)))
      .implies(finite(z)),
  ];
}

// Track bounds for clamped coordinates. For min an upper
// bound on one input suffices, while a lower bound must hold for all inputs.
// The dual conditions apply to max. Every bound excludes NaN separately.
export function unitBounds(ctx: Context, op: 'min' | 'max' | 'select', terms: FloatTerm[]) {
  const one = ctx.Float.val(1, ctx.Float.sort64());
  const zero = ctx.Float.zero(ctx.Float.sort64());
  const nonnegative = (x: FloatTerm) => !!x.nonnegativeOrNaN || x.z.eqIdentity(zero) || x.z.eqIdentity(one);
  const lower = (x: FloatTerm) => !!x.atLeastMinusOneOrNaN || nonnegative(x) || x.z.eqIdentity(one.neg());
  const upper = (x: FloatTerm) =>
    !!x.atMostOneOrNaN || x.z.eqIdentity(one.neg()) || x.z.eqIdentity(one) || x.z.eqIdentity(zero);
  const tightest = op === 'min' ? Math.min : Math.max;
  const bound = terms.reduce(
    (limit, x) => tightest(limit, x.upperBoundOrNaN ?? constant(x.z) ?? Infinity),
    op === 'min' ? Infinity : -Infinity,
  );
  return {
    ...(Number.isFinite(bound) && { upperBoundOrNaN: bound }),
    nonnegativeOrNaN: op === 'max' ? terms.some(nonnegative) : terms.every(nonnegative),
    atMostOneOrNaN: op === 'min' ? terms.some(upper) : terms.every(upper),
    atLeastMinusOneOrNaN: op === 'max' ? terms.some(lower) : terms.every(lower),
  };
}

// A guard and its negation can share a costly square root. Treat every
// non-propositional predicate as an independent Boolean. Unsat of this
// relaxation proves unsat of the original, but a model proves nothing.
// Two branches with equal results show it only arm by arm, so split on the
// tests inside the arithmetic. The first arm with a model ends the search, and
// so does the resource limit, which all arms share from the count `start` on.
export async function booleanContradiction(
  formula: Bool,
  timeoutMs?: number,
  splits = 16,
  start?: number,
  equalities = true,
): Promise<boolean> {
  const ctx = formula.ctx;
  const cache = new Map<number, Bool>();
  // A substitution can change the ids by which `arithmetic` orders two factors, so equal products need one name.
  const names = new Map<number | string, number>();
  function name(t: Expr): number {
    let known = names.get(t.id());
    if (known === undefined) {
      const args = ctx.isApp(t) ? t.children().map(name) : [];
      if (args.length && t.decl().kind() === Op.Z3_OP_FPA_MUL) args.sort((a, b) => a - b);
      const shape = args.length ? [t.decl().id(), ...args].join() : 't' + t.id();
      known = names.get(shape) ?? t.id();
      names.set(shape, known).set(t.id(), known);
    }
    return known;
  }
  function relax(t: Expr): Bool {
    const previous = cache.get(t.id());
    if (previous) return previous;
    const op = ctx.isApp(t) ? t.decl().kind() : undefined;
    let result: Bool;
    switch (op) {
      case Op.Z3_OP_TRUE:
      case Op.Z3_OP_FALSE:
        result = t as Bool;
        break;
      case Op.Z3_OP_NOT:
        result = relax(t.arg(0)).not();
        break;
      case Op.Z3_OP_AND:
        result = ctx.And(...t.children().map(relax));
        break;
      case Op.Z3_OP_OR:
        result = ctx.Or(...t.children().map(relax));
        break;
      case Op.Z3_OP_ITE:
        result = ctx.If(relax(t.arg(0)), relax(t.arg(1)), relax(t.arg(2)));
        break;
      default:
        // The comparison of an integer constant with a literal costs nothing and decides the paths of an unrolled loop.
        // The equality of two of them costs a little more, so only `equalities` keeps it.
        result =
          ((op === Op.Z3_OP_LE || op === Op.Z3_OP_GE) && ctx.isIntVal(t.arg(1)) && ctx.isConst(t.arg(0))) ||
          (equalities &&
            op === Op.Z3_OP_EQ &&
            t.children().every((x) => ctx.isIntVal(x) || (ctx.isInt(x) && ctx.isConst(x))))
            ? (t as Bool)
            : op === Op.Z3_OP_EQ && name(t.arg(0)) === name(t.arg(1))
              ? ctx.Bool.val(true)
              : ctx.Bool.const('atom' + name(t));
    }
    cache.set(t.id(), result);
    return result;
  }
  const solver = new ctx.Solver();
  try {
    const from = start ?? resourceCount(solver);
    const left = () => resourceLimits.boolean - resourceDelta(from, resourceCount(solver));
    const simple = (await ctx.simplify(formula)) as Bool;
    const test = relax(simple);
    if (ctx.isFalse(test)) return true;
    // Zero would mean no limit to Z3.
    if (ctx.isTrue(test) || left() <= 0) return false;
    limitSolver(solver, left(), timeoutMs);
    solver.add(test);
    if ((await solver.check()) === 'unsat') return true;
    const choice = splits && innerTest(simple);
    if (!choice) return false;
    for (const value of [true, false]) {
      // Keep the test itself, which can exclude another one, as x === 0 and x === y do for a positive y.
      const arm = ctx.And(value ? choice : choice.not(), ctx.substitute(simple, [choice, ctx.Bool.val(value)]) as Bool);
      if (left() <= 0 || !(await booleanContradiction(arm, timeoutMs, splits - 1, from, equalities))) return false;
    }
    return true;
  } finally {
    solver.release();
  }
}

// A comparison that chooses between two numbers and does not itself depend on such a choice.
function innerTest(formula: Expr): Bool | undefined {
  const { ctx } = formula;
  const seen = new Set<number>();
  function find(t: Expr): Bool | undefined {
    if (seen.has(t.id()) || !ctx.isApp(t)) return;
    seen.add(t.id());
    for (const child of t.children()) {
      const found = find(child);
      if (found) return found;
    }
    if (t.decl().kind() !== Op.Z3_OP_ITE || ctx.isBool(t)) return;
    let test = t.arg(0);
    while ([Op.Z3_OP_NOT, Op.Z3_OP_AND, Op.Z3_OP_OR].includes((test as Bool).decl().kind())) test = test.arg(0);
    return test as Bool;
  }
  return find(formula);
}

// Arithmetic here describes the contract, independently of the rounded
// operations that computed the observed result.
export function withinError(method: string, args: FP[], budget: number): Bool {
  const [x, y] = args;
  const tolerance = args.at(-1)!;
  const ctx = x.ctx;
  const finite = ctx.And(...args.map((value) => value.isInf().or(value.isNaN()).not()));
  if (method === 'withinUlps') {
    const rank = (v: FP) => {
      const bits = v.toIEEEBV();
      return ctx.If(v.isNegative(), bits.not(), bits.xor(1n << 63n));
    };
    const a = rank(x),
      b = rank(y);
    return finite.and(ctx.If(a.uge(b), a.sub(b), b.sub(a)).ule(BigInt(budget)));
  }
  if (method === 'withinAbsolute') {
    // Upward rounding compares exactly to a representable threshold.
    const rm = ctx.FloatRM.RTP();
    return finite.and(x.sub(rm, y).le(tolerance)).and(y.sub(rm, x).le(tolerance));
  }
  const abs = (v: Arith) => ctx.If(v.ge(0), v, v.neg());
  if (method === 'withinRelative')
    return finite
      .and(y.isZero().not())
      .and(abs(x.toReal().sub(y.toReal())).le(abs(y.toReal()).mul(tolerance.toReal())));
  if (method === 'withinMidpoint') {
    const delta = x.toReal().mul(2).sub(y.toReal()).sub(args[2].toReal());
    const exact = finite.and(abs(delta).le(tolerance.toReal().mul(2)));
    if (budget < 2 * Number.MIN_VALUE) return exact;
    // If |a|, |b| <= L, with L <= 2^1022, the sum cannot overflow.
    // Rounding it to nearest incurs at most 2^-53 * 2L + 2^-1075.
    // Halving is exact except for subnormal rounding (<= 2^-1075).
    // Thus the error <= L * 2^-53 + 3/4 * MIN_VALUE <= budget.
    const limit = Math.min(2 ** 1022, budget * 2 ** 52);
    const rm = ctx.FloatRM.RNE();
    const z = args[2];
    const sum = y.add(rm, z);
    const half = sum.mul(rm, 0.5);
    const small = y.abs().le(limit).and(z.abs().le(limit));
    return small.and(x.eq(half)).or(exact);
  }
  throw new Error('Unexpected error predicate');
}

// A necessary condition on a rounded result. Replacing that result with
// a fresh float is useful only for an unsat proof. A model proves nothing.
export function rangeFacts(z: FP, bounds: Iterable<number>): Bool[] {
  const ctx = z.ctx;
  const finite = (x: FP) => x.isInf().not().and(x.ge(0));
  const product = roundedOperands(z, Op.Z3_OP_FPA_MUL);
  if (product) {
    const [a, b] = product;
    // Even an overflowing product is ordered. Exclude 0 times infinity.
    if (!ctx.isConst(a) || !ctx.isConst(b)) return [];
    return [finite(a).and(finite(b)).implies(z.ge(0))];
  }
  const sum = roundedOperands(z, Op.Z3_OP_FPA_ADD);
  if (!sum) return [];
  for (const [a, step] of [sum, [sum[1], sum[0]]] as const) {
    const factors = roundedOperands(step, Op.Z3_OP_FPA_MUL);
    if (!factors) continue;
    for (const [difference, t] of [factors, [factors[1], factors[0]]] as const) {
      const choice = arms(difference);
      const integer = promoted(choice && constant(choice[1]) === 0 ? choice[2] : difference);
      if (integer && arms(a) && arms(t)) {
        // An offset and scale selected from the same table share the
        // branch tests. Follow them together, keeping a guard on each
        // constant pair. Unrecognized leaves yield no information.
        const facts: Bool[] = [];
        let remaining = 32;
        const visit = (offset: FP, scale: FP, guard: Bool): void => {
          if (--remaining < 0) return;
          const x = arms(offset),
            y = arms(scale);
          if (x && y && x[0].eqIdentity(y[0])) {
            visit(x[1], y[1], guard.and(x[0]));
            visit(x[2], y[2], guard.and(x[0].not()));
            return;
          }
          const start = constant(offset),
            rate = constant(scale);
          if (start === undefined || rate === undefined || !(start >= 0) || !(rate > 0)) return;
          for (const upper of bounds) {
            const count = Math.floor((upper - start) / rate);
            // Rounded multiplication and addition are monotone for these
            // nonnegative operands. Check the rounded endpoint itself.
            if (
              !Number.isSafeInteger(upper) ||
              !Number.isSafeInteger(count) ||
              count < 0 ||
              !(start + rate * count <= upper)
            )
              continue;
            facts.push(
              guard
                .and(integer.ge(0))
                .and(integer.le(count))
                .implies(z.ge(0).and(z.le(upper))),
            );
          }
        };
        visit(a, t, ctx.Bool.val(true));
        if (facts.length) return facts;
      }
      const sub = roundedOperands(difference, Op.Z3_OP_FPA_SUB);
      if (!sub || !sub[1].eqIdentity(a)) continue;
      const b = sub[0];
      const guard = a.ge(0).and(a.le(b)).and(t.ge(0)).and(t.le(1));
      // For 0 <= a <= b <= K, rounded b-a exceeds b-a by at most
      // K*epsilon (subnormal differences are exact). Scaling by t cannot
      // increase it. The final addition rounds monotonically, so compute
      // the upper endpoint with the same binary64 rounding.
      return [...bounds]
        .filter((k) => k >= 1 && Number.isSafeInteger(k))
        .map((k) => guard.and(b.le(k)).implies(z.ge(a).and(z.le(k + k * Number.EPSILON))));
    }
  }
  return [];
}
