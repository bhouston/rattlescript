import { captureInputs, replayArrays, replayWitnesses } from './replay-arrays.js';
import { boundedSamples, numericSample } from './numeric-samples.js';
import { sampleSeed } from './generated-inputs.js';
import { recordSample } from './record-samples.js';
import {
  Z3_decl_kind as Op,
  type Arith,
  type Bool,
  type Context,
  type Expr as Z3Expr,
  type FP,
  type IntNum,
  type Model,
  type Seq,
  type Solver,
} from 'z3-solver';
import type { ArrayValue } from './arrays.js';
import { certifyUnsat, type ProofTape } from './certificates.js';
import { smtSort, type Coll } from './collections.js';
import * as fp from './float64.js';
import type { IntegerTerm } from './float64.js';
import { showGeneric } from './generics.js';
import type { FieldValue, Heap } from './heap.js';
import {
  arrayName,
  elementName,
  elementSort,
  identities,
  isArray,
  isCollection,
  isNullable,
  presenceOf,
  sortParts,
  sourceNames,
  unionOf,
  withIndexes,
} from './ir.js';
import { holdsPair } from './shapes.js';
import type {
  ArraySort,
  Diagnostic,
  Expr,
  FailureKind,
  Fn,
  Location,
  ProofDiagnostic,
  Sort,
  Stmt,
  When,
} from './ir.js';
import { hasKnownLength, satisfies, writtenOut, type Shape } from './known-lengths.js';
import { forms, valuesOf, type Limit } from './loop-limits.js';
import { support, type Assumption, type Support } from './premises.js';
import { suggestWhole } from './number-types.js';
import {
  onlyFloats,
  ordered,
  restate,
  rootInCall,
  simpleValues,
  useFloats,
  valueAt,
  withoutCalls,
  withoutFloats,
} from './restate.js';
import { approximate } from './rounding-errors.js';
import { simplestModel, type Special } from './simplest-model.js';
import { defaultTimeoutMs, limitSolver, resourceCount, resourceLimits, simplerTimeoutMs } from './solver-limits.js';
import { resourceDelta } from './verified-resources.js';
import { constant as textOf, quote, showString } from './strings.js';
import { listed } from './numeric-refinement.js';
import {
  bool,
  isDate,
  stringIn,
  tags,
  timeOf,
  type AnyTerm,
  type ObjectTerm,
  type Term,
  type UnknownTerm,
  stringLiteral,
} from './terms.js';
import { queryDuration, sampleClock } from './verified-clock.js';
import type { ClauseGoal, EngineSettings, QueryTiming } from './settings.js';

/** Whether the tag has one of the values, given the tag as a counterexample shows it. */
const shows = ({ sort, values }: When, tag: string) =>
  isNullable(sort)
    ? tag !== 'null' && tag !== 'undefined'
    : // An array is the only object in its union. See `arrayUnion`.
      sort === 'unknown'
      ? tag.startsWith('object ')
      : listed(values)!.some(
          (value) =>
            (typeof value === 'string' ? quote(value.split('').map((c) => c.charCodeAt(0))) : String(value)) === tag,
        ) ||
        (tag === '-0' && listed(values)!.includes(0));

/** One successful query recorded by {@link verifyWithEvidence}. */
export interface GoalEvidence extends Location {
  /** Assumption groups sufficient to rule out a violation. Absent on satisfiability checks. */
  support?: Support;
  /** Violation ruled out or consistency condition checked. */
  violation: string;
  /** Source label for a named postcondition. */
  clause?: string;
  /** `sat` witnesses consistent preconditions or library contracts. `unsat` rules out a violation. */
  result: 'sat' | 'unsat';
  /** Whether the verifier used the solver alone or also checked a linear certificate. */
  method: 'solver' | 'checked-linear-certificate';
}

/** Evidence inside the verifier. `analyze` removes the kind. */
export interface ProofGoal extends GoalEvidence {
  kind?: FailureKind;
}

export interface Query {
  /** Only for clause coverage. Keep the source location when reporting an error at a continue or recursive call. */
  coverage?: { goal: ClauseGoal; path: Bool };
  kind?: FailureKind;
  suggestion?: string;
  loc: Location;
  message: string;
  formula: Bool;
  expectSat?: boolean;
  /** A type that would make this obligation unnecessary. */
  hint?: string;
  /** Only a proof that nothing satisfies the formula is a failure, not an unknown answer. */
  optional?: boolean;
  /** Most inputs satisfy it if their strings are short. */
  short?: boolean;
  /** Another proof follows if this one has no quick answer. */
  brief?: boolean;
  /** The formula says that a value is null or undefined where an expression needs another one. */
  missing?: true;
  // The path to a library call, whose contract must not contradict itself there.
  library?: Bool;
  /** The length read after checking that its receiver is present. */
  lengthRead?: { value: UnknownTerm; length: UnknownTerm; path: Bool };
  result?: AnyTerm;
  fields?: AnyTerm[];
  // The violated clause and the comparisons in it by === or Object.is.
  clause?: { test: Bool; equalities: Equality[] };
  // Raised while checking this loop candidate. In a Houdini round its failure drops the candidate.
  candidate?: [Expr, Loop];
  // Labelled loop state shown with a counterexample.
  state?: [string, AnyTerm][];
}
export type Loop = Extract<Stmt, { kind: 'while' }>;
export type Equality = { op: '===' | 'is'; left: FP; right: FP; test: Bool };

export const inconclusive = (q?: Query) =>
  'Inconclusive solver result' +
  (!q
    ? ''
    : q.short
      ? ': could not confirm that any permitted input keeps its strings short enough'
      : q.expectSat
        ? ': could not confirm that any input satisfies the preconditions'
        : q.kind === 'postcondition'
          ? ' for unproved postcondition'
          : ' for ' + q.message);

export const failure = (q: Query, message: string): ProofDiagnostic => ({
  ...q.loc,
  message,
  kind: q.kind ?? 'other',
  ...(q.hint && { hint: q.hint }),
});

// Without a model, a satisfiable query is reported as inconclusive.
function modelOf(solver: Solver): Model | undefined {
  try {
    return solver.model();
  } catch (error) {
    if ((error as Error).message !== 'there is no current model') throw error;
    // Z3 keeps the error until its next call, where an asynchronous check would throw it again.
    solver.numScopes();
  }
}

type Answer = 'sat' | 'unsat' | 'unknown';

/** How many numbers of a calculated limit are tried as an infinite one. */
const maxLarge = 3;

/** The float64 constants of some formulas that no term defines. */
function unknownFloats(...rest: Z3Expr[]): FP[] {
  const found: FP[] = [];
  const seen = new Set<number>();
  for (let term = rest.pop(); term; term = rest.pop()) {
    const id = term.id();
    if (seen.has(id) || !term.ctx.isApp(term)) continue;
    seen.add(id);
    const children = term.children();
    if (children.length) rest.push(...children);
    else if (term.ctx.isFP(term) && term.sort.ebits() === 11 && term.decl().kind() === Op.Z3_OP_UNINTERPRETED)
      found.push(term);
  }
  return found;
}

/** A call of a built-in with an unknown result, and what this engine gives for a value of the input. */
export interface HostCall {
  input: Seq | FP;
  result: Seq | FP;
  value: (input: string | number) => string | number | undefined;
  /** An input that has this result. */
  inverse?: (result: number) => string;
}

/** The right results of the calls that a model has wrong. Each holds only for the input that the model has. */
function hostFacts(ctx: Context, calls: HostCall[], model: Model): { is: Bool; right: Bool; other?: Bool }[] {
  const read = (z: Seq | FP) => (ctx.isFP(z) ? fp.modelFloat(ctx, model, z) : textOf(model.eval(z, true) as Seq));
  const is = (z: Seq | FP, value: string | number): Bool =>
    ctx.isFP(z)
      ? (z.eq(ctx.Float.val(value as number, ctx.Float.sort64())) as Bool)
      : z.eq(stringLiteral(ctx, value as string));
  return calls.flatMap(({ input, result, value, inverse }) => {
    const given = read(input);
    const right = given === undefined ? undefined : value(given);
    const found = read(result);
    if (given === undefined || right === undefined || Object.is(found, right)) return [];
    const text = typeof found === 'number' ? inverse?.(found) : undefined;
    const other =
      text !== undefined && Object.is(value(text), found) ? is(input, text).and(is(result, found!)) : undefined;
    return [{ is: is(input, given), right: is(result, right), other }];
  });
}

/** The calls of abstract functions such as Math.tan that give a float64. */
function applications(formula: Z3Expr): Z3Expr[] {
  const found: Z3Expr[] = [];
  const seen = new Set<number>();
  const visit = (t: Z3Expr) => {
    if (seen.has(t.id()) || !t.ctx.isApp(t)) return;
    seen.add(t.id());
    if (t.ctx.isFP(t) && t.children().length && t.decl().kind() === Op.Z3_OP_UNINTERPRETED) found.push(t);
    t.children().forEach(visit);
  };
  visit(formula);
  return found;
}

/** Whether a formula is about any float64 or its bits. */
function hasFloat(formula: Z3Expr, seen = new Set<number>()): boolean {
  const { ctx } = formula;
  if (ctx.isFP(formula)) return true;
  if (seen.has(formula.id())) return false;
  seen.add(formula.id());
  // The body of a quantifier can have one too.
  return !ctx.isApp(formula) || formula.children().some((child) => hasFloat(child, seen));
}

const conjuncts = (formula: Bool): Bool[] =>
  formula.ctx.isAnd(formula) ? (formula.children() as Bool[]).flatMap(conjuncts) : [formula];

