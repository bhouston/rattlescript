import { nextState, validSeed } from './verified-sampling.js';

export const sampleSeed = 114;

/** A comparison in a precondition between parameters, or of a parameter with a number. */
export interface Limit {
  left: string | number;
  op: string;
  right: string | number;
}

const comparisons = ['<', '<=', '>', '>=', '==='];
/** The limit that a comparison gives, if there is one. */
export const limitOf = (left?: string | number, op?: string, right?: string | number): Limit[] =>
  left !== undefined && op && right !== undefined && comparisons.includes(op) ? [{ left, op, right }] : [];

/** The next smaller binary64 value. */
function below(x: number): number {
  if (x === 0) return -Number.MIN_VALUE;
  if (!Number.isFinite(x)) return x === Infinity ? Number.MAX_VALUE : x;
  const view = new DataView(new ArrayBuffer(8));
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
  // Each limit as `low < high` or `low <= high`
  const orders = limits.flatMap(({ left, op, right }) => {
    const strict = op === '<' || op === '>';
    return [
      ...(op.startsWith('>') ? [] : [{ low: left, high: right, strict }]),
      ...(op.startsWith('<') ? [] : [{ low: right, high: left, strict }]),
    ];
  });
  type Range = [min: number, max: number];
  const tighten = (ranges: Map<string, Range>) => {
    const of = (x: string | number): Range =>
      typeof x === 'number' ? [x, x] : (ranges.get(x) ?? [-Infinity, Infinity]);
    // A chain such as `a <= b && b <= c` has one step for each name.
    for (let step = 0; step < names.length; step++)
      for (const { low, high, strict } of orders) {
        const [a, b] = [of(low), of(high)];
        a[1] = Math.min(a[1], strict ? below(b[1]) : b[1]);
        b[0] = Math.max(b[0], strict ? -below(-a[0]) : a[0]);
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
