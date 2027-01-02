import { ClauseInventory, type ClauseCoverage } from './clause-coverage.js';
export type { ClauseCoverage, ClauseVerdict } from './clause-coverage.js';
import { readFileSync } from 'node:fs';
import { inspectProperties, type PropertySuggester } from './properties.js';
export type { PropertyProposal, PropertySuggester, PropertySuggesterInput, PropertySuggestion } from './properties.js';
export { writeSpanSuggester } from './properties.js';
import { isDeepStrictEqual } from 'node:util';
import {
  type GoalEvidence,
  type ContractStrength,
  type Review,
  type ReviewCase,
  type ProofDiagnostic,
  type Report,
  type ContractSummary,
  type QueryTiming,
  ProofTape,
  type LinearProof,
  ProofPass,
} from '@verifyscript/ir';
import type { Assumptions } from './assumptions.js';
import { basename, resolve } from 'node:path';
import type ts from 'typescript';
import { declarationFile, javascriptFile } from './extensions.js';
import { analyze } from './pipeline.js';
export type {
  ContractStrength,
  ContractSummary,
  DerivationStep,
  Diagnostic,
  GoalEvidence,
  LinearProof,
  LinearProofGoal,
  LinearProofStep,
  QueryTiming,
  Report,
  ReviewCase,
} from '@verifyscript/ir';
/** Proof inputs and successful solver queries for one verified function. */
export type Evidence = Assumptions & {
  /** Queries in verification order. Several paths can lead to the same source position. */
  goals: GoalEvidence[];
};
export type { Assumptions } from './assumptions.js';

