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
  tests: [Bool, Bool][];
}

/** `near` has the values that this one is calculated from, and those that are calculated from it. */
type LoopLimit = Limit & { loop?: boolean; near: LoopLimit[] };

/** The operation that a value comes from. */
interface Source {
  z: FP;
  op: string;
  args: fp.FloatTerm[];
}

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

  /** Remember that an operation or a function of Math gives `z`. */
  from(op: string, z: FP, args: fp.FloatTerm[]) {
    this.sources.set(z.id(), { z, op, args });
  }

  /** Remember that `test` compares a safe integer with a float64. `loop` says that a loop does. */
  comparison(op: string, n: Arith, x: FP, test: Bool, loop: boolean) {
    this.looped ||= loop;
    this.later.push(() => this.compare(op, n, x, test, loop));
  }

  /** Remember that `test` asks whether a float64 is an integer. */
  whole(x: fp.FloatTerm, test: Bool) {
    this.later.push(() => {
      const limit = this.limit(x.z);
      const { floor, fraction, nan } = limit;
      const finite = floor
        .gt(-(2n ** 53n))
        .and(floor.lt(2n ** 53n))
        .or(fp.classify('isFinite', x));
      limit.tests.push([test, this.ctx.And(nan.not(), fraction.not(), finite)]);
    });
  }

  /** The floor of a value, as an integer. */
  private limit(x: FP): LoopLimit {
    const known = this.limits.get(x.id());
    if (known) return known;
    const { Int, Bool } = this.ctx;
    const value = fp.constant(x);
    if (value !== undefined) {
      const known = { ...exact(this.ctx, value), input: false, integers: [] };
      const limit: LoopLimit = { x, ...known, facts: Bool.val(true), tests: [], near: [] };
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
    const tests: Limit['tests'] = cheap ? [] : [[x.isNaN(), nan]];
    const limit: LoopLimit = { x, floor, fraction, nan, input: !from, integers: [], facts, tests, near: [] };
    this.limits.set(x.id(), limit);
    if (from)
      limit.facts = facts.and(
        nan.or(this.ctx.And(...this.related(limit, from), ...limit.near.map((n) => n.nan.not()))),
      );
    return limit;
  }

  /** What the operands of a calculated value say about its floor, unless it is NaN. */
  private related(limit: LoopLimit, { op, args }: Source): Bool[] {
    const { ctx } = this;
    const { floor, fraction } = limit;
    const operands = args.map((arg) => {
      const value = fp.constant(arg.z);
      if (value === undefined && arg.integer) {
        limit.integers.push(arg.integer.z);
        return { value, floor: arg.integer.z, fraction: ctx.Bool.val(false) };
      }
      const own = this.limit(arg.z);
      // A constant connects nothing.
      if (value === undefined) own.near.push(limit);
      limit.near.push(own);
      return { value, floor: own.floor, fraction: own.fraction };
    });
    const [x, y] = operands;
    if (!x) return [];
    const up = ctx.If(x.fraction, x.floor.add(1), x.floor);
    const whole = fraction.not();
    switch (op) {
      case 'min':
      case 'max': {
        const same = operands.map((a) => floor.eq(a.floor).and(fraction.eq(a.fraction)));
        return [...operands.map((a) => (op === 'min' ? floor.le(a.floor) : floor.ge(a.floor))), ctx.Or(...same)];
      }
      case 'floor':
        return [whole, floor.eq(x.floor)];
      case 'ceil':
        return [whole, floor.eq(up)];
      case 'trunc':
        return [whole, floor.eq(ctx.If(x.floor.lt(0), up, x.floor))];
      case 'round':
        return [whole, floor.ge(x.floor), floor.le(up)];
      case '+':
      case '-': {
        if (!Number.isSafeInteger(y?.value)) return [];
        // The sum of integers up to 2^53 is exact, and rounding keeps the order.
        const by = op === '+' ? y!.value! : -y!.value!;
        const low = x.floor.add(by);
        const small = [x.floor, low].flatMap((z) => [z.gt(-(2n ** 53n)), z.lt(2n ** 53n)]);
        const exact = x.fraction.or(floor.eq(low).and(whole));
        return [
          by < 0 ? floor.le(x.floor) : floor.ge(x.floor),
          ctx.And(...small).implies(
            floor
              .ge(low)
              .and(floor.le(low.add(1)))
              .and(exact),
          ),
        ];
      }
      case '*':
      case '/': {
        const by = y?.value;
        if (by === undefined || !(op === '*' ? by >= 0 && by <= 1 : by >= 1 && by < Infinity)) return [];
        // The result is between 0 and the operand.
        const positive = floor.ge(0).and(floor.le(x.floor));
        return [ctx.If(x.floor.ge(0), positive, floor.ge(x.floor).and(floor.le(0)))];
      }
      default:
        return [];
    }
  }

  /** Keep how a safe integer compares with a value that is not a constant, in integers. */
  private compare(op: string, n: Arith, x: FP, test: Bool, loop: boolean) {
    const limit = this.limit(x);
    if (loop) limit.loop = true;
    const { floor, fraction, nan } = limit;
    const below = n.lt(floor).or(n.eq(floor).and(fraction));
    const above = floor.lt(n);
    const equal = n.eq(floor).and(fraction.not());
    const holds = { '<': below, '<=': below.or(equal), '>': above, '>=': above.or(equal), '===': equal, '!==': equal }[
      op
    ];
    if (!holds) return;
    const ordered = nan.not().and(holds);
    limit.tests.push([test, op === '!==' ? ordered.not() : ordered]);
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
 * test of a limit that gets its value from them.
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
  const known: Limit['tests'] = [];
  for (const { x, floor, fraction, nan, tests } of limits) {
    const value = fp.constant((await ctx.simplify(ctx.substitute(x, ...chosen))) as FP);
    if (value === undefined) continue;
    const real = exact(ctx, value);
    floors.push([floor, real.floor], [fraction, real.fraction], [nan, real.nan]);
    known.push(...tests);
  }
  return { chosen: [...chosen, ...floors], tests: known };
}
