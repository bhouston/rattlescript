import { Z3_decl_kind as Op, type BitVec, type Bool, type Context, type Expr as Z3Expr, type FP } from 'z3-solver';
import { classify, constant, floating, type FloatTerm, type IntegerTerm } from './float64.js';

/** The low 32 bits of a number, which are all that the 32-bit operators read. */
export interface Word {
  /** Builds no Z3 term before the first call, because an extra term can change how later queries are answered. */
  bits: () => BitVec<32>;
  /** The number is these bits, read as an int32 or a uint32. Absent if it can have more bits. */
  as?: 'int32' | 'uint32';
  /** The integer term was made from these bits, so the solver compares the bits more easily. It is never -0. */
  native?: boolean;
  /** Whether a mask or a shift made the number, or a sum or a product of such numbers. */
  origin?: 'masked' | 'mixed' | undefined;
  /** At least this many of the lowest bits are 0. */
  zeros?: number;
}

const pattern = (ctx: Context, value: number) => ctx.BitVec.val(value >>> 0, 32);

export function word(bits: () => BitVec<32>, as?: Word['as']): Word {
  let made: BitVec<32> | undefined;
  return { bits: () => (made ??= bits()), as };
}

/** The result of an operator. It is never -0. */
export function fromBits(z: BitVec<32>, as: 'int32' | 'uint32'): IntegerTerm {
  return { sort: 'number', z: z.ctx.BV2Int(z, as === 'int32'), word: { bits: () => z, as, native: true } };
}

/** ToInt32 and ToUint32, which give the same bits. */
export function toWord(value: IntegerTerm | FloatTerm): BitVec<32> {
  const { ctx } = value.z;
  if (value.sort === 'float64')
    return value.integer ? toWord(value.integer) : (value.word?.()?.bits ?? truncate(value.z));
  if (value.word) return value.word.bits();
  if (value.original) return truncate(value.original);
  return ctx.isIntVal(value.z) ? ctx.BitVec.val(BigInt.asUintN(32, value.z.value()), 32) : ctx.Int2BV(value.z, 32);
}

/**
 * The binary64 value x that a term truncates, by the id of that term. The entry holds the term, because Z3
 * gives the id of a freed term to another one.
 */
const sources = new WeakMap<Context, Map<number, { result: BitVec<32>; x: FP }>>();

// A finite value is significand * 2^(exponent - 1075), with 53 bits in the significand. Shift the
// significand to drop the fraction, keep the low 32 bits and then apply the sign, since truncation
// is symmetric. All bits are fraction below 2^0, and multiples of 2^32 from 2^84.
function truncate(x: FP): BitVec<32> {
  const { ctx } = x;
  const literal = constant(x);
  if (literal !== undefined) return pattern(ctx, literal);
  const encoded = x.toIEEEBV();
  const exponent = encoded.extract(62, 52).zeroExt(42);
  const significand = ctx.Concat(ctx.BitVec.val(1, 1), encoded.extract(51, 0)) as BitVec;
  const magnitude = ctx.If(
    exponent.ule(1075),
    significand.lshr(exponent.neg().add(1075)),
    significand.shl(exponent.sub(1075)),
  );
  // The encoding of NaN is unspecified, so test for it separately.
  const zero = x.isNaN().or(exponent.ult(1023)).or(exponent.uge(1107));
  const low = magnitude.extract(31, 0) as BitVec<32>;
  const result = ctx.If(zero, pattern(ctx, 0), ctx.If(x.isNegative(), low.neg(), low)) as BitVec<32>;
  sources.set(ctx, (sources.get(ctx) ?? new Map()).set(result.id(), { result, x }));
  return result;
}

/** The low 32 bits of a value that is a whole number of at most `size` in magnitude if the `tests` hold. */
export interface WordParts {
  bits: BitVec<32>;
  size: number;
  tests: Bool[];
}