/** Settings shared by verification and compilation. All options are optional. */
export interface Options {
  /** Maximum solver processes for independent module groups in a batch check. Defaults to one. */
  workers?: number;
  /** Check independent source batches in separate TypeScript programs when possible. */
  modular?: boolean;
  /** Report planned module batches before solving them. */
  onModuleBatch?: (files: readonly string[]) => void;
  /** Include proof levels and the extra assumptions behind each successful proof. */
  proofLevels?: boolean;
  /**
   * Limit per main solver query in Z3 resource units. Defaults to 8000000, or 12000000 in isolated mode. It counts
   * solver steps, not time, so the same function always stops at the same point, whatever else is checked. Other Z3
   * versions can change the count.
   */
  queryResourceLimit?: number;
  /**
   * Limit of processor time per solver attempt in milliseconds. Defaults to 10000. This is a backstop for a solver
   * that hangs. A low value makes the result depend on the machine, so use `queryResourceLimit` to limit work.
   */
  queryTimeoutMs?: number;
  /** Study telemetry from each attempt, including groups and direct strict-store refusals. */
  onStudy?: (
    event:
      | { kind: 'group'; files: string[]; elapsedMs: number }
      | { kind: 'stores'; file: string; name: string; reasons: string[] },
  ) => void;
  /** Optional solver attempt telemetry, including unsuccessful probes. */
  onQuery?: (timing: QueryTiming) => void;
  /** Receive the number of non-trusted source functions submitted for verification in each group. */
  onChecked?: (count: number) => void;
  /** Follow source functions in proof order. Diagnostics and warnings are in the final report. */
  onProgress?: (
    event:
      | { name: string; status: 'checking' | 'failed' }
      | { name: string; status: 'verified'; summary: ContractSummary; mayThrow: boolean },
  ) => void;
  /** Publish progress immediately. Discard earlier events when onFrameRetry fires. */
  onAttemptProgress?: Options['onProgress'];
  /** Receive clause counts for each verified declaration, including reused proofs. */
  onSummary?: (summary: ContractSummary) => void;
  /** Require an explicit ensures clause other than literal true on every executable value-returning function. */
  requirePostconditions?: boolean;
  /** Require a certificate that the independent checker confirms for every unsatisfiability proof. */
  requireCertificates?: boolean;
  /**
   * Options that choose declarations and resolve imports, as for `ts.createProgram`. {@link loadProject} reads them
   * from a tsconfig.json. `lib` and `types` also choose the bundled contracts. Checking is always strict.
   */
  compilerOptions?: ts.CompilerOptions;
  /**
   * Trust only these contracts: `es`, `dom`, `node`, the name of a package, the path of a .d.ts file or the path of a
   * source file with `@trusted`. An empty list trusts none.
   */
  approvedContracts?: string[];
  /** Bundled schema readers. Both are enabled by default. An empty list disables both. */
  schemaPlugins?: readonly ('zod' | 'effect')[];
  /**
   * Plain `number` defaults to binary64. Ordinary modules use `mixed` by default. Isolated checks use `float64`,
   * except for top-level functions with readonly array parameters or results, which use `mixed`. So do those that
   * return an object with an array, unless this option is set.
   */
  numericMode?: 'safe-integer' | 'float64' | 'mixed';
  /** Name a runtime whose sin and cos have absolute error at most 2^-52 for |x| <= 2^-10 radians. */
  smallAngleTrigImplementation?: string;
  /** Name a runtime with absolute error at most 2^-40 for first-quadrant sin and cos and asin and acos on [0, 1]. */
  inverseTrigImplementation?: string;
  /** Expand direct calls to verified functions without a decreases measure. */
  inlineCalls?: boolean;
  /** Assume other modules cannot replace built-ins through their parameters. */
  assumeStableGlobals?: boolean;
  /** Assume parameters in unrelated modules do not alias checked instances. */
  assumeNoExternalAliasing?: boolean;
  /** Assume all consumers of exported regular expressions are supplied and use static ES module imports. */
  closedRegexImports?: boolean;
  /** Assume every consumer of exported readonly sets and maps is supplied and uses static ES imports. */
  closedCollectionImports?: boolean;
  /** Assume all consumers of exported default helper objects are supplied and use static ES module imports. */
  closedHelperImports?: boolean;
  /** Experimentally require evidence of understood stores for proofs that depend on fields. */
  strictStores?: boolean;
  /** A call selected for a checked summary during lowering. A retry can report the same site again. */
  onCheckedFrame?: (call: {
    file: string;
    line: number;
    column: number;
    callee: string;
    /** Effective permissions relative to the callee. A declared limit can include unused fields. */
    reads: readonly string[];
    writes: readonly string[];
    readsSource: 'declared' | 'inferred';
    writesSource: 'declared' | 'inferred';
  }) => void;
  /** A plain check will expand once to validate an abstract counterexample. */
  onFrameRetry?: () => void;
  /** Verify only JSDoc annotated JavaScript functions and instance methods. */
  isolated?: boolean;
  /**
   * Check only the functions with a contract, and every function that these use. The report counts the others in
   * `withoutContract`. Code in them that can make a proof wrong, such as a write to a built-in object, still stops it.
   */
  contractsOnly?: boolean;
  /**
   * Files of the same program that are not checked, such as `skipped` of {@link loadProject}. Code in them that can make
   * a proof wrong stops it, such as a subclass that overrides a method or a write to a field that an invariant reads.
   */
  otherFiles?: string[];
  /** List each declaration of code with a contract that has the type `number` instead of a numeric type in `warnings`. */
  warnNumberTypes?: boolean;
  /**
   * Stop checking a module group at the first unsupported function or declaration.
   * By default other functions are still checked; the report fails either way.
   */
  failFast?: boolean;
}

/**
 * Check source files without executing them or reading project build settings.
 *
 * @param paths - One or more JavaScript, TypeScript or .vts paths, relative to the working directory or absolute.
 * @param config - Numeric policy, contract packs and verification scope.
 * @returns Verified names and diagnostics. Inspect `diagnostics` even when the promise resolves.
 * @throws Error for invalid configuration, including an empty file list.
 * @example
 * ```ts
 * import { verify } from '@verifyscript/core';
 *
 * const report = await verify(['examples/discount.js']);
 * for (const issue of report.diagnostics) {
 *   console.error(issue.file, issue.line, issue.message);
 * }
 * ```
 */
export async function verify(paths: string[], config: Options = {}): Promise<Report> {
  const { outputs: _, ...report } = await checkWithFrames(paths, config);
  return report;
}

