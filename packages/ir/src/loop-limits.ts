import type { Arith, Bool, Context, Expr as Z3Expr, FP, Model } from 'z3-solver';
import * as fp from './float64.js';

/**
 * A float64 that a loop compares with an integer. The solver is slow to turn an integer into a float64, and `floor` and
 * `fraction` give each of these tests in integers. The floor stops at 2^53 and -2^53.
 */
export interface Limit {
  x: FP;
  floor: Arith;
  /** Whether the value is above its floor. */
  fraction: Bool;
  nan: Bool;
  /** Whether nothing is known of how the value is calculated. */
  input: boolean;
  /** The integers that the value is calculated from. */
  integers: Arith[];
  facts: Bool;
  tests: Test[];
}

/**
 * The integer form of a test. It replaces each copy of the test, also one on a path from before the code that gave the
 * form. So both must be equal in every model where `decided` is true, and not only on the paths where the code checked
 * something. Elsewhere the form says nothing.
 */
interface Test {
  test: Bool;
  form: Bool;
  decided: Bool;
  /** The other limit in the form. */
  other?: Limit;
}

/** `near` has the values that this one is calculated from, and those that are calculated from it. */
type LoopLimit = Limit & { loop?: boolean; near: LoopLimit[] };

/** The operation that a value comes from. */
interface Source {
  z: FP;
  op: string;
  args: fp.FloatTerm[];
}

export const forms = (tests: Test[]) => tests.map(({ test, form }): [Bool, Bool] => [test, form]);

const exact = (ctx: Context, value: number) => ({
  floor: ctx.Int.val(BigInt(Number.isNaN(value) ? 0 : Math.min(Math.max(Math.floor(value), -(2 ** 53)), 2 ** 53))),
  fraction: ctx.Bool.val(Number.isFinite(value) && !Number.isInteger(value)),
  nan: ctx.Bool.val(Number.isNaN(value)),
});

/** Finds the float64 values that the tests of the loops in a function compare with an integer. */
export class LoopLimits {
  private readonly limits = new Map<number, LoopLimit>();
  /** What some values are calculated from. Each entry keeps its value, so that no other term gets its number. */
  private readonly sources = new Map<number, Source>();
  /**
   * What to do to find the limits, if a loop has one. This waits until all queries exist, because the order of the terms
   * changes how Z3 searches.
   */
  private readonly later: (() => void)[] = [];
  private looped = false;

  constructor(private readonly ctx: Context) {}

  /** Remember the source of `z`. A difference with a promoted integer can use floors even outside a loop. */
  from(op: string, z: FP, args: fp.FloatTerm[]) {
    this.sources.set(z.id(), { z, op, args });
    if (
      op === '-' &&
      args[0]?.integer &&
      args[1] &&
      !args[1].integer &&
      this.ctx.isConst(args[1].z) &&
      fp.constant(args[1].z) === undefined
    ) {
      this.looped = true;
      this.later.push(() => {
        this.floor(z).loop = true;
      });
      return true;
    }
    return false;
  }

  /** Remember that `test` compares two values. `loop` says that a loop does. */
  comparison(op: string, x: fp.FloatTerm, y: fp.FloatTerm, test: Bool, loop: boolean) {
    this.looped ||= loop;
    this.later.push(() => this.compare(op, x, y, test, loop));
  }

  /** Remember that `test` asks whether a float64 is an integer, or a safe one. */
  whole(method: 'isInteger' | 'isSafeInteger', x: FP, test: Bool) {
    this.later.push(() => {
      // What the code knows of the value can give a simpler test, which says something else in other models.
      if (!test.eqIdentity(fp.classify(method, fp.floating(x)))) return;
      const limit = this.limit(fp.floating(x));
      const { floor, fraction, nan } = limit;
      const safe = floor.gt(-(2n ** 53n)).and(floor.lt(2n ** 53n));
      const fits = method === 'isInteger' ? safe.or(fp.classify('isFinite', fp.floating(x))) : safe;
      this.replace(limit, test, this.ctx.And(nan.not(), fraction.not(), fits));
    });
  }

  private replace(limit: LoopLimit, test: Bool, form: Bool, decided = this.ctx.Bool.val(true), other?: Limit) {
    const free = this.ctx.Bool.const('#undecided' + test.id());
    limit.tests.push({
      test,
      form: this.ctx.isTrue(decided) ? form : this.ctx.If(decided, form, free),
      decided,
      other,
    });
  }

  /** The floor of a value, and what the integer says that it is made from. */
  private limit(term: fp.FloatTerm): LoopLimit {
    const limit = this.floor(term.z);
    const { z, integer } = term;
    if (!integer || fp.constant(z) !== undefined || limit.integers.some((n) => n.eqIdentity(integer.z))) return limit;
    // After `const i: int = x`, the integer of `i` is a part of `x`, and only the check of the conversion says that both
    // are equal. So this needs a value that is made from its integer. An integer that is not safe gives another value.
    if (!z.eqIdentity(fp.promote(integer.z, integer.negativeZero))) return limit;
    const { z: n, negativeZero } = integer;
    const safe = n.ge(Number.MIN_SAFE_INTEGER).and(n.le(Number.MAX_SAFE_INTEGER));
    const same = negativeZero ? safe.and(negativeZero.implies(n.eq(0))) : safe;
    limit.input = false;
    limit.integers.push(n);
    limit.facts = limit.facts.and(same.implies(limit.floor.eq(n).and(limit.fraction.not()).and(limit.nan.not())));
    return limit;
  }

