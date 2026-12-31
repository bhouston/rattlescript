import { nextState, validSeed } from './verified-sampling.js';

export const sampleSeed = 114;

/** Arithmetic in a precondition guides generation only. Always recheck it on the finished row. */
export type Side = string | number | { op: string; a: Side; b?: Side };
export interface Limit {
  left: Side;
  op: string;
  right: Side;
}

export const combine = (op: string, a?: Side, b?: Side): Side | undefined =>
  a !== undefined && (op === 'abs' || (b !== undefined && ['+', '-', '*'].includes(op))) ? { op, a, b } : undefined;

const comparisons = ['<', '<=', '>', '>=', '==='];
export const limitOf = (left?: Side, op?: string, right?: Side): Limit[] =>
  left !== undefined && op && right !== undefined && comparisons.includes(op) ? [{ left, op, right }] : [];

// Turn a comparison into one upper bound per positive coefficient and one lower
// bound per negative coefficient. A sum uses the other terms' smallest values.
function bounds({ left, op, right }: Limit) {
  const terms = new Map<string, number>();
  let offset = 0;
  const add = (side: Side, scale: number): boolean => {
    if (typeof side === 'number') offset += scale * side;
    else if (typeof side === 'string') terms.set(side, (terms.get(side) ?? 0) + scale);
    else {
      const { op: operation, a, b } = side;
      if (b === undefined) return false;
      if (operation === '*')
        return typeof a === 'number' ? add(b, scale * a) : typeof b === 'number' && add(a, scale * b);
      return add(a, scale) && add(b, operation === '+' ? scale : -scale);
    }
    return true;
  };
  const strict = op === '<' || op === '>';
  const order = (low: Side, high: Side) => {
    terms.clear();
    offset = 0;
    if (!add(low, 1) || !add(high, -1) || !Number.isFinite(offset)) return [];
    const entries = [...terms].filter(([, c]) => c !== 0);
    if (entries.some(([, c]) => !Number.isFinite(c))) return [];
    const constant = -offset;
    return entries.map(([name, c]) => ({ name, c, constant, strict, others: entries.filter(([key]) => key !== name) }));
  };
  const upper = (low: Side, high: Side) =>
    typeof low === 'object' && low.op === 'abs'
      ? [...order(low.a, high), ...order({ op: '*', a: -1, b: low.a }, high)]
      : order(low, high);
  return [...(op.startsWith('>') ? [] : upper(left, right)), ...(op.startsWith('<') ? [] : upper(right, left))];
}

const view = new DataView(new ArrayBuffer(8));
/** The next smaller binary64 value. */
function below(x: number): number {
  if (x === 0) return -Number.MIN_VALUE;
  if (!Number.isFinite(x)) return x === Infinity ? Number.MAX_VALUE : x;
  view.setFloat64(0, x);
  view.setBigInt64(0, view.getBigInt64(0) + (x > 0 ? -1n : 1n));
  return view.getFloat64(0);
}

/**
 * Draws a row of numbers inside the limits, one for each name. In half of the rows, one number is at a limit and the
 * others are random. A row can still break a precondition that is not a limit.
 */