// A summary may hide a fact that expansion proves. Keep each report and its successful
// declarations together. Never mix proof cache entries from different lowering modes.
async function checkWithFrames(paths: string[], config: Options, session?: { pass: ProofPass }) {
  const { onSummary, onChecked, onCheckedFrame, onFrameRetry, onProgress } = config;
  const summaries: ContractSummary[] = [];
  const progress: Parameters<NonNullable<Options['onProgress']>>[0][] = [];
  const counts: number[] = [];
  let selections = 0;
  const options: Options = {
    ...config,
    onProgress: onProgress && ((event) => progress.push(event)),
    onSummary: onSummary && ((summary) => summaries.push(summary)),
    onChecked: onChecked && ((count) => counts.push(count)),
    onCheckedFrame(site) {
      selections++;
      onCheckedFrame?.(site);
    },
  };
  const first = await analyze(paths, false, options, { ...session, useFrames: true });
  if (selections > 0 && first.diagnostics.some((d) => d.abstract)) {
    onFrameRetry?.();
    if (session) session.pass = new ProofPass();
    return analyze(paths, false, { ...options, onCheckedFrame: undefined, onSummary, onChecked, onProgress }, session);
  }
  if (onProgress) for (const event of progress) onProgress(event);
  if (onChecked) for (const count of counts) onChecked(count);
  if (onSummary) for (const summary of summaries) onSummary(summary);
  return first;
}

/** A source inventory with independent outcomes for every explicit clause, including failed checks. */
export interface ClauseCoverageReport extends Report {
  /** Explicit source clauses in file and source order, including unverified declarations. */
  clauses: ClauseCoverage[];
}

/** Verify while recording every requested source clause, including those that produced no proof goal. */
export async function verifyWithClauseCoverage(paths: string[], config: Options = {}): Promise<ClauseCoverageReport> {
  const inventory = new ClauseInventory();
  const { outputs: _, ...report } = await analyze(paths, false, config, { clauses: inventory, kinds: true });
  const clauses = inventory.report(report.diagnostics, report.trusted ?? []);
  for (const d of report.diagnostics as ProofDiagnostic[]) delete d.kind;
  return { ...report, clauses };
}

/** Result of {@link verifyWithAssumptions}. */
export interface AssumptionReport extends Report {
  /** Proof inputs for each successfully verified function. */
  assumptions: Assumptions[];
}

/**
 * List the inputs to each successful proof, including transitive dependencies.
 *
 * @param paths - Source files accepted by {@link verify}.
 * @param config - Verification settings.
 * @returns The verification report and an `assumptions` array. Trusted declarations
 * describe what the verifier assumed about external code, not a check of that code.
 */
export async function verifyWithAssumptions(paths: string[], config: Options = {}): Promise<AssumptionReport> {
  const assumptions: Assumptions[] = [];
  const { outputs: _, ...report } = await analyze(paths, false, config, { assumptions });
  return { ...report, assumptions };
}

/** Result of {@link verifyWithEvidence}. */
export interface EvidenceReport extends Report {
  /** Successful proofs with their inputs and ordered goals. */
  evidence: Evidence[];
}

/**
 * Inspect individual proof obligations and the assumptions used to discharge them.
 *
 * @param paths - Source files accepted by {@link verify}.
 * @param config - Set `requireCertificates` to require independent checks of unsatisfiable queries.
 * @returns The verification report and an `evidence` array for successful functions.
 * Each entry contains the proof inputs and ordered {@link GoalEvidence} records.
 * @example
 * ```ts
 * import { verifyWithEvidence } from '@verifyscript/core';
 *
 * const report = await verifyWithEvidence(['examples/discount.js']);
 * for (const proof of report.evidence) {
 *   console.log(proof.name, proof.goals.map(goal => goal.method));
 * }
 * ```
 */
export async function verifyWithEvidence(paths: string[], config: Options = {}): Promise<EvidenceReport> {
  const evidence: Evidence[] = [];
  const { outputs: _, ...report } = await analyze(paths, false, config, { evidence });
  return { ...report, evidence };
}

/** Verification results with optional replay evidence. */
export interface LinearProofReport extends Report {
  /** Complete recording, absent when verification fails. */
  proof?: LinearProof;
}

/** Record exact integer weights or a derivation for each branch. Publish only complete proofs. */
export async function generateLinearProof(paths: string[], config: Options = {}): Promise<LinearProofReport> {
  const tape = new ProofTape();
  const { outputs: _, ...report } = await analyze(paths, false, { ...config, requireCertificates: true }, { tape });
  return {
    ...report,
    proof: report.diagnostics.length ? undefined : tape.recording,
  };
}

