import type { Solver } from 'z3-solver';

// Z3 counts the steps it takes. The same run takes the same steps whatever the
// speed or load of the machine. Each function is checked in its own context, so
// other files do not matter either. But an edit to the function renumbers its
// terms and can change a count by some tens of percent, so leave at least that
// much headroom. The limits were calibrated for z3-solver 5.5.0 on
// the test suite, `pnpm check:core` and the Three.js study. The largest proofs
// take about 6 million steps, or 7.7 million in isolated mode. Much higher
// limits delay the retries, which often answer sooner. Recalibrate from
// `vsc check --trace-solver` when upgrading it.
export const resourceLimits = {
  /** The main query, unless Options.queryResourceLimit replaces it. */
  query: 8_000_000,
  /** The main query in isolated mode, where aliasing makes binary64 proofs longer. */
  isolated: 12_000_000,
  /** The first try of the main query. Most queries end here, and the others get easier forms before they go on. */
  quick: 30_000,
  /** One choice of simple values for the inputs of a query. */
  value: 20_000,
  /** All those choices for one query. */
  values: 100_000,
  /** A guess about an array that a loop fills. One that holds rarely takes more than some ten thousand steps. */
  filled: 1_000_000,
  /** The last retry without a float64 argument, and each one that sets a float64 aside. */
  fresh: 250_000,
  /** The last retry with a float64 argument, which can still prove the goal. */
  retry: 5_000_000,
  /** A retry that can only find a counterexample. */
  restricted: 1_000_000,
  /** The feasibility check at unit inputs. */
  sample: 1_000_000,
  /** The same for an impossible library contract or a function that always throws. The main query follows. */
  mistake: 250_000,
  /** One attempt to find a violation with easier numbers, after one was found. */
  simpler: 300_000,
  /** All those attempts for one failure. */
  simplest: 1_000_000,
  /** The whole check of a goal that treats every predicate as an independent Boolean, case splits included. */
  boolean: 100_000,
  /** The check that relies on unit bounds in place of rounded comparisons. */
  unit: 1_000_000,
  /** A rounded quotient can still require checking whether a truncated float is integral. */
  quotient: 3_000_000,
  /** The removal of one premise group from the recorded support. */
  premise: 500_000,
  /** All premise removals for one goal. */
  support: 2_000_000,
};

// Some steps, such as bit-blasting a square root, take long without being
// counted. This only stops a solver that hangs. It is processor time, so other
// programs change little about it. The largest proofs take about 17 seconds.
export const defaultTimeoutMs = 60_000;

/** Backstop for the whole search for easier numbers. It can change the values shown, never the verdict. */
export const simplerTimeoutMs = 2000;

let latest = defaultTimeoutMs;

/** Limit each later check of this solver. Z3 starts to count afresh for every check. {@link watch} limits the time. */
export function limitSolver(solver: Solver, resources: number, timeoutMs = defaultTimeoutMs) {
  latest = timeoutMs;
  solver.set('rlimit', resources);
}

// The checker waits while Z3 works, so all time of the process counts. A browser does not measure it.
const processorMs = () => {
  if (typeof process === 'undefined' || !process.cpuUsage) return performance.now();
  const { user, system } = process.cpuUsage();
  return (user + system) / 1000;
};

/**
 * Interrupt Z3 at the time limit. Some of its steps do not look at that, so stop its threads if they go on for half the
 * limit more, or if they do nothing at all. Call the result when Z3 is done.
 */
export function watch(interrupt: () => void, stop: () => void) {
  const limit = latest;
  const last = limit + Math.max(limit / 2, 5000);
  const from = processorMs();
  const start = performance.now();
  const timer = setInterval(
    () => {
      const used = processorMs() - from;
      if (used > last || performance.now() - start > Math.max(last, 10 * limit)) stop();
      else if (used > limit) interrupt();
    },
    Math.min(limit / 2, 1000),
  );
  return () => clearInterval(timer);
}

/** Steps taken so far in the solver's context, modulo 2 ** 32. */
export function resourceCount(solver: Solver): number {
  return solver.statistics().get('rlimit count');
}
