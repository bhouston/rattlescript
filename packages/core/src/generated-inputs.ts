import { nextState, validSeed } from './verified-sampling.js';

export const sampleSeed = 114;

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