/** Rebuild the current obligations and validate each serialized step in order. */
export async function replayLinearProof(paths: string[], input: unknown, config: Options = {}): Promise<Report> {
  const invalid = (message: string): Report => ({
    verified: [],
    diagnostics: [{ file: paths[0] ?? '<proof>', line: 1, column: 1, message }],
  });
  if (
    !input ||
    typeof input !== 'object' ||
    !('format' in input) ||
    input.format !== 'verifyscript-linear-v1' ||
    !('steps' in input) ||
    !Array.isArray(input.steps)
  )
    return invalid('Unsupported linear proof format');
  const tape = new ProofTape({ format: input.format, steps: input.steps });
  const { outputs: _, ...report } = await analyze(paths, false, { ...config, requireCertificates: true }, { tape });
  if (report.diagnostics.length) return { ...report, verified: [], mayThrow: undefined };
  if (tape.remaining) return invalid('Stale proof contains unused steps');
  return report;
}

/** Result of checking a project with {@link createVerificationSession}. */
export interface SessionReport extends Report {
  /** Number of functions submitted for fresh verification. */
  checked: number;
  /** Number of successful proofs carried over from the previous call. */
  reused: number;
  /** Declaration files that the check read, without those of the platform. */
  declarations: string[];
}

/**
 * Create an in-memory verifier for repeated checks of one project. Sessions share a live proof cache
 * and reject module batching and parallel solving. Use {@link verify} for those modes.
 *
 * @returns A session whose `verify` method tracks how many functions were checked
 * or reused from the previous completed call. Pass all root files on every call.
 * @example
 * ```ts
 * import { createVerificationSession } from '@verifyscript/core';
 *
 * const session = createVerificationSession();
 * const files = ['examples/discount.js'];
 * await session.verify(files);
 * const { checked, reused } = await session.verify(files);
 * ```
 */
export function createVerificationSession() {
  let previous: { options: Options; proofs: ProofPass['next'] } | undefined;
  return {
    /**
     * Check the current sources and retain successful proofs for the next call.
     * @param paths - Complete set of project roots.
     * @param config - Changing verification settings invalidates cached proofs.
     * @returns A report with counts of freshly checked and reused proofs.
     */
    async verify(paths: string[], config: Options = {}): Promise<SessionReport> {
      if (config.modular || config.onModuleBatch || (config.workers !== undefined && config.workers !== 1))
        throw new Error(
          'Verification sessions require a single program and solver. Use verify for modular checks or workers.',
        );
      // Capture the settings before the first await, including the pack list.
      const options: Options = {
        queryResourceLimit: config.queryResourceLimit,
        queryTimeoutMs: config.queryTimeoutMs,
        numericMode: config.numericMode,
        smallAngleTrigImplementation: config.smallAngleTrigImplementation,
        inverseTrigImplementation: config.inverseTrigImplementation,
        isolated: config.isolated,
        contractsOnly: config.contractsOnly,
        warnNumberTypes: config.warnNumberTypes,
        inlineCalls: config.inlineCalls,
        closedRegexImports: config.closedRegexImports,
        closedCollectionImports: config.closedCollectionImports,
        closedHelperImports: config.closedHelperImports,
        assumeStableGlobals: config.assumeStableGlobals,
        assumeNoExternalAliasing: config.assumeNoExternalAliasing,
        strictStores: config.strictStores,
        requireCertificates: config.requireCertificates,
        failFast: config.failFast,
        requirePostconditions: config.requirePostconditions,
        compilerOptions: { ...config.compilerOptions },
        approvedContracts: config.approvedContracts?.slice(),
        schemaPlugins: config.schemaPlugins?.slice(),
      };
      // They only decide what is proved, so a new file keeps the proofs.
      const otherFiles = config.otherFiles?.slice();
      const session = {
        pass: new ProofPass(previous && isDeepStrictEqual(options, previous.options) ? previous.proofs : undefined),
      };
      const initial = session.pass;
      const { outputs: _, ...report } = await checkWithFrames(
        paths,
        {
          ...options,
          otherFiles,
          onQuery: config.onQuery,
          proofLevels: config.proofLevels,
          onStudy: config.onStudy,
          onProgress: config.onProgress,
          onAttemptProgress: config.onAttemptProgress,
          onSummary: config.onSummary,
          onCheckedFrame: config.onCheckedFrame,
          onFrameRetry: config.onFrameRetry,
        },
        session,
      );
      const { pass } = session;
      // Expansion proofs cannot be reused by the next summary pass.
      previous = initial === pass ? { options, proofs: pass.next } : undefined;
      const { reused, checked, declarations } = pass;
      return { ...report, reused, checked, declarations };
    },
  };
}

