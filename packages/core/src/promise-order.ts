import { nextState, validSeed } from './verified-sampling.js';

/**
 * A trusted async property. Register all tasks synchronously with distinct labels,
 * then await the returned wrappers. Each call must create fresh state.
 */
export type PromiseProperty = (schedule: <T>(label: string, source: Promise<T>) => Promise<T>) => Promise<boolean>;

/** A bounded runtime observation. A passing search covers only the orders it tried. */
export interface PromiseObservation {
  /** Only a false return from the property counts as a failure. */
  status: 'passed' | 'failed' | 'timeout';
  /** Labels in delivery order on the last attempt. A timeout can leave a partial trace. */
  trace: string[];
  /** Number of attempts including the last. */
  runs: number;
}

/** Limits shared by schedule search and replay. */
export interface PromiseLimits {
  /** Maximum tasks registered in one attempt. Defaults to 32. */
  maxTasks?: number;
  /** Time in milliseconds for the whole operation. Defaults to 5000. */
  timeout?: number;
}

/** Search limits and the seed for permutations after the first two orders. */
export interface PromiseSearchOptions extends PromiseLimits {
  /** Unsigned 32-bit seed. Defaults to 114. */
  seed?: number;
  /** Number of attempts, including registration order and reverse order. Defaults to 100. */
  numRuns?: number;
}

async function run(
  property: PromiseProperty,
  { maxTasks = 32, timeout = 5000, seed = 114, numRuns = 100 }: PromiseSearchOptions,
  replay?: readonly string[],
): Promise<PromiseObservation> {
  if (!validSeed(seed)) throw new RangeError('Expected a uint32 seed');
  for (const value of [maxTasks, timeout, numRuns]) {
    if (!Number.isInteger(value) || value < 1 || value > 2147483647)
      throw new RangeError('Expected positive integers up to 2147483647 for promise limits');
  }
  let state = seed;
  let attempts = 0;
  let trace: string[] = [];
  let stopped = false;
  const end = performance.now() + timeout;
  const observation = (status: PromiseObservation['status']): PromiseObservation => ({ status, trace, runs: attempts });
  function order(labels: string[]) {
    if (replay) {
      const names = new Set(replay);
      if (replay.length !== labels.length || names.size !== labels.length || labels.some((label) => !names.has(label)))
        throw new RangeError('Expected a permutation of the scheduled labels');
      return replay;
    }
    if (attempts === 1) return labels;
    if (attempts === 2) return labels.toReversed();
    for (let i = labels.length - 1; i > 0; i--) {
      state = nextState(state);
      const j = Math.floor((state / 2 ** 32) * (i + 1));
      [labels[i], labels[j]] = [labels[j], labels[i]];
    }
    return labels;
  }
  async function search() {
    while (attempts < numRuns) {
      attempts++;
      trace = [];
      const tasks = new Map<string, Promise<() => void>>();
      let registering = true;
      const outcome = property(<T>(label: string, source: Promise<T>) => {
        if (!registering) throw new Error('Schedule tasks before the first await');
        if (typeof label !== 'string' || !label || tasks.has(label))
          throw new Error('Expected distinct nonempty task labels');
        if (tasks.size >= maxTasks) throw new RangeError('Promise task limit exceeded');
        // Observe rejections immediately, even when this task is delivered last.
        return new Promise<T>((resolve, reject) => {
          tasks.set(
            label,
            source.then(
              (value) => () => resolve(value),
              (error) => () => reject(error),
            ),
          );
        });
      });
      registering = false;
      async function deliver() {
        for (const label of order([...tasks.keys()])) {
          const release = await tasks.get(label)!;
          if (stopped || performance.now() >= end) return;
          trace.push(label);
          release();
        }
      }
      const [holds] = await Promise.all([outcome, deliver()]);
      if (stopped || performance.now() >= end) return observation('timeout');
      if (typeof holds !== 'boolean') throw new TypeError('Expected a boolean property result');
      if (!holds) return observation('failed');
      if (replay || tasks.size < 2 || (tasks.size === 2 && attempts >= 2)) break;
    }
    return observation('passed');
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<PromiseObservation>((resolve) => {
    timer = setTimeout(() => resolve(observation('timeout')), timeout);
  });
  try {
    return await Promise.race([search(), expired]);
  } finally {
    stopped = true;
    clearTimeout(timer);
  }
}

/**
 * Try registration order, reverse order and seeded permutations of one batch.
 * Exceptions propagate. The timeout cannot preempt synchronous code or cancel
 * external work. Use only trusted, cooperative callbacks.
 */
export function findPromiseCounterexample(
  property: PromiseProperty,
  options: PromiseSearchOptions = {},
): Promise<PromiseObservation> {
  return run(property, options);
}

/** Deliver a trusted property's tasks once, in the recorded order of their labels. */
export function replayPromises(
  property: PromiseProperty,
  trace: readonly string[],
  limits: PromiseLimits = {},
): Promise<PromiseObservation> {
  return run(property, limits, [...trace]);
}