  /** The floor of a value, as an integer. */
  private floor(x: FP): LoopLimit {
    const known = this.limits.get(x.id());
    if (known) return known;
    const { Int, Bool } = this.ctx;
    const value = fp.constant(x);
    if (value !== undefined) {
      const values = { ...exact(this.ctx, value), input: false, integers: [] };
      const limit: LoopLimit = { x, ...values, facts: Bool.val(true), tests: [], near: [] };
      this.limits.set(x.id(), limit);
      return limit;
    }
    const [floor, fraction, nan] = [
      Int.const('#floor' + x.id()),
      Bool.const('#fraction' + x.id()),
      Bool.const('#nan' + x.id()),
    ];
    // From 2^53, every value is whole and compares with each safe integer as 2^53 does.
    const range = floor.ge(-(2n ** 53n)).and(floor.le(2n ** 53n));
    let facts = range.and(fraction.implies(floor.ge(-(2n ** 52n)).and(floor.lt(2n ** 52n))));
    // Only for a constant is its own test of NaN cheap.
    const cheap = this.ctx.isConst(x);
    if (cheap) facts = facts.and(nan.eq(x.isNaN()));
    const from = this.sources.get(x.id());
    const limit: LoopLimit = { x, floor, fraction, nan, input: !from, integers: [], facts, tests: [], near: [] };
    this.limits.set(x.id(), limit);
    if (!cheap) this.replace(limit, x.isNaN(), nan);
    const related = from && this.related(limit, from);
    // Each of these operations gives NaN exactly for an operand that is NaN.
    if (related)
      limit.facts = this.ctx.And(
        facts,
        nan.eq(this.ctx.Or(...limit.near.map((n) => n.nan))),
        nan.or(this.ctx.And(...related)),
      );
    return limit;
  }

  /** What the operands of a calculated value say about its floor, unless it is NaN. */
  private related(limit: LoopLimit, { op, args }: Source): Bool[] | undefined {
    const { ctx } = this;
    const { floor, fraction } = limit;
    const operands = args.map((arg) => {
      const value = fp.constant(arg.z);
      const own = this.limit(arg);
      // A constant connects nothing.
      if (value === undefined) own.near.push(limit);
      limit.near.push(own);
      return { value, floor: own.floor, fraction: own.fraction, nan: own.nan };
    });
    const [x, y] = operands;
    if (!x) return;
    const up = ctx.If(x.fraction, x.floor.add(1), x.floor);
    const whole = fraction.not();
    switch (op) {
      case 'min':
      case 'max': {
        const same = operands.map((a) => floor.eq(a.floor).and(fraction.eq(a.fraction)));
        const ordered = operands.map((a) => {
          const [low, high] = op === 'min' ? [limit, a] : [a, limit];
          return low.floor.lt(high.floor).or(low.floor.eq(high.floor).and(high.fraction.or(low.fraction.not())));
        });
        return [...ordered, ctx.Or(...same)];
      }
      case 'floor':
        return [whole, floor.eq(x.floor)];
      case 'ceil':
        return [whole, floor.eq(up)];
      case 'trunc':
        return [whole, floor.eq(ctx.If(x.floor.lt(0), up, x.floor))];
      case 'abs':
        return [fraction.eq(x.fraction), floor.eq(ctx.If(x.floor.lt(0), up.neg(), x.floor))];
      case 'round':
        return [whole, floor.ge(x.floor), floor.le(up)];
      case '+':
      case '-': {
        if (y && y.value === undefined) {
          // A sum or difference of safe integers stays whole. Up to the cutoffs it is exact,
          // and any larger result rounds to the cutoff or beyond.
          const fits = (z: Arith) => z.ge(Number.MIN_SAFE_INTEGER).and(z.le(Number.MAX_SAFE_INTEGER));
          const exact = ctx.And(
            x.nan.not(),
            y.nan.not(),
            x.fraction.not(),
            y.fraction.not(),
            fits(x.floor),
            fits(y.floor),
          );
          const n = op === '+' ? x.floor.add(y.floor) : x.floor.sub(y.floor);
          const top = ctx.Int.val(2n ** 53n);
          const cut = ctx.If(n.gt(top), top, ctx.If(n.lt(top.neg()), top.neg(), n));
          limit.facts = limit.facts.and(exact.implies(ctx.And(limit.nan.not(), whole, floor.eq(cut))));
          return;
        }
        if (!Number.isSafeInteger(y?.value)) return;
        // The value is between two integers, and rounding keeps the order of the sums. From 2^53, all of them are whole.
        const low = x.floor.add(op === '+' ? y!.value! : -y!.value!);
        const [least, most] = [-(2n ** 53n), 2n ** 53n];
        return [
          x.floor.eq(least).or(floor.ge(low)).or(floor.eq(most)),
          x.floor
            .eq(most)
            .or(floor.le(ctx.If(x.fraction, low.add(1), low)))
            .or(floor.eq(least)),
          whole.or(x.fraction.and(floor.eq(low))),
        ];
      }
      case '*':
      case '/': {
        const by = y?.value;
        if (by === undefined || !(op === '*' ? by > 0 && by <= 1 : by >= 1 && by < Infinity)) return;
        // The result is between 0 and the operand.
        const positive = floor.ge(0).and(floor.le(x.floor));
        return [ctx.If(x.floor.ge(0), positive, floor.ge(x.floor).and(floor.le(0)))];
      }
      default:
        return;
    }
  }