/** Result of {@link reviewContracts}. */
export interface ReviewReport extends Report {
  /** One outcome per candidate replacement tried. */
  review: ReviewCase[];
  /** Whether the contract of each verified function determines its result. */
  strength: ContractStrength[];
}

/** Settings of {@link reviewContracts}. */
export interface ReviewOptions {
  /** Follow replacement and strength analysis after a group's proofs. Use Options.onProgress for the proofs. */
  onProgress?: (name: string, status: 'reviewing' | 'reviewed') => void;
  /** Also make up to 20 small changes, one at a time, to each body whose contract is not exact. */
  changes?: boolean;
}

/**
 * Measure how much each verified contract says about the result, and look for alternative return values that satisfy
 * the same guarantees.
 *
 * @param paths - Source files accepted by {@link verify}.
 * @param config - Verification settings.
 * @param options - What else to try.
 * @returns The verification report, a `review` array of {@link ReviewCase} results and a {@link ContractStrength} for
 * each verified function. An allowed replacement can reveal a missing guarantee. The candidate set is finite.
 */
export async function reviewContracts(
  paths: string[],
  config: Options = {},
  { changes, onProgress }: ReviewOptions = {},
): Promise<ReviewReport> {
  const review: Review = { cases: [], strength: [], changes, onProgress };
  const { outputs: _, ...report } = await analyze(paths, false, config, { review });
  return { ...report, review: review.cases, strength: review.strength };
}

/** Result of {@link verifyWithTests}. */
export interface TestGenerationReport extends Report {
  /** Source of a Node test module, or undefined when no diagnostic can be replayed. */
  tests: string | undefined;
  /** Counts and explanations for the diagnostics considered for replay. */
  generation: {
    /** Number of generated test cases. */
    generated: number;
    /** Number of diagnostics without a generated test. */
    skipped: number;
    /** One entry for each skipped diagnostic. */
    reasons: {
      /** Zero-based index in the diagnostics array. */
      diagnostic: number;
      /** Reason code, such as `abstract-model` or `native-module`. */
      reason: string;
    }[];
  };
}

/**
 * Turn replayable postcondition failures into source code for Node’s test runner.
 *
 * @param paths - Source files to verify.
 * @param testFile - Intended path of the generated module, used to compute relative imports.
 * @param config - Verification settings.
 * @returns The report, a `tests` string when cases are available, and `generation`
 * counts and skip reasons. Each reason references a zero-based diagnostic index.
 * This function neither writes files nor runs the generated tests.
 */
export async function verifyWithTests(
  paths: string[],
  testFile: string,
  config: Options = {},
): Promise<TestGenerationReport> {
  const cases: string[] = [];
  const reasons: { diagnostic: number; reason: string }[] = [];
  const { outputs: _, ...report } = await analyze(paths, false, config, {
    tests: { file: testFile, cases, reasons },
  });
  const tests = cases.length
    ? "import test from 'node:test';\nimport assert from 'node:assert/strict';\n\n" + cases.join('\n')
    : undefined;
  return {
    ...report,
    tests,
    generation: { generated: cases.length, skipped: reasons.length, reasons },
  };
}

/** One module emitted by {@link compile}. */
export type Output = {
  /** Absolute path of the source. */
  source: string;
  /**
   * Source basename without the extension. The names of .ts and .js modules start with their folder, if they come
   * from several folders.
   */
  name: string;
  /** Executable ES module source. Empty for a module that the others only import types from, which is not checked. */
  javascript: string;
  /** TypeScript declaration file contents. */
  declarations: string;
  /** Checked exports that scan a complete array, in function.parameter form, or function.result for a result. */
  arrayScans?: string[];
  /** Export names, entry checks and candidate argument expressions for Node tests of trusted contracts. */
  trustedTests?: {
    /** Exported name of the trusted function, including aliases and default exports. */
    name: string;
    /** JavaScript source for an arrow function that checks the arguments and preconditions. */
    guard: string;
    /** Candidate JavaScript expressions for each argument, in parameter order. */
    samples: string[][];
    /** Check the identities of two calls for a trusted Date factory marked with `@fresh`. */
    fresh?: true;
  }[];
};