function display(ctx: Context, model: Model, term: AnyTerm | Coll): string {
  if (term.sort === 'unknown') {
    const evaluated = (z: Arith) => (model.eval(z, true) as IntNum).value();
    const tag = tags[Number(evaluated(term.tag))]!;
    if (tag === 'undefined' || tag === 'null') return tag;
    const view = term.views[tag];
    if (view) return display(ctx, model, view) + (tag === 'bigint' ? 'n' : '');
    if (tag === 'object' && ctx.isTrue(model.eval(isDate(term), true)))
      return `new Date(${fp.displayFloat(ctx, model, timeOf(term).z)})`;
    return `${tag} ${term.identity ? evaluated(term.identity) : ''}`.trim();
  }
  if (term.sort === 'nullable') {
    if (ctx.isTrue(model.eval(term.null, true))) return 'null';
    return !term.value || ctx.isTrue(model.eval(term.undefined, true)) ? 'undefined' : display(ctx, model, term.value);
  }
  if (term.sort === 'string') return showString(ctx, model, term.z);
  if (term.sort === 'number' && term.negativeZero && ctx.isTrue(model.eval(term.negativeZero, true))) return '-0';
  const x = term.z;
  if (ctx.isFP(x)) return fp.displayFloat(ctx, model, x);
  const v = model.eval(x, true);
  if (term.sort === 'generic' && ctx.isIntVal(v)) return showGeneric(v.value());
  if (ctx.isIntVal(v)) return v.value().toString();
  // oxlint-disable-next-line typescript/no-base-to-string -- Z3 expressions define toString
  const text = v.toString();
  // A term with a quantifier that the model does not decide.
  return text.startsWith('(') ? 'unknown' : text;
}

/** The fields of an object as text. A nested object has fields of its own. */
type Fields = Map<string, string | Fields>;

function setField(fields: Fields, [key, ...rest]: string[], value: string) {
  if (!rest.length) return void fields.set(key!, value);
  const inner = (fields.get(key!) as Fields | undefined) ?? new Map();
  fields.set(key!, inner);
  setField(inner, rest, value);
}

const showFields = (fields: Fields): string => {
  const values = [...fields].map(([key, value]) => [key, typeof value === 'string' ? value : showFields(value)]);
  // An array with a fixed length. No object has a field with such a name.
  return fields.has('0')
    ? `[${values.map(([, value]) => value).join(', ')}]`
    : `{ ${values.map(([key, value]) => `${key}: ${value}`).join(', ')} }`;
};

// Print at most this many array cells in a counterexample.
const CELLS = 8;

/** The arrays with their only value, and the rules of all elements with what they say of it. */
interface Alike {
  elements: [Z3Expr, Z3Expr][];
  rules: [Z3Expr, Z3Expr][];
}

export type Simpler = Omit<Diagnostic, 'message' | keyof Location>;

/** The queries built for one function, in order, and what answering them needs to know about their terms. */
export interface Problem {
  fn: Fn;
  /** Lowered declarations available to the sample evaluator. */
  functions: Fn[];
  /** The term of each parameter. */
  args: (AnyTerm | Coll)[];
  /** The objects of a method at entry. */
  heap?: Heap;
  /** Index of the first synthetic alias flag, after real input fields such as alias.x. */
  firstAlias?: number;
  /** What the type alone says about each parameter. */
  domains: Bool[];
  /** A query may rely on every assumption before it. */
  queries: (Query | Assumption)[];
  /** Candidate invariants refuted so far in this Houdini round. Answering adds to them. */
  refuted: Map<Expr, Loop>;
  /** Array values by name, parameters included. */
  arrays: Map<string, ArrayValue>;
  /** Array parameters and the concrete-index reads of them, for counterexamples. */
  inputs: Map<ArrayValue, string>;
  reads: { array: ArrayValue; index: Arith; path: Bool }[];
  /** Accumulator symbols of reduce calls without an invariant. */
  folds: Map<string, { name: string; known?: Bool }>;
  /** Terms that are hard for the solver and that few proofs need, each with a free constant to replace it. */
  relaxed: ([Bool, Bool] | [FP, FP] | [Arith, Arith] | [Seq, Seq])[];
  relaxFacts: Bool[];
  /** Where the facts about some value admit states that no execution reaches, so that a model shows no failure. */
  vague: Bool[];
  /** Quotients of integers, each with its exact value where that needs no rounding and a free constant elsewhere. */
  ratios: [FP, FP][];
  /** What the bits of a float64 say where its integer is not known, each with a free constant to replace it. */
  rounded: [Bool | Arith, Bool | Arith][];
  /** Tests of a calculated float64 for zero, each with a test of its operands, and these. See `zeroTest`. */
  zeroTests: { tests: [Bool, Bool][]; inputs: FP[] };
  limits: Limit[];
  /** Whether to use the limits before the solver, for a loop that no written invariant helps with. */
  eager: boolean;
  /** What is true of the Set parameters. */
  sets?: Bool;
  /** Some query uses a square root or a trigonometric function. */
  hasExpensiveMath: boolean;
  /** Each rule of all elements, as `body` for the element at `index`, and `none` if there is no element. */
  universals: { whole: Bool; index: Arith; body: Bool; none: Bool }[];
  /** The arrays that can have any elements, by the name that `freshCells` got. */
  free: [name: string, sort: ArraySort][];
  /** The values that a schema gives, which can be null or undefined. */
  parsed: AnyTerm[];
  /** The array parameters that something reads. */
  touched: Set<string>;
  /** Some binary64 value was tested to be a safe integer. */
  hasGuardedIntegers: boolean;
  /** The calls of built-ins with an unknown result, and what this engine gives for an input. */
  hosted: HostCall[];
  /** Values for some terms that can show a violation, to try before a long search. */
  radixSamples: [Z3Expr, Z3Expr][][];
  /** Some symbol is not an input, so a model can describe an unreachable state. */
  hasFreshSymbols: boolean;
  /** Calls that can enter a catch or finally block for lack of stack. */
  guardedCalls: { dateSetter: string; literalArguments: boolean; loc: Location; interrupted: Bool }[];
}

/** The name of an array in a counterexample. An array in a union with scalars has the name of its parameter. */
const shownArray = (name: string) => unionOf(arrayName(name)) ?? arrayName(name);

// Entry values and possible aliases take part in models like parameters.
function withHeap(problem: Problem, { inputs, objects }: Heap): Problem {
  const shown: [name: string, term: FieldValue][] = [
    ...inputs.map(({ name, value }): [string, FieldValue] => [name, value]),
    ...objects.flatMap((a, i) =>
      objects.slice(i + 1).map((b): [string, Term] => [`alias.${a.name}.${b.name}`, bool(a.value.z.eq(b.value.z))]),
    ),
  ];
  const { fn, args } = problem;
  return {
    ...problem,
    firstAlias: fn.params.length + inputs.length,
    fn: {
      ...fn,
      params: [
        ...fn.params,
        ...shown.map(([name, value]) => ({
          name,
          sort: value.sort === 'nullable' ? value.type : (value.sort as Sort),
        })),
      ],
    },
    args: [...args, ...shown.map(([, term]) => term)],
  };
}

/** Run an attempt on copies of the facts in a new context. */
export type Aside = <T>(facts: Bool[], attempt: (copies: Bool[], ctx: Context) => Promise<T>) => Promise<T>;

/** Sends the queries of one function to Z3 and turns the first failure into a diagnostic. */
export class Answering {
  /** The goal being checked, for the report when the solver fails. */
  current?: Query;
  /** Looks for an easier counterexample than the reported one. */
  simplify?: () => Promise<Simpler>;

  constructor(
    private ctx: Context,
    private problem: Problem,
    private options: Partial<EngineSettings>,
    private aside: Aside,
    private houdini = false,
  ) {
    if (problem.heap) this.problem = withHeap(problem, problem.heap);
  }

  /**
   * What to replace for a search in which all elements of an array are one value. A rule of all elements is
   * then a rule of that value, which needs no quantifier. The solver rarely finds an array for a rule about floats or
   * strings otherwise. A model of this search is one of the original formulas.
   */
  private async alike({ free, universals }: Problem): Promise<Alike | undefined> {
    if (!universals.length) return;
    const { ctx } = this;
    const position = smtSort(ctx, 'number');
    const elements = free.flatMap(([array, sort]): [Z3Expr, Z3Expr][] => {
      const constant = (name: string, element: ReturnType<typeof smtSort>): [Z3Expr, Z3Expr] => [
        ctx.Array.const(name + array, position, element),
        ctx.Array.K(position, ctx.Const('#each' + name + array, element) as Arith),
      ];
      const { base, null: isNull, undefined: isUndefined } = sortParts(elementSort(sort));
      // oxlint-disable-next-line unicorn/no-array-sort
      const flag = ctx.Bool.sort();
      return [
        constant('cells', smtSort(ctx, base!)),
        constant('signs', flag),
        ...(isNull ? [constant('null', flag)] : []),
        ...(isUndefined ? [constant('undefined', flag)] : []),
      ];
    });
    const rules: [Z3Expr, Z3Expr][] = [];
    for (const { whole, index, body, none } of universals) {
      const holds = (await ctx.simplify(ctx.substitute(body, ...elements))) as Bool;
      // Where the value of the element is all that the rule reads, the rule of each element is this one.
      const next = await ctx.simplify(ctx.substitute(holds, [index, index.add(1)]));
      if (next.eqIdentity(holds)) rules.push([whole, holds.or(none)]);
    }
    return rules.length ? { elements, rules } : undefined;
  }

  // A violation that mentions a fold without an invariant can hold only
  // because its accumulator is arbitrary.
  private foldHint(q: Query) {
    const { folds } = this.problem;
    if (!folds.size || q.kind === 'needed-integer') return '';
    const uses = (formula: Bool | undefined, symbol: string) =>
      formula?.sexpr().match(new RegExp('\\b' + symbol + '\\b', 'g'))?.length ?? 0;
    const name = [...folds].find(([symbol, { known }]) => uses(q.formula, symbol) > uses(known, symbol))?.[1].name;
    if (!name) return '';
    return `. Nothing is known about ${sourceNames(name)} until the reduce callback has an invariant`;
  }

  // The parameters whose value cannot matter to this violation. Every value
  // of a parameter satisfies its own domain, so the domain can become true. If
  // its symbol then no longer occurs, the violation holds for every value.
  // Arrays and collections are always shown.
  private async irrelevant(violation: Bool) {
    const { fn, domains, arrays, heap } = this.problem;
    const domainFree = domains.map((domain): [Bool, Bool] => [domain, this.ctx.Bool.val(true)]);
    const text = (await this.ctx.simplify(this.ctx.substitute(violation, ...domainFree))).sexpr();
    return fn.params.flatMap(({ name, sort, range }, i) =>
      isCollection(sort) ||
      sort === 'object' ||
      (heap && name.startsWith('alias.')) ||
      arrays.has(name) ||
      (range && range.min === range.max) ||
      new RegExp('\\bp' + i + '(?!\\d)').test(text)
        ? []
        : [name],
    );
  }