  /** Keep how two values compare, by their floors. */
  private compare(op: string, x: fp.FloatTerm, y: fp.FloatTerm, test: Bool, loop: boolean) {
    const [a, b] = [this.limit(x), this.limit(y)];
    const same = a.floor.eq(b.floor);
    // A value equals itself, unless it is NaN.
    const equal = this.ctx.Or(this.ctx.Bool.val(a === b), this.ctx.And(same, a.fraction.not(), b.fraction.not()));
    const less = (p: Limit, q: Limit) => p.floor.lt(q.floor).or(same.and(p.fraction.not()).and(q.fraction));
    const holds = {
      '<': less(a, b),
      '<=': less(a, b).or(equal),
      '>': less(b, a),
      '>=': less(b, a).or(equal),
      '===': equal,
      '!==': equal,
    }[op];
    if (!holds) return;
    // The floors do not order two fractions between the same integers, or two values from 2^53.
    const small = a.floor.gt(-(2n ** 53n)).and(a.floor.lt(2n ** 53n));
    const decided = this.ctx.Or(
      this.ctx.Bool.val(a === b),
      same.not(),
      small.and(a.fraction.and(b.fraction).not()),
      a.nan,
      b.nan,
    );
    const ordered = this.ctx.And(a.nan.not(), b.nan.not(), holds);
    // The test belongs to the value that is not made from an integer. One that is connects no others.
    const made = (limit: LoopLimit) => limit.integers.length > 0 || fp.constant(limit.x) !== undefined;
    const [own, other] = made(a) ? [b, a] : [a, b];
    if (loop) own.loop = true;
    own.near.push(other);
    if (!made(other)) other.near.push(own);
    this.replace(own, test, op === '!==' ? ordered.not() : ordered, decided, other);
  }

  /** The limits of the loops, and the values that one of them is calculated from or that are calculated from it. */
  used(): Limit[] {
    if (!this.looped) return [];
    for (const step of this.later) step();
    const used = new Set([...this.limits.values()].filter(({ loop }) => loop));
    // A Set also visits what this adds.
    for (const { near } of used) near.forEach((limit) => used.add(limit));
    return [...used];
  }
}

/**
 * Values for the limits of the loops like those in a model, with their exact floors. `tests` has the integer form of each
 * test that these values decide.
 */
export async function valuesOf(limits: Limit[], numbers: FP[], model: Model, large?: FP) {
  const { ctx } = limits[0]!.x;
  const float = (value: number) => ctx.Float.val(value, ctx.Float.sort64());
  const chosen: [Z3Expr, Z3Expr][] = [];
  const inputs = limits.filter(({ x, input }) => input && !(large && numbers.some((z) => z.eqIdentity(x))));
  // A value with the same floor compares like the limit of the model.
  for (const { x, floor, fraction, nan: unordered } of inputs) {
    const nan = ctx.isTrue(model.eval(unordered, true));
    const half = ctx.isTrue(model.eval(fraction, true)) ? 0.5 : 0;
    const whole = model.eval(floor, true);
    chosen.push([x, float(nan || !ctx.isIntVal(whole) ? NaN : Number(whole.value()) + half)]);
  }
  for (const z of limits.flatMap(({ integers }) => integers)) chosen.push([z, model.eval(z, true)]);
  for (const x of numbers)
    if (!inputs.some((limit) => limit.x.eqIdentity(x)))
      chosen.push([x, !large ? model.eval(x, true) : float(x.eqIdentity(large) ? Infinity : 1)]);
  const floors: [Z3Expr, Z3Expr][] = [];
  const known = new Set<Limit>();
  for (const limit of limits) {
    const { x, floor, fraction, nan } = limit;
    const value = fp.constant((await ctx.simplify(ctx.substitute(x, ...chosen))) as FP);
    if (value === undefined) continue;
    const real = exact(ctx, value);
    floors.push([floor, real.floor], [fraction, real.fraction], [nan, real.nan]);
    known.add(limit);
  }
  const values = [...chosen, ...floors];
  const tests: Test[] = [];
  for (const test of [...known].flatMap((limit) => limit.tests))
    if (!test.other || known.has(test.other))
      if (ctx.isTrue(await ctx.simplify(ctx.substitute(test.decided, ...values)))) tests.push(test);
  return { chosen: values, tests };
}
