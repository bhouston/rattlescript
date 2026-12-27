import type { Arith, Bool, Context, Expr as Z3Expr, FP, Model } from 'z3-solver';
import * as fp from './float64.js';
import { mirrored } from './linear-invariants.js';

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
      limit?.tests.push([test, fp.classify('isFinite', x).and(limit.fraction.not())]);
    });
  }

  /** The floor of a value that is not a constant, as an integer. */
  private limit(x: FP): LoopLimit | undefined {
    if (fp.constant(x) !== undefined) return;
    const known = this.limits.get(x.id());
    if (known) return known;
    const { Int, Bool } = this.ctx;
    const [floor, fraction, nan] = [
      Int.const('#floor' + x.id()),
      Bool.const('#fraction' + x.id()),
      Bool.const('#nan' + x.id()),
    ];
    // From 2^53, every value is whole and compares with each safe integer as 2^53 does.
    const range = floor.ge(-(2n ** 53n)).and(floor.le(2n ** 53n));
    let facts = range.and(fraction.implies(floor.ge(-(2n ** 52n)).and(floor.lt(2n ** 52n))));
    // Only for an input is its own test of NaN cheap.
    const input = this.ctx.isConst(x);
    if (input) facts = facts.and(nan.eq(x.isNaN()));
    const limit: LoopLimit = { x, floor, fraction, nan, facts, tests: input ? [] : [[x.isNaN(), nan]], near: [] };
    this.limits.set(x.id(), limit);
    const from = this.sources.get(x.id());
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
      const whole = value !== undefined && Math.min(Math.max(Math.floor(value), -(2 ** 53)), 2 ** 53);
      const fixed = Number.isNaN(whole)
        ? undefined
        : whole !== false
          ? { floor: ctx.Int.val(BigInt(whole)), fraction: ctx.Bool.val(Number.isFinite(value) && value! % 1 !== 0) }
          : arg.integer && { floor: arg.integer.z, fraction: ctx.Bool.val(false) };
      const own = fixed ? undefined : this.limit(arg.z);
      if (own) {
        own.near.push(limit);
        limit.near.push(own);
      }
      return { value, floor: (fixed ?? own)?.floor, fraction: (fixed ?? own)?.fraction };
    });
    const [x, y] = operands;
    if (!x?.floor || !x.fraction) return [];
    const up = ctx.If(x.fraction, x.floor.add(1), x.floor);
    const whole = fraction.not();
    switch (op) {
      case 'min':
      case 'max': {
        const same = operands.map((a) =>
          a.floor ? floor.eq(a.floor).and(fraction.eq(a.fraction!)) : ctx.Bool.val(true),
        );
        const order = operands.flatMap((a) => (a.floor ? [op === 'min' ? floor.le(a.floor) : floor.ge(a.floor)] : []));
        return [...order, ctx.Or(...same)];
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
        const low = x.floor.add(op === '+' ? y!.value! : -y!.value!);
        const small = [x.floor, low].flatMap((z) => [z.gt(-(2n ** 53n)), z.lt(2n ** 53n)]);
        const exact = x.fraction.or(floor.eq(low).and(whole));
        return [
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
    if (!limit) return;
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

/** Values for the limits of the loops like those in a model, with their exact floors. */
export async function valuesOf(limits: Limit[], inputs: FP[], model: Model, large?: FP) {
  const { ctx } = limits[0]!.x;
  const float = (value: number) => ctx.Float.val(value, ctx.Float.sort64());
  const chosen: [Z3Expr, Z3Expr][] = [];
  const known = limits.filter(({ x }) => ctx.isConst(x) && !(large && inputs.some((z) => z.eqIdentity(x))));
  // A value with the same floor compares like the limit of the model.
  for (const { x, floor, fraction, nan: unordered } of known) {
    const nan = ctx.isTrue(model.eval(unordered, true));
    const half = ctx.isTrue(model.eval(fraction, true)) ? 0.5 : 0;
    chosen.push([x, float(nan ? NaN : Number(String(model.eval(floor, true))) + half)]);
  }
  for (const x of inputs)
    if (!known.some((limit) => limit.x.eqIdentity(x)))
      chosen.push([x, !large ? model.eval(x, true) : float(x.eqIdentity(large) ? Infinity : 1)]);
  const floors: [Z3Expr, Z3Expr][] = [];
  for (const { x, floor, fraction, nan } of limits) {
    const value = fp.constant((await ctx.simplify(ctx.substitute(x, ...chosen))) as FP);
    if (value === undefined) continue;
    const whole = Math.min(Math.max(Math.floor(value), -(2 ** 53)), 2 ** 53);
    if (!Number.isNaN(whole)) floors.push([floor, ctx.Int.val(BigInt(whole))]);
    floors.push([nan, ctx.Bool.val(Number.isNaN(value))]);
    floors.push([fraction, ctx.Bool.val(!Number.isInteger(value) && Number.isFinite(value))]);
  }
  return [...chosen, ...floors];
}
