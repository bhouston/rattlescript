import type { Fn, Location } from './ir.js';

/** Annotation kinds that a source clause can have. */
export const clauseKinds = ['requires', 'ensures', 'invariant', 'decreases', 'assert'] as const;
/** Annotation kinds inventoried from implementation sources. */
export type ClauseKind = (typeof clauseKinds)[number];
/** Outcome of a generated proof obligation or an absent check. */
export type ClauseVerdict = 'proved' | 'refuted' | 'inconclusive' | 'unsupported' | 'unchecked' | 'unreachable';

/** One check of a source clause, including repeated checks at distinct exits or loop back edges. */
export interface ClauseGoal extends Location {
  /** Source annotation keyword. */
  kind: ClauseKind;
  /** Count reserved before a postcondition splits into checks for separate returns. */
  expected: number;
  /** The outcome of this check. */
  status: ClauseVerdict;
}

/** One attempt to resolve a proof query, reported through Options.onQuery. */
export interface QueryTiming extends Location {
  /** Function under analysis. */
  functionName: string;
  /** Query number shared by attempts for the same goal. */
  goal: number;
  /** Whether the query tests feasibility or a proof obligation. */
  category: 'feasibility' | 'obligation';
  /** Description of the condition being checked. */
  message: string;
  /** Procedure used for this attempt. */
  strategy: 'boolean' | 'sample' | 'solver' | 'restated' | 'retry' | 'simplify';
  /** The particular solver step within this strategy, for example quick-solver or main-solver. */
  tactic: string;
  /** Deterministic limit in Z3 resource units. */
  resourceLimit: number;
  /** Z3 resource units used. Includes the work of other checks running in this process. */
  resources: number;
  /** Limit of processor time in milliseconds, a backstop for a solver that hangs. */
  timeoutMs: number;
  /** Elapsed time in milliseconds. */
  elapsedMs: number;
  /** Result of this attempt, which may be followed by another strategy. */
  outcome: string;
}

/** What the engine reads of the settings of a run. */
export interface EngineSettings {
  /** Limit per main solver query in Z3 resource units. */
  queryResourceLimit?: number;
  /** Limit of processor time per solver attempt in milliseconds. */
  queryTimeoutMs?: number;
  /** Receives each solver attempt, including unsuccessful probes. */
  onQuery?: (timing: QueryTiming) => void;
  /** Require a certificate for every unsatisfiability proof. */
  requireCertificates?: boolean;
  /** Name a runtime whose sin and cos are accurate for small angles. */
  smallAngleTrigImplementation?: string;
  /** Name a runtime with absolute error at most 2^-40 for first-quadrant sin and cos and asin and acos on [0, 1]. */
  inverseTrigImplementation?: string;
  /** Expand direct calls to verified functions without a decreases measure. */
  inlineCalls?: boolean;
  /** Keep short structured witnesses for explicit trusted replay only. */
  captureReplay?: boolean;
  /** Latest attempt per function. Never merge goals from retries or discarded inference rounds. */
  clauseGoals?: Map<Fn, ClauseGoal[]>;
  /** A `$` in a function name joins a class and its method. Reports show a dot. */
  methodNames: boolean;
  /** Simplify each goal before the solver reads it. */
  simplifyGoals: boolean;
}
