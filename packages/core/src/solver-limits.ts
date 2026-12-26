import type { Solver } from 'z3-solver';

// Z3 counts the steps it takes. The same run takes the same steps whatever the
// speed or load of the machine. Each function is checked in its own context, so
// other files do not matter either. But an edit to the function renumbers its
// terms and can change a count by some tens of percent, so leave at least that
// much headroom. The limits were calibrated for z3-solver 5.5.0 on
// the test suite, `pnpm check:core` and `pnpm check:three`. The largest proofs
// take about 6 million steps, or 7.7 million in isolated mode. Much higher
// limits delay the retries, which often answer sooner. Recalibrate from
// `rts check --trace-solver` when upgrading it.
export const resourceLimits = {
  /** The main query, unless Options.queryResourceLimit replaces it. */
  query: 8_000_000,
  /** The main query in isolated mode, where aliasing makes binary64 proofs longer. */
  isolated: 12_000_000,
  /** A guess about an array that a loop fills. One that holds rarely takes more than some ten thousand steps. */
  filled: 1_000_000,
  /** The last retry, which can still prove the goal. */
  retry: 5_000_000,
  /** A retry that can only find a counterexample. */
  restricted: 1_000_000,
  /** The feasibility check at unit inputs. */
  sample: 1_000_000,
  /** One attempt to find a violation with easier numbers, after one was found. */
  simpler: 300_000,
  /** All those attempts for one failure. */
  simplest: 1_000_000,
  /** The whole check of a goal that treats every predicate as an independent Boolean, case splits included. */
  boolean: 100_000,
  /** The check that relies on unit bounds in place of rounded comparisons. */
  unit: 1_000_000,
  /** The removal of one premise group from the recorded support. */
  premise: 500_000,
  /** All premise removals for one goal. */
  support: 2_000_000,
};

// Some steps, such as bit-blasting a square root, take long without being
// counted. This only stops a solver that hangs, and depends on the machine.
export const defaultTimeoutMs = 60_000;

/** Backstop for the whole search for easier numbers. It can change the values shown, never the verdict. */
export const simplerTimeoutMs = 2000;

let latest = defaultTimeoutMs;

/**
 * How long to wait for Z3 before stopping its threads. Some of its steps look at neither limit, and such a step may
 * still end soon after the time limit.
 */
export const patienceMs = () => latest + Math.max(latest / 2, 5000);

/** Limit each later check of this solver. Z3 starts both limits afresh for every check. */
export function limitSolver(solver: Solver, resources: number, timeoutMs = defaultTimeoutMs) {
  latest = timeoutMs;
  solver.set('rlimit', resources);
  solver.set('timeout', timeoutMs);
}

/** Steps taken so far in the solver's context, modulo 2 ** 32. */
export function resourceCount(solver: Solver): number {
  return [...solver.statistics()].find((entry) => entry.key === 'rlimit count')!.value;
}