/** Terms that an attempt which can only prove a goal replaces by unknown ones. */
type Relaxed = [Z3Expr, Z3Expr][];
const freed = (bits: BitVec<32>): [Z3Expr, Z3Expr] => [bits, bits.ctx.BitVec.const('#bits' + bits.id(), 32)];

function wordParts(x: FloatTerm, relaxed: Relaxed | undefined): WordParts | undefined {
  if (x.word) return x.word();
  const { ctx } = x.z;
  if (x.integer) {
    const bits = toWord(x.integer);
    if (x.integer.word?.as) {
      // A mask that is not negative is the largest value that it gives.
      const args = ctx.isApp(bits) && bits.decl().kind() === Op.Z3_OP_BAND ? bits.children() : [];
      const masks = args.flatMap((arg) => (ctx.isBitVecVal(arg) ? [Number(arg.value())] : []));
      return { bits, size: Math.min(2 ** 32, ...masks.filter((mask) => mask < 2 ** 31)), tests: [] };
    }
    const { z } = x.integer;
    return { bits, size: 2 ** 51, tests: [z.ge(-(2 ** 51)).and(z.le(2 ** 51))] };
  }
  const literal = constant(x.z);
  if (literal !== undefined) {
    if (!Number.isSafeInteger(literal)) return;
    return { bits: pattern(ctx, literal), size: Math.abs(literal), tests: [] };
  }
  if (!ctx.isConst(x.z)) return;
  // The same tests as in `equalsSource`, so the solver need not read the bits.
  const [int32, uint32] = [ranges.int32, ranges.uint32].map(([min, max]) => x.z.ge(min).and(x.z.le(max)));
  const bits = truncate(x.z);
  relaxed?.push(freed(bits));
  return {
    bits,
    size: 2 ** 32,
    tests: [classify('isInteger', floating(x.z)).and(int32!.or(uint32!))],
  };
}

/**
 * The low 32 bits of the float64 `z`, a sum, a difference or a product with the result of a 32-bit operator. The exact
 * result of whole numbers is a float64 while it is below 2^53, so its low bits come from those of the operands.
 */
export function arithmeticWord(op: string, a: FloatTerm, b: FloatTerm, z: FP, relaxed?: Relaxed): FloatTerm['word'] {
  if (op !== '+' && op !== '-' && op !== '*') return;
  if (![a, b].some((x) => x.word ?? x.integer?.word?.native)) return;
  let made: { parts: WordParts | undefined } | undefined;
  const make = (): WordParts | undefined => {
    const [x, y] = [wordParts(a, relaxed), wordParts(b, relaxed)];
    if (!x || !y) return;
    const size = op === '*' ? x.size * y.size : x.size + y.size;
    if (size >= 2 ** 53) return;
    const { ctx } = z;
    const tests = [...x.tests, ...y.tests];
    const exact = op === '*' ? x.bits.mul(y.bits) : op === '+' ? x.bits.add(y.bits) : x.bits.sub(y.bits);
    const rounded = tests.length ? truncate(z) : exact;
    const bits = tests.length ? (ctx.If(ctx.And(...tests), exact, rounded) as BitVec<32>) : exact;
    if (tests.length) relaxed?.push(freed(rounded));
    sources.set(ctx, (sources.get(ctx) ?? new Map()).set(bits.id(), { result: bits, x: z }));
    return { bits, size, tests };
  };
  return () => (made ??= { parts: make() }).parts;
}

const ranges = { int32: [-(2 ** 31), 2 ** 31 - 1], uint32: [0, 2 ** 32 - 1] } as const;

/**
 * Compare `x | 0` or `x >>> 0` with the same x. They are equal if x is an integer in the range, which is
 * far easier to solve than a conversion there and back.
 */