export function numbersWithin(
  names: string[],
  limits: Limit[],
  integers: ReadonlySet<string>,
  seed = sampleSeed,
): () => number[] {
  let state = seed;
  const word = () => (state = nextState(state));
  // All 53 bits, because sums and products of shorter fractions need no rounding
  const random = () => (word() * 2 ** 21 + (word() >>> 11)) / 2 ** 53;
  const orders = limits.flatMap(bounds);
  type Range = [min: number, max: number];
  const tighten = (ranges: Map<string, Range>) => {
    for (let step = 0; step < names.length; step++) {
      let changed = false;
      for (const { name, c, constant, strict, others } of orders) {
        const range = ranges.get(name);
        if (!range) continue;
        let value = constant;
        for (const [key, coefficient] of others) {
          const other = ranges.get(key);
          value -= other ? coefficient * other[coefficient > 0 ? 0 : 1] : -Infinity;
        }
        const edge = value / c;
        const bound = strict ? (c > 0 ? below(edge) : -below(-edge)) : edge;
        if (c > 0 && bound < range[1]) {
          range[1] = bound;
          changed = true;
        }
        if (c < 0 && bound > range[0]) {
          range[0] = bound;
          changed = true;
        }
      }
      if (!changed) break;
    }
  };
  let row = 0;
  return () => {
    const n = row++;
    const [chosen, side] = [(n >> 1) % names.length, Math.floor((n >> 1) / names.length) % 2];
    const ranges = new Map(
      names.map((name): [string, Range] => {
        const most = integers.has(name) ? Number.MAX_SAFE_INTEGER : Infinity;
        return [name, [-most, most]];
      }),
    );
    let earlier: number | undefined;
    return names.map((name, i) => {
      tighten(ranges);
      const range = ranges.get(name)!;
      const whole = integers.has(name);
      const [min, max] = whole ? [Math.ceil(range[0]), Math.floor(range[1])] : range;
      const draw = () => {
        const limit = side ? max : min;
        if (n % 2 && i === chosen && Number.isFinite(limit)) return limit;
        // Equal numbers are a case of their own.
        if (n % 16 === 0 && earlier !== undefined && min <= earlier && earlier <= max) return earlier;
        // Near the number in the range that is closest to zero, at any scale or over the whole range
        const near = Math.min(Math.max(min, 0), max);
        const all = Number.isFinite(max - min) ? max - min : 2 ** Math.floor(random() * 11);
        const size = random() < 0.5 ? all : 2 ** (Math.floor(random() * 2098) - 1074);
        const [from, to] = [Math.max(min, near - size), Math.min(max, near + size)];
        // `from + part * (to - from)` would hide rounding errors: with it, `a + (b - a)` is `b` again for a limit `a` of `b`.
        const part = random();
        const x = from * (1 - part) + to * part;
        return Math.min(Math.max(from, whole ? Math.round(x) : x), to);
      };
      const value = draw();
      earlier = value;
      ranges.set(name, [value, value]);
      return value;
    });
  };
}

/** Generate inputs for a trusted, synchronous property test. */
export interface GenerationOptions<T> {
  /** Unsigned 32-bit seed. Defaults to 114. */
  seed?: number;
  /** Maximum number of attempts, including rejected inputs. Defaults to 100. */
  numRuns?: number;
  /** Reject inputs outside the property's domain before testing them. */
  accepts?: (input: T) => boolean;
}

/**
 * Return the first generated input for which the property returns false, with
 * its seed and one-based attempt number. The generator draws integers from
 * inclusive bounds. Reuse the seed and the same generator to replay the run.
 *
 * This calls trusted callbacks in the current process. Exceptions propagate.
 * An undefined result means the sampled inputs exposed no failure.
 */
export function findCounterexample<T>(
  generate: (integer: (min: number, max: number) => number) => T,
  property: (input: T) => boolean,
  options: GenerationOptions<T> = {},
):
  | {
      /** The generated value that failed the property. */
      input: T;
      /** The initial random seed for replay. */
      seed: number;
      /** One-based attempt number, including rejected inputs. */
      trial: number;
    }
  | undefined {
  const { seed = sampleSeed, numRuns = 100, accepts } = options;
  if (!validSeed(seed)) throw new RangeError('Expected a uint32 seed');
  if (!Number.isSafeInteger(numRuns) || numRuns <= 0) throw new RangeError('Expected a positive integer attempt limit');
  let state = seed;
  const integer = (min: number, max: number) => {
    const width = max - min + 1;
    if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max) || width < 1 || width > 2 ** 32)
      throw new RangeError('Expected ordered safe integer bounds with at most 2^32 values');
    state = nextState(state);
    return min + Math.floor((state / 2 ** 32) * width);
  };
  for (let trial = 1; trial <= numRuns; trial++) {
    const input = generate(integer);
    if (accepts) {
      const allowed = accepts(input);
      if (typeof allowed !== 'boolean') throw new TypeError('Expected a synchronous boolean input filter');
      if (!allowed) continue;
    }
    const holds = property(input);
    if (typeof holds !== 'boolean') throw new TypeError('Expected a synchronous boolean property');
    if (!holds) return { input, seed, trial };
  }
}