/** Verification options for building modules. */
export interface CompileOptions extends Options {
  /**
   * Emit runtime checks for exported arguments and preconditions, and in .ts and .js modules also for results and
   * postconditions. Defaults to false.
   */
  checkedExports?: boolean;
}

/** Result of compiling all requested modules together. */
export interface CompileReport extends Report {
  /**
   * One output per requested module, one per .vts module whose types it imports, and one per .ts or .js module that it
   * imports. An empty array on failure.
   */
  outputs: Output[];
}

function distinct(outputs: { name: string; source: string }[]) {
  const sources = new Map<string, string>();
  for (const { name, source } of outputs) {
    const other = sources.get(name.toLowerCase());
    if (other)
      throw new Error(
        `Duplicate output file names: ${other} and ${source} both compile to ${name}.js. Rename one, or build them separately into different folders`,
      );
    sources.set(name.toLowerCase(), source);
  }
}

/**
 * Verify modules and compile them in memory.
 *
 * @param paths - One or more .vts files with distinct output basenames. With `checkedExports`, also .ts and .js files.
 * @param config - Verification settings and optional runtime argument checks.
 * @returns The verification report and compiled outputs. Any diagnostic leaves the output list empty.
 * @throws Error for invalid configuration, other inputs or colliding output names.
 * @example
 * ```ts
 * import { compile } from '@verifyscript/core';
 *
 * const report = await compile(['examples/native/discount.vts'], { checkedExports: true });
 * for (const output of report.outputs) {
 *   console.log(output.name, output.javascript, output.declarations);
 * }
 * ```
 */
export async function compile(paths: string[], config: CompileOptions = {}): Promise<CompileReport> {
  const sources = paths.filter((file) => !declarationFile.test(file));
  const native = sources.filter((file) => file.endsWith('.vts'));
  if (native.length < sources.length && !config.checkedExports)
    throw new Error('Build expects .vts source files. Other files need checked exports');
  distinct(native.map((source) => ({ name: basename(source, '.vts'), source })));
  const report = await analyze(paths, true, config);
  distinct(report.outputs);
  return report;
}

/** Options for {@link suggestProperties}. */
export interface SuggestPropertiesOptions {
  /**
   * Rules that propose candidate contracts for each top-level function and class method.
   * Defaults to `[writeSpanSuggester]`. A supplied list replaces the default, so include
   * `writeSpanSuggester` to keep it.
   */
  suggesters?: readonly PropertySuggester[];
}

/**
 * Review JSDoc candidates independently under the existing binary64 contract.
 *
 * @example
 * ```ts
 * import { suggestProperties, writeSpanSuggester, type PropertySuggester } from '@verifyscript/core';
 *
 * const nonnegative: PropertySuggester = ({ name, params, numeric }) =>
 *   name === 'abs' && numeric && params.length === 1
 *     ? [{ property: 'Number.isNaN(result) || result >= 0', domain: 'Every binary64 input' }]
 *     : [];
 * const suggestions = await suggestProperties('math.js', { suggesters: [nonnegative, writeSpanSuggester] });
 * ```
 */
export async function suggestProperties(path: string, options: SuggestPropertiesOptions = {}) {
  const file = resolve(path);
  if (!javascriptFile.test(file)) throw new Error('Property suggestions require JavaScript');
  return inspectProperties(
    file,
    readFileSync(file, 'utf8'),
    (source) => analyze([file], false, { isolated: true, numericMode: 'float64' }, { source, kinds: true }),
    options.suggesters,
  );
}

export {
  verifyBounds,
  type BoundContract,
  type BoundResult,
  type Binary64Domain,
  type Binary64Range,
  type NumericHazard,
} from './bounds.js';
export { TypedStore, TypedView, type ViewFormat } from './typed-view.js';