export function equalsSource(op: string, a: FloatTerm, b: FloatTerm): Bool | undefined {
  if (op !== '===' && op !== '!==' && op !== 'is') return;
  const [result, x] = a.integer ? [a, b] : [b, a];
  const made = result.integer?.word;
  if (!made?.native || !made.as || x.integer) return;
  const bits = made.bits();
  const source = sources.get(x.z.ctx)?.get(bits.id());
  if (!source?.result.eqIdentity(bits) || !source.x.eqIdentity(x.z)) return;
  const [min, max] = made.as === 'int32' ? [-(2 ** 31), 2 ** 31 - 1] : [0, 2 ** 32 - 1];
  // A rounded sum of integers is whole, and compares with a safe integer as the exact sum does.
  const equal = x.sum
    ? x.sum.z.ge(min).and(x.sum.z.le(max))
    : classify('isInteger', floating(x.z)).and(x.z.ge(min)).and(x.z.le(max));
  // The result is never -0.
  if (op === 'is') return equal.and(x.z.isZero().and(x.z.isNegative()).not());
  return op === '===' ? equal : equal.not();
}

/** The word of `test ? a : b`. */
export function selectWord(test: Bool, a: IntegerTerm, b: IntegerTerm): Word | undefined {
  if (!a.word && !b.word) return;
  const { ctx } = test;
  const as = a.word?.as ?? b.word?.as;
  const fits = ({ word: known, z }: IntegerTerm) => {
    if (known || !ctx.isIntVal(z)) return known?.as === as;
    return as === 'int32' ? z.value() === BigInt.asIntN(32, z.value()) : z.value() === BigInt.asUintN(32, z.value());
  };
  const joined = word(() => ctx.If(test, toWord(a), toWord(b)) as BitVec<32>, fits(a) && fits(b) ? as : undefined);
  const native = !!joined.as && !a.negativeZero && !b.negativeZero && !!(a.word?.native || b.word?.native);
  return { ...joined, native };
}

const conversions = new WeakMap<Context, Record<'int32' | 'uint32', Bool>>();
/** The binary64 value of a word, which is exact. */
export function toFloat({ bits, as }: Word): FP | undefined {
  if (!as) return;
  const z = bits();
  const { ctx } = z;
  let templates = conversions.get(ctx);
  if (!templates) {
    // The JS binding has no constructor for these conversions.
    const parse = (op: string) =>
      ctx.ast_from_string(
        `(declare-const value (_ BitVec 32))(assert (= ((_ ${op} 11 53) RNE value) (_ +zero 11 53)))`,
      ) as Bool;
    templates = { int32: parse('to_fp'), uint32: parse('to_fp_unsigned') };
    conversions.set(ctx, templates);
  }
  return ctx.substitute(templates[as].arg(0), [ctx.BitVec.const('value', 32), z]) as FP;
}

/** `~`, where `~~x` keeps the bits of x. */
export function complement(a: BitVec<32>): IntegerTerm {
  const twice = a.ctx.isApp(a) && a.decl().kind() === Op.Z3_OP_BNOT;
  return fromBits(twice ? (a.arg(0) as BitVec<32>) : a.not(), 'int32');
}

/** The value of a 32-bit operator on two words. */
export function operate(op: string, a: BitVec<32>, b: BitVec<32>): IntegerTerm | undefined {
  // `x | 0` and `x >>> 0` keep the bits of x.
  if (op !== '&' && b.ctx.isBitVecVal(b) && b.value() === 0n) return fromBits(a, op === '>>>' ? 'uint32' : 'int32');
  switch (op) {
    case '&':
      return fromBits(a.and(b), 'int32');
    case '|':
      return fromBits(a.or(b), 'int32');
    case '^':
      return fromBits(a.xor(b), 'int32');
  }
  // JavaScript uses the low five bits of a count.
  const count = b.and(31);
  switch (op) {
    case '<<':
      return fromBits(a.shl(count), 'int32');
    case '>>':
      return fromBits(a.shr(count), 'int32');
    case '>>>':
      return fromBits(a.lshr(count), 'uint32');
  }
}