  private specialHint(special: Special, model: Model | undefined, clause: Query['clause']) {
    const nan = special === 'NaN or infinite';
    // Would the clause hold here with the other kind of equality?
    const swaps = (clause?.equalities ?? []).flatMap(({ op, left, right, test }): [Bool, Bool][] =>
      op === (nan ? '===' : 'is') ? [[test, fp.compare(nan ? 'is' : '===', left, right)!]] : [],
    );
    const other =
      model && swaps.length && this.ctx.isTrue(model.eval(this.ctx.substitute(clause!.test, ...swaps), true));
    const advice = nan
      ? other
        ? 'NaN === NaN is false, so compare with Object.is if NaN is intended, or require finite inputs'
        : 'Require finite inputs, for example with Number.isFinite, or handle these values'
      : other
        ? 'Compare with === if the sign of zero does not matter'
        : 'Exclude these inputs or handle them';
    return `This failure needs an input that is ${special}. ${advice}`;
  }

  async check(goals?: ProofGoal[], tape?: ProofTape): Promise<ProofDiagnostic | undefined> {
    const { problem } = this;
    const { fn, args } = problem;
    const { requireCertificates } = this.options;
    const assumptions: Assumption[] = [];
    const solver = new this.ctx.Solver();
    let retry: typeof solver | undefined;
    let witness: Model | undefined;
    const shapes = new Map<number, Shape>();
    try {
      const { queryResourceLimit: budget = resourceLimits.query, queryTimeoutMs: timeoutMs = defaultTimeoutMs } =
        this.options;
      limitSolver(solver, budget, timeoutMs);
      let goal = 0;
      const record = async (q: Query) => {
        if (q.coverage) {
          const { goal, path } = q.coverage;
          goal.status = 'proved';
          // The proof above already discharged the implication. Only call the branch unreachable if we can
          // independently rule out its guard. Unknown leaves the proved implication intact.
          const reach = new this.ctx.Solver();
          try {
            limitSolver(reach, budget, timeoutMs);
            reach.add(path);
            if ((await reach.check()) === 'unsat') goal.status = 'unreachable';
          } finally {
            reach.release();
          }
        }
        goals?.push({
          ...q.loc,
          ...(!q.expectSat && { support: await support(q.formula, assumptions, timeoutMs) }),
          violation: q.suggestion ?? q.message,
          ...(q.kind && { kind: q.kind }),
          result: q.expectSat ? 'sat' : 'unsat',
          method: requireCertificates && !q.expectSat ? 'checked-linear-certificate' : 'solver',
        });
      };
      for (const q of problem.queries) {
        if ('assume' in q) {
          solver.add(q.assume);
          if (requireCertificates || goals) assumptions.push(q);
          continue;
        }
        // Once a candidate falls, only other candidates matter in this round.
        if (problem.refuted.size && !q.candidate) continue;
        goal++;
        this.current = q;
        // A solver left by an earlier query has no model of this one.
        retry?.release();
        retry = undefined;
        if (tape?.replay) {
          const reason = tape.step(
            fn.loc.file,
            fn.name,
            goal,
            [...assumptions.map((a) => a.assume), q.formula],
            !!q.expectSat,
          );
          if (reason) return failure(q, reason + ' for ' + q.message);
          // Only feasibility still uses the solver during replay.
          if (!q.expectSat) continue;
        }
        // Which limit stopped an attempt. Time wins, because then a rerun can
        // end differently even if another attempt used up its resources.
        let limit: 'resources' | 'time' | undefined;
        const attempt = async <T extends string>(
          tactic: string,
          strategy: QueryTiming['strategy'],
          resourceLimit: number,
          run: () => Promise<T>,
          active = solver,
        ) => {
          const before = resourceCount(active);
          const start = sampleClock(performance);
          const outcome = await run();
          const resources = resourceDelta(before, resourceCount(active));
          if (outcome === 'unknown') {
            // Z3 gives the same reason for both limits.
            if (resources >= resourceLimit) limit ??= 'resources';
            else if (/^(?:interrupted|canceled)$/.test(active.reasonUnknown())) limit = 'time';
          }
          this.options.onQuery?.({
            ...q.loc,
            functionName: fn.name,
            goal,
            category: q.expectSat ? 'feasibility' : 'obligation',
            message: q.message,
            strategy,
            tactic,
            resourceLimit,
            resources,
            timeoutMs,
            elapsedMs: queryDuration(performance, start),
            outcome,
          });
          return outcome;
        };
        if (
          !requireCertificates &&
          !q.expectSat &&
          problem.hasExpensiveMath &&
          (await attempt('boolean-contradiction', 'boolean', resourceLimits.boolean, async () => {
            const formula = this.ctx.substitute(q.formula, ...problem.ratios) as Bool;
            // Only a quotient of integers depends on whether they are equal.
            const equalities = !formula.eqIdentity(q.formula);
            const found = await fp.booleanContradiction(formula, timeoutMs, undefined, undefined, equalities);
            return found ? 'unsat' : 'fallback';
          })) === 'unsat'
        ) {
          if (goals || q.coverage) await record(q);
          continue;
        }
        const search = async (
          tactic: string,
          facts: Bool[],
          resources: number,
          seed = 0,
          strategy: QueryTiming['strategy'] = 'retry',
        ) => {
          const other = new this.ctx.Solver();
          limitSolver(other, resources, timeoutMs);
          if (seed) other.set('random_seed', seed);
          other.add(...facts);
          const outcome = await attempt(tactic, strategy, resources, () => other.check(), other);
          if (outcome === 'sat') retry = other;
          else other.release();
          return outcome;
        };
        // A weaker formula can add models. Never retain its solver or use its model as a witness.
        const weaker = async (
          tactic: string,
          rest: Bool[] | undefined,
          strategy: 'boolean' | 'restated',
        ): Promise<Answer> => {
          if (!rest?.length) return 'unknown';
          const other = new rest[0]!.ctx.Solver();
          try {
            const most = Math.min(budget, resourceLimits.fresh);
            limitSolver(other, most, timeoutMs);
            other.add(...rest);
            const originalLimit = limit;
            const outcome = await attempt(tactic, strategy, most, () => other.check(), other);
            limit = originalLimit;
            return outcome === 'unsat' ? outcome : 'unknown';
          } finally {
            other.release();
          }
        };
        // A goal may not depend on float values, but they would still become bits.
        const apart = (facts: Bool[]) => weaker('without-floats', withoutFloats(this.ctx, facts), 'boolean');
        // Bit-blasting the rounded comparisons can use the whole limit even
        // when the unit bound suffices. Freeing them only adds models, so unsat
        // proves the goal and any other answer proves nothing. The same holds for the length of a text as a binary64.
        // The limits of loops are the same kind of term, but a model gives values that can be tried.
        const relax = async (limits: Limit[]): Promise<Answer> => {
          // The numeric branch of a Date argument can be expensive even if
          // this goal only uses its time. Only drop premises for an unsat check.
          let premises = [...solver.assertions()];
          if (problem.relaxFacts.length && !limits.length) {
            const named = unknownFloats(q.formula);
            premises = premises.filter((fact) => unknownFloats(fact).every((z) => named.some((x) => x.eqIdentity(z))));
          }
          const all = this.ctx.And(...premises, q.formula, ...problem.relaxFacts, ...limits.map(({ facts }) => facts));
          const tests = limits.flatMap(({ tests: each }) => each);
          // A guard can compare the integer projection while a bound compares the original float.
          // Restate both together before replacing the comparisons by their integer forms.
          const original =
            problem.hasGuardedIntegers && (limits.length || problem.relaxFacts.length)
              ? (restate(this.ctx, [all])?.formulas[0] ?? all)
              : all;
          const relaxed = this.ctx.substitute(original, ...problem.relaxed, ...forms(tests)) as Bool;
          if ((await apart([relaxed])) === 'unsat') return 'unsat';
          const unit = new this.ctx.Solver();
          try {
            const steps = problem.relaxFacts.length ? resourceLimits.quotient : resourceLimits.unit;
            limitSolver(unit, steps, timeoutMs);
            unit.add(relaxed);
            const outcome = await attempt('relaxed-bounds', 'boolean', steps, () => unit.check(), unit);
            if (outcome === 'unsat') return outcome;
            const model = outcome === 'sat' && limits.length && !tape ? modelOf(unit) : undefined;
            if (!model) return 'unknown';
            // The numbers in a calculated limit take the values of the model, and then one after the other is infinite.
            const inputs = unknownFloats(...limits.flatMap(({ x }) => (this.ctx.isConst(x) ? [] : x)));
            let found: Answer = 'unknown';
            for (const large of [undefined, ...inputs.slice(0, maxLarge)]) {
              if (found === 'sat') break;
              const { chosen, tests: known } = await valuesOf(limits, inputs, model, large);
              const same = chosen.map(([term, value]) => term.eq(value) as Bool);
              const facts = this.ctx.substitute(this.ctx.substitute(all, ...forms(known)), ...chosen) as Bool;
              found = await search(
                'check-bound-model',
                [facts, ...same, ...(problem.sets ? [problem.sets] : [])],
                resourceLimits.restricted,
              );
            }
            model.release();
            return found === 'sat' ? found : 'unknown';
          } finally {
            unit.release();
          }
        };
        let structured = false;
        const sample = async (random: boolean) => {
          if (problem.sets || tape || requireCertificates || q.kind !== 'postcondition' || q.expectSat) return false;
          const input = recordSample(fn, random);
          if (input) {
            // Keep the original terms and quantifiers. A sample can add
            // constraints to find a model, never remove premises or prove a goal.
            const facts = [...solver.assertions(), q.formula];
            const bind = (term: AnyTerm | Coll, value: number) => {
              if (term.sort === 'float64') facts.push(term.z.eq(this.ctx.Float.val(value, this.ctx.Float.sort64())));
              else if (term.sort === 'number' || term.sort === 'bigint') {
                facts.push(term.z.eq(value));
                if (term.negativeZero) facts.push(term.negativeZero.not());
              } else return false;
              return true;
            };
            for (const [i, { name }] of fn.params.entries()) {
              const values = input.arrays.get(name);
              if (values) {
                const column = problem.arrays.get(name);
                if (!column) return false;
                facts.push(column.length.eq(values.length));
                for (const [k, x] of values.entries()) if (!bind(column.read(this.ctx.Int.val(k)), x)) return false;
              } else if (!bind(args[i]!, input.scalars.get(name)!)) return false;
            }
            const originalLimit = limit;
            structured =
              (await search(random ? 'random-record-sample' : 'record-sample', facts, resourceLimits.sample)) === 'sat';
            limit = originalLimit;
            return structured;
          }
          // Try zero inputs and exact endpoint values before expanding a scaled
          // sine or cosine. Keep the equalities in the counterexample query.
          if (
            !random &&
            this.options.inverseTrigImplementation &&
            problem.hasExpensiveMath &&
            args.every((arg) => arg.sort === 'float64')
          ) {
            const ctx = this.ctx;
            const zero = ctx.Float.zero(ctx.Float.sort64());
            const inputs = args.map((arg): [Z3Expr, Z3Expr] => [arg.z, zero]);
            const calls: [Z3Expr, Z3Expr][] = [
              [fp.abstractMath(ctx, 'sin', [zero]).z, zero],
              [fp.abstractMath(ctx, 'cos', [zero]).z, ctx.Float.val(1, zero.sort)],
            ];
            const facts = [...solver.assertions(), q.formula].map(
              (f) => ctx.substitute(ctx.substitute(f, ...inputs), ...calls) as Bool,
            );
            facts.push(...[...inputs, ...calls].map(([a, b]) => a.eq(b) as Bool));
            if ((await search('trig-endpoints', facts, resourceLimits.sample)) === 'sat') return true;
          }
          const values = random ? undefined : numericSample(fn);
          const candidates = random ? boundedSamples(fn, q.loc, problem.functions) : values ? [values] : [];
          for (const { row, result } of candidates) {
            const facts = [...solver.assertions(), q.formula];
            const chosen: [Z3Expr, Z3Expr][] = [];
            const { Float, Int, Bool } = this.ctx;
            const bind = (arg: AnyTerm | Coll, value: string | boolean | number, parameter = false) => {
              const fix = (term: Z3Expr, literal: Z3Expr) => {
                if (parameter && this.ctx.isConst(term) && term.decl().kind() === Op.Z3_OP_UNINTERPRETED)
                  chosen.push([term, literal]);
                else facts.push(term.eq(literal) as Bool);
              };
              if (arg.sort === 'float64' && typeof value === 'number') fix(arg.z, Float.val(value, Float.sort64()));
              else if (arg.sort === 'number' && typeof value === 'number' && Number.isSafeInteger(value)) {
                fix(arg.z, Int.val(value));
                if (arg.negativeZero) fix(arg.negativeZero, Bool.val(Object.is(value, -0)));
                else if (Object.is(value, -0)) return false;
              } else if (arg.sort === 'boolean' && typeof value === 'boolean') fix(arg.z, Bool.val(value));
              else if (arg.sort === 'string' && typeof value === 'string') fix(arg.z, stringLiteral(this.ctx, value));
              else return false;
              return true;
            };
            // A loop or call can leave the result underspecified in the query.
            // Require the concrete result as well as the full candidate input.
            if (result !== undefined && (!q.result || !bind(q.result, result))) continue;
            const bound = args.every((arg, i) => {
              const value = row[i]!;
              if (!Array.isArray(value)) return bind(arg, value, true);
              const column = problem.arrays.get(fn.params[i]!.name);
              return (
                column && bind(arg, value.length, true) && value.every((item, k) => bind(column.read(Int.val(k)), item))
              );
            });
            if (!bound) continue;
            const violation = chosen.length
              ? [
                  ...facts.map((f) => this.ctx.substitute(f, ...chosen) as Bool),
                  ...chosen.map(([a, b]) => a.eq(b) as Bool),
                ]
              : facts;
            if (
              (await search(random ? 'random-numeric-sample' : 'numeric-sample', violation, resourceLimits.sample)) ===
              'sat'
            )
              return true;
          }
          return false;
        };
        // Test the operands of a value in place of the rounded value. The tests only add models, so unsat proves the
        // goal. The inputs of a model can show a violation of the original formula.
        const zeros = async (): Promise<Answer> => {
          const { tests, inputs } = problem.zeroTests;
          if (!tests.length || requireCertificates || q.expectSat) return 'unknown';
          const facts = [...solver.assertions(), q.formula];
          const relaxed = facts.map((fact) => this.ctx.substitute(fact, ...tests) as Bool);
          if (relaxed.at(-1)!.eqIdentity(q.formula)) return 'unknown';
          const operands = new this.ctx.Solver();
          try {
            limitSolver(operands, resourceLimits.fresh, timeoutMs);
            operands.add(...relaxed);
            const outcome = await attempt(
              'zero-operands',
              'boolean',
              resourceLimits.fresh,
              () => operands.check(),
              operands,
            );
            if (outcome !== 'sat' || tape) return outcome === 'unsat' ? outcome : 'unknown';
            const model = modelOf(operands);
            if (!model) return 'unknown';
            const chosen = inputs.map((z): [Z3Expr, Z3Expr] => [z, model.eval(z, true)]);
            model.release();
            const found = await search(
              'check-zero-model',
              [
                ...facts.map((fact) => this.ctx.substitute(fact, ...chosen) as Bool),
                ...chosen.map(([z, value]) => z.eq(value) as Bool),
                ...(problem.sets ? [problem.sets] : []),
              ],
              resourceLimits.fresh,
            );
            return found === 'sat' ? found : 'unknown';
          } finally {
            operands.release();
          }
        };
        // A quotient of integers next to a square root can be too expensive for a counterexample. Equal ones need no rounding.
        const equal = async () => {
          if (!problem.ratios.length || !problem.hasExpensiveMath || tape || requireCertificates || q.expectSat)
            return false;
          const chosen = args.flatMap((arg): [Z3Expr, Z3Expr][] =>
            arg.sort === 'number' && this.ctx.isConst(arg.z) ? [[arg.z, this.ctx.Int.val(1)]] : [],
          );
          if (!chosen.length) return false;
          const originalLimit = limit;
          const facts = [...solver.assertions(), q.formula].map((f) => this.ctx.substitute(f, ...chosen) as Bool);
          const found = await search(
            'equal-inputs',
            [...facts, ...chosen.map(([a, b]) => a.eq(b) as Bool)],
            resourceLimits.fresh,
          );
          limit = originalLimit;
          return found === 'sat';
        };
        // A position that a call or a sum calculates is an integer on the paths that matter. Without all that is said
        // about float64 values, only integers are left. That only adds models, so unsat proves the goal.
        const integers = async (): Promise<Answer> => {
          const { rounded } = problem;
          if (!rounded.length || requireCertificates || q.expectSat) return 'unknown';
          const goal = this.ctx.substitute(q.formula, ...rounded) as Bool;
          if (goal.eqIdentity(q.formula)) return 'unknown';
          const facts = [...solver.assertions()].map((fact) => this.ctx.substitute(fact, ...rounded) as Bool);
          const exact = new this.ctx.Solver();
          try {
            limitSolver(exact, resourceLimits.fresh, timeoutMs);
            exact.add(...[...facts, goal].flatMap(conjuncts).filter((fact) => !hasFloat(fact)));
            const outcome = await attempt(
              'integer-projection',
              'boolean',
              resourceLimits.fresh,
              () => exact.check(),
              exact,
            );
            return outcome === 'unsat' ? outcome : 'unknown';
          } finally {
            exact.release();
          }
        };
        // A query without a quick answer often has one in another form. A failed attempt says nothing about it.
        const restated = async (facts: Bool[]): Promise<Answer> => {
          const originalLimit = limit;
          const { ctx } = this;
          const most = Math.min(budget, resourceLimits.fresh);
          const rules = async (facts: Bool[]): Promise<Answer> => {
            const easier = restate(ctx, facts);
            const order = ordered(ctx, easier?.formulas ?? facts);
            if (order) {
              const found = await search('float-order', order.formulas, most, 0, 'restated');
              if (found !== 'sat') return found;
              const model = modelOf(retry!);
              retry!.release();
              retry = undefined;
              if (!model) return 'unknown';
              const chosen = order.places.map(([term, place]): [Z3Expr, Z3Expr] => [
                term,
                ctx.Float.val(valueAt((model.eval(place, true) as IntNum).value()), ctx.Float.sort64()),
              ]);
              model.release();
              const given = facts.map((fact) => ctx.substitute(fact, ...chosen) as Bool);
              const same = chosen.map(([term, value]) => term.eq(value) as Bool);
              return (await search('check-order-model', [...given, ...same], most, 0, 'restated')) === 'sat'
                ? 'sat'
                : 'unknown';
            }
            if (!easier) return 'unknown';
            const found = await search('restate-floats', easier.formulas, most, 0, 'restated');
            if (found !== 'sat' || !easier.safe.length) return found;
            retry!.release();
            retry = undefined;
            const safe = await search('safe-restatement', [...easier.formulas, ...easier.safe], most, 0, 'restated');
            return safe === 'sat' ? safe : 'unknown';
          };
          const all = async (): Promise<Answer> => {
            // Simple values can only show that something satisfies the query.
            const whole = ctx.And(...facts);
            let left: number = Math.min(budget, resourceLimits.values);
            for (const chosen of simpleValues(ctx, facts)) {
              if (left <= 0) break;
              const given = ctx.substitute(whole, ...chosen) as Bool;
              // Z3 sees at once that a precondition excludes these values, and the walk over all terms is slow.
              if (ctx.isFalse(await ctx.simplify(given))) continue;
              const known = restate(ctx, [given]) ?? { formulas: [given], safe: [] };
              const formula = (await ctx.simplify(ctx.And(...known.formulas, ...known.safe))) as Bool;
              if (ctx.isFalse(formula)) continue;
              const same = chosen.map(([term, value]) => term.eq(value) as Bool);
              const resources = Math.min(left, resourceLimits.value);
              if ((await search('simple-values', [formula, ...same], resources, 0, 'sample')) === 'sat') return 'sat';
              // An attempt without an answer took all its steps, and one with an answer few.
              left -= resources;
            }
            if (!q.expectSat && (await apart(facts)) === 'unsat') return 'unsat';
            const outcome = await rules(facts);
            if (outcome !== 'unknown') return outcome;
            // Constants can hide that a rule applies, but simpler formulas can also lose the form that a rule needs.
            const simple = (await ctx.simplify(whole)) as Bool;
            return rules([simple]);
          };
          const answer = await all();
          limit = originalLimit;
          return answer;
        };
        // Expanding a quotient in a trigonometric domain check can exhaust memory
        // even during the search for a simple input. Try the order proof first.
        if (
          !tape &&
          !q.expectSat &&
          !requireCertificates &&
          problem.hasExpensiveMath &&
          budget > resourceLimits.quick &&
          // An inverse call may leave its quotient only in the assumptions.
          (this.options.inverseTrigImplementation || q.formula.sexpr().includes('(fp.div ')) &&
          (await this.aside([...solver.assertions(), q.formula], (copies, ctx) =>
            weaker('trig-order', ordered(ctx, copies, true)?.formulas, 'restated'),
          )) === 'unsat'
        ) {
          if (goals || q.coverage) await record(q);
          continue;
        }
        const { eager, limits } = problem;
        let first = (await sample(false)) || (await equal()) ? 'sat' : await zeros();
        if (first === 'unknown') first = await integers();
        if (first === 'unknown' && (problem.relaxed.length || eager) && !requireCertificates && !q.expectSat)
          first = await relax(eager ? limits : []);
        if (first === 'unsat') {
          if (goals || q.coverage) await record(q);
          continue;
        }
        const expensive = (facts: Bool[]) =>
          rootInCall(facts) ||
          (problem.hasExpensiveMath && facts.some((f) => f.sexpr().includes('fp.roundToIntegral')));
        const earlier = [...solver.assertions()];
        // Saving assertions with push() can already expand a square root or rounding inside a call.
        // Add those assumptions inside the scope of the goal instead. This lets the
        // order proof and concrete samples run before the solver needs the circuit.
        const deferAssumptions =
          !tape && !q.expectSat && !q.library && !requireCertificates && problem.hasExpensiveMath && expensive(earlier);
        if (deferAssumptions) {
          solver.reset();
          limitSolver(solver, budget, timeoutMs);
        }
        solver.push();
        if (deferAssumptions) solver.add(...earlier);
        const popGoal = () => {
          solver.pop();
          if (deferAssumptions) solver.add(...earlier);
        };
        // Simplify repeated FP expressions before bit-blasting. Certificate
        // checking below always uses the original obligation.
        solver.add(
          this.options.simplifyGoals && !requireCertificates
            ? ((await this.ctx.simplify(q.formula)) as Bool)
            : q.formula,
        );
        // Finding one model is enough for a non-vacuity check. Try unit
        // inputs before bit-blasting products of many symbolic coordinates.
        // A float32 parameter also introduces a binary32 round-trip
        // constraint. Guarded float indices can also make finding a single
        // feasible value expensive because of the integer projection.
        // The same goes for a check that only finds a mistake in a contract.
        // Never carry the extra constraints into the guarantee checks.
        const mistake = q.library ?? q.optional;
        // The search is long for a rule of all elements, unless they are one value.
        const alike = q.expectSat && !tape ? await this.alike(problem) : undefined;
        const units =
          q.short ||
          problem.hasExpensiveMath ||
          mistake ||
          problem.hasGuardedIntegers ||
          fn.params.some((p) => p.sort === 'float32') ||
          args.filter((a) => a.sort === 'float64').length >= 4;
        // Without a value, no rule for it is left, such as one for the length of a string.
        const absent = [...args, ...problem.parsed].flatMap((term): [Z3Expr, Z3Expr][] =>
          term.sort === 'nullable'
            ? [[this.ctx.isFalse(term.null) ? term.undefined : term.null, this.ctx.Bool.val(true)]]
            : [],
        );
        if (!tape && q.expectSat && (units || alike || absent.length)) {
          const one = this.ctx.Float.val(1, this.ctx.Float.sort64());
          const premises = this.ctx.And(...solver.assertions());
          const values: [Z3Expr, Z3Expr][] = [];
          const texts = q.short ? args.flatMap((arg) => stringIn(arg) ?? []) : [];
          for (const arg of args) {
            if (arg.sort === 'float64') values.push(arg.integer ? [arg.integer.z, this.ctx.Int.val(1)] : [arg.z, one]);
            if (mistake && arg.sort === 'unknown') {
              const { z, whole } = timeOf(arg);
              const { number } = arg.views;
              if (whole) values.push([whole.valid, this.ctx.Bool.val(true)], [whole.z, this.ctx.Int.val(0)]);
              else values.push([z, one]);
              // It is slow to find the whole number of a float64, and the argument can still be the Date.
              if (number?.sort === 'float64')
                values.push([number.z, whole ? this.ctx.Float.NaN(this.ctx.Float.sort64()) : one]);
            }
          }
          // First with 1 for every float64 that the solver can choose, such as a result of Math.pow.
          const steps = mistake ? resourceLimits.mistake : resourceLimits.sample;
          const others = mistake ? unknownFloats(premises).filter((z) => !values.some(([x]) => x.eqIdentity(z))) : [];
          let found = false;
          // An empty string says at once what its parts are, but a precondition can exclude it.
          const attempts: [[Z3Expr, Z3Expr][], Bool[]][] = units
            ? [[values, texts.map(({ z }) => z.length().le(1))]]
            : [];
          if (texts.length) {
            const empty = texts.map(({ z }) => z.eq(this.ctx.String.val('')));
            attempts.unshift([values, empty]);
            // The text of any number is hard to find, so a value of more types is the string or the number 1.
            const mixed = args.flatMap((arg) => (arg.sort === 'unknown' ? arg : []));
            const ones = mixed.flatMap(({ views: { number } }): [Z3Expr, Z3Expr][] =>
              number?.sort === 'float64' ? [[number.z, one]] : [],
            );
            if (mixed.length) attempts.unshift([[...values, ...ones], empty]);
          }
          if (others.length) attempts.unshift([[...values, ...others.map((z): [Z3Expr, Z3Expr] => [z, one])], []]);
          // For optional Date feasibility queries, a component of zero
          // avoids solving the conversion of an unknown integer back to a
          // float. Keep the ordinary samples if preconditions exclude zero.
          if (q.optional && q.brief && args.some((arg) => arg.sort === 'float64')) {
            const zero = this.ctx.Float.zero(this.ctx.Float.sort64());
            attempts.unshift([values.map(([term, value]) => [term, value.eqIdentity(one) ? zero : value]), []]);
          }
          // A nullish guard can return before converting an unknown string's length to binary64.
          // Try undefined first, keeping the other samples for functions that require a value.
          if (q.optional && problem.queries.some((query) => 'lengthRead' in query)) {
            const missing = args.flatMap((arg): [Z3Expr, Z3Expr][] =>
              arg.sort === 'unknown' ? [[arg.tag, this.ctx.Int.val(tags.indexOf('undefined'))]] : [],
            );
            if (missing.length) attempts.unshift([[...values, ...missing], []]);
          }
          if (absent.length) attempts.push([absent, []]);
          if (alike) attempts.push([[], []]);
          // The solver can choose the value of an abstract function, and 1 spares it a rounded operation on that value.
          if (units && problem.hasExpensiveMath) {
            const applied = applications(this.ctx.substitute(premises, ...values)).map((z): [Z3Expr, Z3Expr] => [
              z,
              one,
            ]);
            if (applied.length) attempts.push([[...values, ...applied], []]);
          }
          for (const [given, extra] of attempts) {
            const chosen = [...given, ...(alike?.elements ?? [])];
            const sample = new this.ctx.Solver();
            try {
              limitSolver(sample, steps, timeoutMs);
              sample.add(
                this.ctx.substitute(premises, ...(alike?.rules ?? []), ...chosen) as Bool,
                ...extra,
                ...(problem.sets ? [problem.sets] : []),
              );
              for (const [term, value] of chosen) sample.add(term.eq(value));
              if ((await attempt('feasibility-sample', 'sample', steps, () => sample.check(), sample)) !== 'sat')
                continue;
              // As below, the answer alone is enough where only a mistake counts.
              const model = modelOf(sample);
              if (!model && !mistake) continue;
              witness?.release();
              witness = model;
              found = true;
              break;
            } finally {
              sample.release();
            }
          }
          if (found) {
            if (goals || q.coverage) await record(q);
            popGoal();
            continue;
          }
        }
        const guessed = this.houdini && !!q.candidate;
        // Rounded sums in a guess about such a loop can take all steps.
        const filled = guessed && (eager || q.candidate![1].filled?.has(q.candidate![0]));
        // If a length is not known to be short enough, another proof uses the limit, and no counterexample is needed.
        const brief = q.brief || q.kind === 'too-long';
        const allowed = Math.min(budget, filled ? resourceLimits.filled : brief ? resourceLimits.fresh : budget);
        if (allowed < budget) limitSolver(solver, allowed, timeoutMs);
        const texts = args.flatMap((arg) => stringIn(arg)?.z.length().eq(1) ?? []);
        const few = fn.params.flatMap(({ name }, i) =>
          problem.arrays.has(name) ? [(args[i] as IntegerTerm).z.le(3)] : [],
        );
        // The length of such a string is a constant, so nothing is hard about it.
        const short =
          first !== 'sat' && problem.relaxed.length && texts.length && !tape && !q.expectSat && !brief
            ? await search('short-text', [...solver.assertions(), ...texts], resourceLimits.restricted)
            : 'unknown';
        let status: Answer = first === 'sat' || short === 'sat' ? 'sat' : 'unknown';
        if (!tape && !q.expectSat && !brief)
          for (const chosen of problem.radixSamples) {
            if (status === 'sat') break;
            const originalLimit = limit;
            const known = [...solver.assertions()].map((fact) => this.ctx.substitute(fact, ...chosen) as Bool);
            const same = chosen.map(([term, value]) => term.eq(value) as Bool);
            if ((await search('radix-sample', [...known, ...same], resourceLimits.restricted)) === 'sat')
              status = 'sat';
            limit = originalLimit;
          }
        let translated = false;
        const facts = [...earlier, q.formula, ...(problem.sets ? [problem.sets] : [])];
        // Sums and remainders of the elements of an array of a known length can take all the steps, and few with the rules
        // for these elements written out.
        const elements = (): Promise<Answer> =>
          this.aside(facts, async (copies, ctx) => {
            const written = writtenOut(ctx, copies);
            if (!written) return 'unknown';
            const originalLimit = limit;
            const other = new ctx.Solver();
            try {
              const steps = Math.min(allowed, q.expectSat ? resourceLimits.sample : resourceLimits.fresh);
              limitSolver(other, steps, timeoutMs);
              other.add(...written.formulas);
              const outcome = await attempt('write-elements', 'restated', steps, () => other.check(), other);
              if (outcome !== 'sat') return outcome;
              const model = q.expectSat && modelOf(other);
              return model && (await satisfies(ctx, copies, written, model)) ? outcome : 'unknown';
            } finally {
              other.release();
              limit = originalLimit;
            }
          });
        let confirmed = false;
        const easier = allowed > resourceLimits.quick && !tape && !requireCertificates && useFloats(facts);
        const rounded = async (): Promise<Answer> =>
          q.expectSat
            ? 'unknown'
            : this.aside([...facts, ...problem.relaxFacts], async (copies, ctx) => {
                const order = await weaker(
                  'rounded-order',
                  ordered(ctx, copies.slice(0, facts.length), true)?.formulas,
                  'restated',
                );
                return order === 'unknown' ? weaker('rounding-bounds', approximate(ctx, copies), 'restated') : order;
              });
        // The circuit of a square root in a call can use all the memory, even in the first steps. So the easier forms come first.
        const early = easier && expensive(facts);
        if (status === 'unknown' && early) status = await rounded();
        if (status === 'unknown' && early) {
          status = await restated(facts);
          if (status === 'sat') first = 'sat';
        }
        if (status === 'unknown' && easier) {
          // What Z3 tries here must not lead a longer search astray, so this is not the solver of that search.
          const quick = new this.ctx.Solver();
          const originalLimit = limit;
          limitSolver(quick, resourceLimits.quick, timeoutMs);
          quick.add(...earlier);
          quick.push();
          quick.add(...[...solver.assertions()].slice(earlier.length));
          status = await attempt('quick-solver', 'solver', resourceLimits.quick, () => quick.check(), quick);
          limit = originalLimit;
          if (status === 'sat') retry = quick;
          else quick.release();
          if (status === 'unknown') {
            if (!early) {
              status = await restated(facts);
              // Most proofs about rounding end here.
              if (status === 'unknown') status = await rounded();
            }
            // The model satisfies the rules for sets too.
            if (status === 'sat') first = 'sat';
            // After push() Z3 solves incrementally, which is far slower for bits alone than one translation of the query.
            else if (status === 'unknown' && !problem.sets && onlyFloats(facts)) {
              translated = true;
              status = await search('float-bits', [...solver.assertions()], allowed);
            } else if (status === 'unknown' && !problem.sets && !q.expectSat) {
              const plain = withoutCalls(this.ctx, restate(this.ctx, facts)?.formulas ?? facts);
              const originalLimit = limit;
              const outcome = plain && (await search('without-calls', plain, resourceLimits.restricted, 0, 'restated'));
              limit = originalLimit;
              if (outcome === 'unsat') status = outcome;
              else if (outcome === 'sat') {
                retry!.release();
                retry = undefined;
              }
            }
          }
        }
        if (status === 'unknown') status = await attempt('main-solver', 'solver', allowed, () => solver.check());
        // The steps for earlier goals can lead the main solver astray. A new one finds the parts of a known string at once.
        const anew = allowed > resourceLimits.quick && !guessed && !brief && !translated && !eager;
        if (status === 'unknown' && anew && !tape && !requireCertificates) {
          status = await search('fresh-solver', facts, Math.min(allowed, resourceLimits.fresh));
          if (status === 'sat') first = 'sat';
        }
        // What the main solver learns from one goal helps it with the next. So it tries each goal first.
        const writable = !guessed && !q.library && !q.optional && !tape && !requireCertificates;
        if (status === 'unknown' && writable && hasKnownLength(facts, shapes)) {
          status = await elements();
          confirmed = status === 'sat';
          if (confirmed) first = 'sat';
        }
        // Most goals need nothing of this, and the solver takes two or three times as many steps with it.
        if (status !== 'unsat' && first !== 'sat' && problem.sets && !guessed && !requireCertificates) {
          solver.add(problem.sets);
          (retry as typeof solver | undefined)?.release();
          retry = undefined;
          if (status === 'sat') {
            const some = Math.min(allowed, resourceLimits.restricted);
            limitSolver(solver, some, timeoutMs);
            status = await attempt('quick-sets', 'solver', some, () => solver.check());
            limitSolver(solver, allowed, timeoutMs);
            // A few values are often enough to show that a claim is wrong.
            if (status === 'unknown')
              status =
                !q.expectSat && (await search('small-sets', [...solver.assertions(), ...few], some)) === 'sat'
                  ? 'sat'
                  : await attempt('full-sets', 'solver', allowed, () => solver.check());
          }
        }
        if (allowed < budget) limitSolver(solver, budget, timeoutMs);
        // A timeout shows no contradiction, and an unreachable call satisfies no contract.
        let skipped = !!(q.library ?? q.optional) && status === 'unknown';
        if (q.library && status === 'unsat') {
          popGoal();
          solver.push();
          solver.add(q.library);
          skipped = (await attempt('library-reachability', 'solver', budget, () => solver.check())) === 'unsat';
        }
        if (skipped) status = 'sat';
        else if (status === 'sat' && q.expectSat && !confirmed) {
          witness?.release();
          witness = modelOf(retry ?? solver);
          // The answer alone rules out a contradiction in a library contract.
          if (!witness && (q.library ?? q.optional)) skipped = true;
          else if (!witness) status = 'unknown';
        }
        if (guessed && status !== 'unsat') {
          problem.refuted.set(...q.candidate!);
          popGoal();
          continue;
        }
        // Without an answer, try a concrete violation at unit inputs or at the
        // precondition witness, then with every array parameter at most three
        // long: quantified array facts are much cheaper to model at small
        // lengths. Then try strings of one character. Keep the original query and
        // all assumptions, leaving alias choices symbolic. Restricted unsat proves
        // nothing. These small ones come first: a main solver that took all its
        // steps can hold 700 MB of the 1000 MB for Z3, and a larger retry that
        // needs the rest can crash it.
        if (status === 'unknown' && !q.expectSat && !eager && !requireCertificates && limits.length)
          status = await relax(limits);
        if (status === 'unknown' && !q.expectSat && !brief) {
          const all = [...solver.assertions()];
          const restrictions: Bool[][] = [];
          const alike = tape ? undefined : await this.alike(problem);
          if (alike) {
            const facts = all.map((fact) => this.ctx.substitute(fact, ...alike.rules, ...alike.elements) as Bool);
            const same = alike.elements.map(([cells, value]) => cells.eq(value) as Bool);
            if ((await search('uniform-arrays', [...facts, ...same], resourceLimits.restricted)) === 'sat')
              status = 'sat';
          }
          const fresh = Math.min(budget, resourceLimits.fresh);
          const nan = this.ctx.Float.NaN(this.ctx.Float.sort64());
          const withValues = (chosen: [Z3Expr, Z3Expr][]) => [
            ...all.map((fact) => this.ctx.substitute(fact, ...chosen) as Bool),
            ...chosen.map(([term, value]) => term.eq(value) as Bool),
          ];
          // For an argument of several types, NaN is the simplest number.
          const mixed = args.flatMap((arg): [Z3Expr, Z3Expr][] =>
            arg.sort === 'unknown' && arg.views.number?.sort === 'float64'
              ? [
                  [arg.tag, this.ctx.Int.val(tags.indexOf('number'))],
                  [arg.views.number.z, nan],
                ]
              : [],
          );
          // A violation can need one of the values.
          const allButOne = absent.length > 1 && absent.length < 5 ? absent.map((_, i) => absent.toSpliced(i, 1)) : [];
          for (const chosen of [absent, ...allButOne, mixed])
            if (
              status === 'unknown' &&
              chosen.length &&
              (await search('missing-values', withValues(chosen), fresh)) === 'sat'
            )
              status = 'sat';
          // A unit input cannot enter a branch guarded by a strict
          // fraction, and equal inputs can hide a difference. Try distinct
          // signed powers of two, keeping the original argument equalities.
          if (status === 'unknown' && args.length > 1) {
            const dyadic = args.flatMap((arg, i): [Z3Expr, Z3Expr][] =>
              arg.sort === 'float64' && this.ctx.isConst(arg.z)
                ? [[arg.z, this.ctx.Float.val(-((-0.5) ** i), this.ctx.Float.sort64())]]
                : [],
            );
            if (dyadic.length > 1 && (await search('dyadic-inputs', withValues(dyadic), fresh)) === 'sat')
              status = 'sat';
          }
          const floating = args.some((arg) => arg.sort === 'float64');
          if (floating) {
            const one = this.ctx.Float.val(1, this.ctx.Float.sort64());
            for (const sample of witness ? [undefined, witness] : [undefined])
              restrictions.push(
                args.flatMap((arg) =>
                  arg.sort === 'float64' ? [arg.z.eq(sample ? sample.eval(arg.z, true) : one)] : [],
                ),
              );
          }
          if (few.length) restrictions.push(few);
          if (texts.length) restrictions.push(texts);
          for (const facts of status === 'sat' ? [] : restrictions) {
            if ((await search('restricted-inputs', [...all, ...facts], resourceLimits.restricted)) !== 'sat') continue;
            status = 'sat';
            break;
          }
          // Z3 turns a fact about a float64 into bits, which can take all the steps even if the goal does not depend on
          // it. So try without the facts about those that the goal does not name. Only unsat proves something there. For
          // a violation, all facts have to hold, and NaN is the simplest value for a fact about a cut to a whole number.
          // A new term here, such as a conjunction, can change which way Z3 goes in the last retry.
          const named = unknownFloats(q.formula);
          const others = unknownFloats(...all).filter((z) => !named.some((x) => x.eqIdentity(z)));
          if (status === 'unknown' && others.length) {
            const about = (fact: Bool) => !unknownFloats(fact).some((z) => others.some((x) => x.eqIdentity(z)));
            const few = all.filter(about);
            // Most proofs take few steps, but some choices of Z3 lead to many. So a second start helps more than a higher limit.
            for (const seed of [0, 1])
              if (status === 'unknown') status = await search('relevant-floats', few, fresh, seed);
            if (status === 'sat') {
              retry!.release();
              retry = undefined;
              status = await search('nan-witness', withValues(others.map((z): [Z3Expr, Z3Expr] => [z, nan])), fresh);
              if (status === 'unsat') status = 'unknown';
            }
          }
          // Finally retry without restrictions: after push() Z3 solves incrementally, which can be far slower than
          // bit-blasting the query once. Only this retry and the one with fewer facts can prove the goal.
          if (status === 'unknown' && !translated)
            status = await search('unrestricted-retry', all, floating ? Math.min(budget, resourceLimits.retry) : fresh);
          // An empty string says at once what each operation on it gives. This is last, as its terms could change the
          // retries above. It can only find a violation.
          const empty = args.flatMap((arg) => stringIn(arg)?.z.eq(this.ctx.String.val('')) ?? []);
          if (status === 'unknown' && empty.length && (await search('empty-text', [...all, ...empty], fresh)) === 'sat')
            status = 'sat';
          // The same goes for elements that are not all equal: 1, 2 and 1 again.
          const elements = problem.free.flatMap(([i, sort]): [Z3Expr, Z3Expr][] => {
            if (elementSort(sort) !== 'float64' || !problem.arrays.has(fn.params[Number(i)]?.name ?? '')) return [];
            const double = this.ctx.Float.sort64();
            const [position, one, two] = [
              this.ctx.Int.sort(),
              this.ctx.Float.val(1, double),
              this.ctx.Float.val(2, double),
            ];
            return [
              [this.ctx.Array.const('cells' + i, position, double), this.ctx.Array.K(position, one).store(1, two)],
            ];
          });
          if (status === 'unknown' && elements.length)
            if ((await search('alternating-elements', [...withValues(elements), ...few], fresh)) === 'sat')
              status = 'sat';
        }
        const sampled = status === 'unknown' && (await sample(true));
        if (sampled) status = 'sat';
        let found = status === 'sat' && !q.expectSat ? modelOf(retry ?? solver) : undefined;
        const vague = problem.vague.length ? this.ctx.Or(...problem.vague) : undefined;
        const impossible = !!found && !!vague && !this.ctx.isFalse(found.eval(vague, true));
        if (impossible) {
          found!.release();
          retry?.release();
          retry = undefined;
          // Another model can still show a failure that happens. Short arrays are easier to find.
          const real = [...solver.assertions(), vague!.not()];
          const steps = Math.min(budget, resourceLimits.restricted);
          status = few.length ? await search('short-real-model', [...real, ...few], steps) : 'unknown';
          if (status !== 'sat') status = await search('real-model', real, steps);
          if (status === 'unsat') status = 'unknown';
          found = status === 'sat' ? modelOf(retry ?? solver) : undefined;
        }
        // The model can give a built-in a result that this engine does not. Ask for another one, with the right results.
        const known: Bool[] = [];
        for (let round = 0; found; round++) {
          const right = hostFacts(this.ctx, problem.hosted, found);
          if (!right.length) break;
          found.release();
          found = undefined;
          retry?.release();
          retry = undefined;
          known.push(...right.map((call) => call.is.implies(call.right)));
          const real = [...solver.assertions(), ...known, ...(vague ? [vague.not()] : [])];
          // The same inputs often show a failure with the right results too, and so do inputs that have the same results.
          // The solver finds that in few steps.
          const same = right.flatMap((call) => [call.is, call.right]);
          const other = right.map((call) => call.other ?? call.is.and(call.right));
          const steps = Math.min(budget, resourceLimits.fresh);
          for (const facts of round < 8 ? [same, other, []] : [])
            if (!found && (await search('host-values', [...facts, ...real], steps)) === 'sat') found = modelOf(retry!);
        }
        if (status === 'unknown' || (status === 'sat' && !q.expectSat && !found)) {
          // A rerun does not help code that needs an integer.
          const advice =
            q.kind === 'needed-integer'
              ? ''
              : impossible
                ? '. The solver only found a state that may be impossible, because it knows little about rows with this stride. If the stride is a whole number, declare it as int'
                : limit === 'resources'
                  ? '. The solver reached its resource limit, so the same run gives the same answer. Tighter bounds may help'
                  : limit === 'time'
                    ? '. The solver used its processor time before its resource limit. Tighter bounds may help'
                    : '. The solver gave up. Tighter bounds may help';
          const hint = q.hint ?? (limit === 'resources' ? suggestWhole(fn) : undefined);
          return { ...failure(q, inconclusive(q) + advice), ...(hint && { hint }) };
        }
        if (found) {
          // A method can have other names with a number, such as `this.elements.1`.
          const pairs = [...(fn.records ?? []), ...(fn.object ? [fn.object] : [])].some((r) => holdsPair(r.sort));
          const written = (name: string) => (pairs ? withIndexes(name) : name);
          const inSource = ({ cells, witness, counterexample, ...rest }: ReturnType<typeof describe>) => {
            const model = Object.fromEntries(
              Object.entries(counterexample).map(([name, value]) => [written(name), value]),
            );
            if (cells.size) replayArrays.set(model, cells);
            if (witness) replayWitnesses.set(model, witness);
            // Only synthetic alias flags can mean two object parameters are identical.
            // A real field may also have a name such as alias.a.b.
            if (
              !q.hint &&
              q.kind === 'postcondition' &&
              problem.firstAlias !== undefined &&
              !fn.params.some((p) => p.name === 'this' || p.name === 'alias')
            ) {
              for (const { name } of fn.params.slice(problem.firstAlias)) {
                if (counterexample[name] !== 'true') continue;
                const parts = name.split('.');
                if (parts.length !== 3) continue;
                const [, a, b] = parts;
                if (![a, b].every((id) => fn.params.some((p) => p.name === id && p.sort === 'object'))) continue;
                return {
                  ...rest,
                  counterexample: model,
                  hint: `The model uses the same object for ${a} and ${b}. Handle that case, or write @requires !Object.is(${a}, ${b}) if callers always pass distinct objects`,
                };
              }
            }
            return { ...rest, counterexample: model };
          };
          const describe = (model: Model) => {
            const complete = new Map<string, readonly string[]>();
            // Objects are different unless a line says otherwise.
            const distinct = (i: number) =>
              problem.firstAlias !== undefined &&
              i >= problem.firstAlias &&
              !this.ctx.isTrue(model.eval((args[i] as Term).z as Bool, true));
            const counterexample = Object.fromEntries(
              fn.params.flatMap(({ name, sort, range, set }, i) =>
                sort === 'object' || (range && range.min === range.max) || distinct(i)
                  ? []
                  : [
                      [
                        problem.arrays.has(name)
                          ? shownArray(name) +
                            (set || fn.records?.some((r) => r.map && r.name === arrayName(name)) ? '.size' : '.length')
                          : isCollection(sort)
                            ? name + '.size'
                            : name,
                        display(this.ctx, model, args[i]!),
                      ],
                    ],
              ),
            );
            for (const [i, { name, nullable }] of fn.params.entries())
              if (nullable && this.ctx.isTrue(model.eval(problem.heap!.isNull(args[i] as ObjectTerm), true))) {
                for (const key of Object.keys(counterexample))
                  if (key.replace('alias.', '').split('.').includes(name)) delete counterexample[key];
                counterexample[name] = nullable;
              }
            // A field that the object does not have.
            for (const { name, when } of fn.params)
              if (when && (!(when.tag in counterexample) || !shows(when, counterexample[when.tag]!)))
                delete counterexample[name];
            // A length can be any value, even for a function. Follow the terms so a local alias
            // still shows the input name, and stop before reads after the failure.
            const names = new Map(args.map((arg, i) => [arg, fn.params[i]!.name]));
            for (const earlier of problem.queries) {
              if (earlier === q) break;
              if (!('lengthRead' in earlier) || !earlier.lengthRead) continue;
              const { value, length, path } = earlier.lengthRead;
              const name = names.get(value);
              if (!name || !Object.hasOwn(counterexample, name) || !this.ctx.isTrue(model.eval(path, true))) continue;
              const key = name + '.length';
              names.set(length, key);
              counterexample[key] = display(this.ctx, model, length);
            }
            // An array that is missing has no elements. One that is there shows them, so it needs no other line.
            const without = new Set<string>();
            for (const { name, sort, when } of fn.params) {
              const array = arrayName(name);
              const nil = isArray(sort) ? counterexample[presenceOf(array)] : undefined;
              // Another value of a union with an array is shown under the name of the parameter already.
              const other = when?.sort === 'unknown' && !!nil && !shows(when, nil);
              if (nil === 'null' || nil === 'undefined' || other) without.add(array);
            }
            for (const array of without) {
              const name = shownArray(array);
              counterexample[name] = counterexample[presenceOf(array)]!;
              delete counterexample[name + '.length'];
              delete counterexample[name + '.size'];
            }
            for (const { name } of fn.params) if (name === presenceOf(sourceNames(name))) delete counterexample[name];
            for (const { name, object } of fn.params)
              if (object && /^(?:true|false)$/.test(counterexample[name]!)) counterexample[name] = '{…}';
            const records = new Map<string, Fields[]>();
            const objects: { at: string; id: string; fields: Fields }[] = [];
            for (const [array, name] of problem.inputs) {
              if (without.has(arrayName(name))) continue;
              const length = Number(display(this.ctx, model, { sort: 'number', z: array.length }));
              const cell = (k: number) => display(this.ctx, model, array.read(this.ctx.Int.val(k)));
              // Long arrays list only the cells read on the failing path. A quantifier in the path, such as the range
              // of uint8 elements, can stay open in the model, so only a path that is false counts as another one.
              const cells = new Set<number>(length <= CELLS ? Array(length).keys() : []);
              for (const read of length <= CELLS ? [] : problem.reads) {
                if (read.array !== array || this.ctx.isFalse(model.eval(read.path, true))) continue;
                const k = Number(display(this.ctx, model, { sort: 'number', z: read.index }));
                if (Number.isInteger(k) && k >= 0 && k < length) cells.add(k);
              }
              if (name === identities(arrayName(name))) {
                if (!problem.touched.has(name)) continue;
                const fields = [...problem.inputs].filter(([, other]) => other.startsWith(arrayName(name) + '[].'));
                for (const k of cells)
                  objects.push({
                    at: elementName(name, String(k)),
                    id: cell(k),
                    fields: new Map(
                      fields.map(([from, own]) => [
                        own.split('[]')[1]!,
                        display(this.ctx, model, from.read(this.ctx.Int.val(k))),
                      ]),
                    ),
                  });
                continue;
              }
              if (length <= CELLS) {
                const values = [...cells].map(cell);
                const [own, path] = name.split('[].') as [string, string?];
                const root = shownArray(own);
                // Each field of an array of records is an array of its own.
                if (path && !records.has(root))
                  records.set(
                    root,
                    values.map((): Fields => new Map()),
                  );
                // An element has no value for a field that its tag excludes.
                const input = path ? fn.params.find((p) => p.name === name) : undefined;
                const has = (when: When | undefined, k: number): boolean => {
                  const tagged = when && [...problem.inputs].find(([, other]) => other === when.tag)?.[0];
                  if (!tagged) return true;
                  const outer = fn.params.find((p) => p.name === when.tag)!.when;
                  return has(outer, k) && shows(when, display(this.ctx, model, tagged.read(this.ctx.Int.val(k))));
                };
                // An object that is there shows its fields.
                const there = (value: string) => !!input?.object && /^(?:true|false)$/.test(value);
                if (path)
                  records.get(root)!.forEach((fields, k) => {
                    if (has(input?.when, k) && !there(values[k]!)) setField(fields, path.split('.'), values[k]!);
                  });
                if (!path) complete.set(written(root), values);
                counterexample[root] = '[' + (path ? records.get(root)!.map(showFields) : values).join(', ') + ']';
                continue;
              }
              for (const k of [...cells].toSorted((a, b) => a - b).slice(0, CELLS))
                counterexample[elementName(unionOf(name) ?? name, String(k))] = cell(k);
              if (cells.size > CELLS) counterexample[elementName(unionOf(name) ?? name, '…')] = '…';
            }
            // Elements are different objects unless a line says otherwise.
            type Element = (typeof objects)[number];
            const same = (a: Element, b: Element) =>
              a.id === b.id && [...a.fields].every(([field, value]) => (b.fields.get(field) ?? value) === value);
            for (const [i, one] of objects.entries()) {
              const other = objects.slice(0, i).find((o) => same(o, one));
              if (other) counterexample[`${other.at} === ${one.at}`] = 'true';
            }
            // Of elements with different types, the first can be equal to the second and the second to the third, but
            // the first not to the third. No objects are like that.
            const impossible = objects.some((b) => {
              const equal = objects.filter((o) => same(o, b));
              return equal.some((a) => equal.some((c) => !same(a, c)));
            });
            for (const [key, value] of q.state ?? [])
              counterexample[sourceNames(key)] = display(this.ctx, model, value);
            const whole = fn.object?.nil && q.result ? display(this.ctx, model, q.result) : undefined;
            // What can be a scalar has the kind before the number of the object.
            const none =
              whole === 'null' ||
              whole === 'undefined' ||
              (fn.object?.nil === 'unknown' && !/^(object|function)/.test(whole!));
            q.fields?.forEach((value, i) => {
              const field = fn.fields![i];
              if (field.payload && counterexample['$result.ok'] === 'false') return;
              // Without an object, its fields have no values.
              if (none) return;
              const shown = display(this.ctx, model, value);
              // Whether there is an array. Another result has no name for it.
              if (fn.missing) {
                if (!/^(?:true|false)$/.test(shown)) counterexample.$result = shown;
              } else counterexample['$result.' + field.name] = shown;
            });
            // Identities say which object a method returns.
            if (q.result && q.result.sort !== 'object') {
              let key = '$result';
              while (Object.hasOwn(counterexample, key)) key = '$' + key;
              counterexample[key] = !fn.object || none ? display(this.ctx, model, q.result) : '{…}';
            }
            for (const { dateSetter, literalArguments, loc, interrupted } of problem.guardedCalls) {
              if (!this.ctx.isTrue(model.eval(interrupted, false))) continue;
              let key = '$throw';
              while (Object.hasOwn(counterexample, key)) key = '$' + key;
              const reason = literalArguments
                ? 'if the stack is full'
                : 'while evaluating an argument or if the stack is full';
              counterexample[key] =
                `${dateSetter} at line ${loc.line} may throw ${reason}. On this path the Date keeps its previous time`;
            }
            // Inputs are concrete only when every array is a fully printed parameter.
            const partial = [...problem.arrays.values()].some(
              (array) =>
                !problem.inputs.has(array) || !Object.hasOwn(counterexample, shownArray(problem.inputs.get(array)!)),
            );
            const abstract = problem.hasFreshSymbols || partial || impossible || fn.params.some((p) => p.range);
            const witness =
              this.options.captureReplay && problem.inputs.size
                ? captureInputs(this.ctx, model, problem, CELLS)
                : undefined;
            return { cells: complete, witness, counterexample, ...(abstract ? { abstract: true } : {}) };
          };
          let shown: ReturnType<typeof describe>;
          try {
            shown = describe(found);
          } finally {
            found.release();
          }
          const simplify = async () => {
            const facts = problem.queries
              .slice(0, problem.queries.indexOf(q))
              .flatMap((earlier) => ('assume' in earlier ? [earlier.assume] : []));
            if (problem.sets) facts.push(problem.sets);
            if (vague) facts.push(vague.not());
            facts.push(...known);
            const violation = this.ctx.And(q.formula, ...facts);
            const simplified = (await this.ctx.simplify(violation)) as Bool;
            // Extra facts only choose which violation to show.
            let left: number = resourceLimits.simplest;
            const deadline = performance.now() + Math.min(timeoutMs, simplerTimeoutMs);
            const arrays = [...problem.inputs];
            const short = arrays.every(([, name]) => Object.hasOwn(shown.counterexample, shownArray(name)));
            const long = (m: Model) => arrays.some(([array]) => !this.ctx.isTrue(m.eval(array.length.le(CELLS), true)));
            const irrelevant = await this.irrelevant(violation);
            const { model, special } = await simplestModel(
              fn.params.flatMap(({ name }, i): [FP, number][] => {
                const arg = args[i]!;
                return arg.sort === 'float64' && !irrelevant.includes(name)
                  ? [[arg.z, Number(shown.counterexample[name])]]
                  : [];
              }),
              async (preferences) => {
                const time = Math.floor(deadline - performance.now());
                if (left <= 0 || time <= 0) return { outcome: 'unknown' };
                const simpler = new this.ctx.Solver();
                try {
                  const resources = Math.min(left, resourceLimits.simpler);
                  limitSolver(simpler, resources, time);
                  simpler.add(simplified, ...preferences);
                  const before = resourceCount(simpler);
                  const outcome = await attempt(
                    'simplify-model',
                    'simplify',
                    resources,
                    () => simpler.check(),
                    simpler,
                  );
                  left -= resourceDelta(before, resourceCount(simpler));
                  const candidate = outcome === 'sat' ? modelOf(simpler) : undefined;
                  // An array too long to print would make a concrete violation abstract.
                  const right = !candidate || !hostFacts(this.ctx, problem.hosted, candidate).length;
                  if (!candidate || (right && (!short || !long(candidate)))) return { outcome, model: candidate };
                  candidate.release();
                  return { outcome: 'unknown' };
                } finally {
                  simpler.release();
                }
              },
            );
            try {
              return {
                ...inSource(model ? describe(model) : shown),
                ...(irrelevant.length ? { irrelevant: irrelevant.map(written) } : {}),
                ...(special && !q.hint ? { hint: this.specialHint(special, model, q.clause) } : {}),
              };
            } finally {
              model?.release();
            }
          };
          if (sampled || structured)
            return {
              ...failure(q, q.message),
              ...inSource(shown),
              hint:
                (structured ? 'Found by record sampling with seed ' : 'Found by numeric sampling with seed ') +
                sampleSeed,
            };
          this.simplify = simplify;
          return { ...failure(q, q.message + this.foldHint(q)), ...inSource(shown) };
        }
        if (status === 'unsat' && q.expectSat) return failure(q, q.message);
        if (tape && !tape.replay) {
          const reason = tape.step(
            fn.loc.file,
            fn.name,
            goal,
            [...assumptions.map((a) => a.assume), q.formula],
            !!q.expectSat,
          );
          if (reason) return failure(q, reason + ' for ' + q.message);
        }
        if (
          !tape &&
          requireCertificates &&
          status === 'unsat' &&
          !certifyUnsat([...assumptions.map((a) => a.assume), q.formula])
        )
          return failure(
            q,
            `The solver rules out "${q.message}", but this proof has no certificate that the independent checker can check`,
          );
        if ((goals || q.coverage) && !skipped) await record(q);
        popGoal();
      }
    } finally {
      witness?.release();
      retry?.release();
      solver.release();
    }
  }
}