/** Compare two integers by their bits if one of them is a word. */
export function compareWords(op: string, a: IntegerTerm, b: IntegerTerm, prefer: boolean): Bool | undefined {
  const { ctx } = a.z;
  const exact = (x: IntegerTerm) => x.word?.as;
  const literal = (x: IntegerTerm) => ctx.isIntVal(x.z);
  if (!a.word?.native && !b.word?.native && !(prefer && (exact(a) || literal(a)) && (exact(b) || literal(b)))) return;
  if (!exact(a) && !exact(b)) return;
  // Compare a joined word directly to an arithmetic expression. The
  // proof attempt can then replace the word by its sum of fields.
  if (
    (a.word?.zeros !== undefined && !exact(b) && !literal(b)) ||
    (b.word?.zeros !== undefined && !exact(a) && !literal(a))
  )
    return;
  // A word equals an arbitrary integer exactly when the integer fits the
  // interpretation of the word and their low bits agree. Keeping these
  // tests separate lets Z3 solve mask identities without a signed extension.
  if ((op === '===' || op === '!==') && !exact(a) !== !exact(b)) {
    const [known, other] = exact(a) ? [a, b] : [b, a];
    if (!literal(other)) {
      const lower = exact(known) === 'int32' ? -(2 ** 31) : 0;
      const equal = other.z
        .ge(lower)
        .and(other.z.lt(lower + 2 ** 32))
        .and(toWord(known).eq(toWord(other)));
      return op === '===' ? equal : equal.not();
    }
  }
  // 34 bits hold every int32, every uint32 and one value beyond each end.
  const wide = (x: IntegerTerm): BitVec => {
    if (exact(x)) return exact(x) === 'int32' ? toWord(x).signExt(2) : toWord(x).zeroExt(2);
    // Any other integer outside those ranges compares like the nearest value beyond them.
    const [min, max] = [-(2 ** 32), 2 ** 32];
    const value = (n: number) => ctx.BitVec.val(BigInt.asUintN(34, BigInt(n)), 34);
    if (ctx.isIntVal(x.z)) {
      const n = Number(x.z.value());
      return value(Math.max(min, Math.min(max, n)));
    }
    const low = toWord(x);
    const inside = ctx.If(x.z.lt(0), ctx.Concat(ctx.BitVec.val(3, 2), low), ctx.Concat(ctx.BitVec.val(0, 2), low));
    return ctx.If(x.z.lt(min), value(min), ctx.If(x.z.ge(max), value(max), inside)) as BitVec;
  };
  const alike = exact(a) === 'int32' && exact(b) === 'int32';
  const [x, y] = alike ? [toWord(a), toWord(b)] : [wide(a), wide(b)];
  switch (op) {
    case '===':
      return x.eq(y);
    case '!==':
      return x.neq(y);
    case '<':
      return x.slt(y);
    case '<=':
      return x.sle(y);
    case '>':
      return x.sgt(y);
    case '>=':
      return x.sge(y);
  }
}

/** Decrementing a positive uint32 is exact, so the same subtraction relates the two words. */
export function consecutiveWords(x: FP, y: FP, a: BitVec<32>, b: BitVec<32>, relaxed: Relaxed): Bool[] {
  const { ctx } = x;
  if (
    !ctx.isConst(x) ||
    !ctx.isApp(y) ||
    y.decl().kind() !== Op.Z3_OP_FPA_SUB ||
    !x.eqIdentity(y.arg(1)) ||
    constant(y.arg(2) as FP) !== 1
  )
    return [];
  relaxed.push(freed(a), freed(b));
  const whole = classify('isInteger', floating(x))
    .and(x.ge(0))
    .and(x.le(2 ** 32 - 1));
  return [whole.implies(b.eq(a.sub(1)).and(x.gt(1).eq(a.ugt(1))))];
}
