import { termsOf } from './restate.js';
/* oxlint-disable eslint/no-param-reassign -- path conditions are narrowed in place throughout the engine */
import {
  Answering,
  failure,
  inconclusive,
  type Equality,
  type Loop,
  type Problem,
  type ProofGoal,
  type Query,
  type Simpler,
} from './answer.js';
import { callGroups } from './call-groups.js';
import type { Assumption } from './premises.js';
import type { ProofPass, Proof, Wider } from './incremental.js';
import { LoopLimits } from './loop-limits.js';
import { contractStrength, reviewFunction, type ContractSummary, type Review } from './review.js';
import * as fp from './float64.js';
import type { IntegerTerm } from './float64.js';
import {
  arithmeticWord,
  consecutiveWords,
  compareWords,
  complement,
  equalsSource,
  fromBits,
  operate,
  selectWord,
  toFloat,
  toWord,
  word,
  type Word,
} from './int32.js';
import {
  anyValue,
  unknownOf,
  bool,
  hasTag,
  lifted,
  minusZero,
  reference,
  safe,
  difference,
  slicePosition,
  stringIn,
  stringLiteral,
  classTest,
  isDate,
  tags,
  elementOf,
  lengthOf,
  timeOf,
  type AnyTerm,
  type Apart,
  type NullableTerm,
  type ObjectTerm,
  type Place,
  type Term,
  type UnknownTerm,
} from './terms.js';
import {
  filtered,
  sorted,
  firstMatch,
  freshArray,
  freshCells,
  maxLength,
  unlessMissing,
  view,
  write,
  type ArrayValue,
  type Cells,
  type Nils,
} from './arrays.js';
import {
  distinct,
  emptied,
  freshCollection,
  has,
  inserted,
  keyOf,
  ordered,
  positionOf,
  removed,
  valueAt,
  type Coll,
} from './collections.js';
import { resultArrays } from './shapes.js';
import { validate } from './validate.js';
import { conversions, converts, functionEffect, type Conversions } from './conversions.js';
import type { ClauseGoal, EngineSettings } from './settings.js';
import { decode } from './bytes.js';
import type { ProofTape } from './certificates.js';
import {
  arrayName,
  arrayOf,
  byPlace,
  withLoopLines,
  children,
  collectionParts,
  declaredName,
  needsProof,
  numberOnly,
  testFirst,
  textOnly,
  displayName,
  elementSort,
  expressions,
  failed,
  fieldsRead,
  isArray,
  isCollection,
  isConversion,
  isGeneric,
  isHidden,
  isViewCells,
  isMixed,
  isNullable,
  nullable,
  numberFormats,
  sortParts,
  sourceNames,
  withIndexes,
  statements,
  resultField,
  errorChecks,
} from './ir.js';
import type {
  ArraySort,
  Expr,
  ExternalCall,
  Fn,
  Guard,
  HeapField,
  Location,
  Mixed,
  Nullable,
  ProofDiagnostic,
  ProofReport,
  Scalar,
  Sort,
  Stmt,
} from './ir.js';
import {
  init,
  Z3_decl_kind as Op,
  Z3_error_code,
  type Z3_context,
  type Context,
  type Expr as Z3Expr,
  type Bool,
  type Arith,
  type BitVec,
  type FP,
  type Seq,
  type SMTArray,
  type AnyExpr,
  type AnySort,
  type AstVector,
  type Z3_ast_vector,
} from 'z3-solver';
import { exactMatch, matchBounds, parseRegex, regexTerm } from './regex.js';
import {
  casedTest,
  componentTerm,
  literalPattern,
  matchTest,
  replacedLengths,
  type Cased,
} from './string-functions.js';
import {
  comparedUnit,
  constant as constantText,
  decimal,
  decimalLength,
  digitSet,
  exactReplacement,
  joinedText,
  matchLengths,
  matchTexts,
  splitParts,
  stringOperation,
  type StringTerm,
} from './strings.js';
import {
  dayOf,
  madeFrom,
  sameDay,
  setCalendar,
  setClock,
  field,
  inRange,
  isCivil,
  maxArgument,
  maxField,
  maxOffset,
  maxTime,
  parts,
  setters,
  timeOfParts,
  utcLiteral,
  values,
  type Civil,
} from './dates.js';
import { Heap, type FieldMap, type FieldValue, type Moment } from './heap.js';
import { numericRefinement } from './numeric-refinement.js';
import { watch } from './solver-limits.js';
import {
  admitted,
  instantiate,
  isValue,
  NullableElements,
  parameterOf,
  recordFields,
  special,
  strictlyEqual,
} from './generics.js';
import type { GenericTerm } from './generics.js';

let context: Promise<Context> | undefined;
let release: (() => Promise<void>) | undefined;
/** Make and delete a context in the module of {@link context}. */
let make: () => Context;
let remove: (ctx: Context) => void;
let copy: (facts: Bool[], target: Context) => Bool[];
/** The context of the last check. A failure can still be simplified in it. */
let current: Context | undefined;
export function getContext() {
  // Emscripten prints what is thrown below as well.
  // oxlint-disable-next-line typescript/unbound-method -- the z3 binding's functions do not use `this`
  return (context ??= init({ printErr: () => {} }).then(({ Context, setParam, Z3, em }) => {
    release = () => releaseHeap(em);
    // Handles free their objects when JavaScript collects them. Term ids then
    // depend on when that happens, and with them the search and its resource
    // count. It can also happen after the context is gone. So only `release()`
    // of a solver or a model frees anything, and the rest goes with the context.
    const { del_context: deleteContext } = Z3;
    let releasing = false;
    // Z3 allocates while it frees a solver. Above its memory limit that aborts
    // the module, and the abort would replace the error that says why the check
    // ended. The module is discarded after this error, so free nothing.
    let exhausted = false;
    const { get_error_code: errorCode } = Z3;
    Z3.get_error_code = (c) => {
      const code = errorCode(c);
      if (code === Z3_error_code.Z3_MEMOUT_FAIL) exhausted = true;
      return code;
    };
    const frees = Z3 as unknown as Record<string, (...args: unknown[]) => void>;
    for (const [name, free] of Object.entries(frees))
      if (/dec_ref$|^del_context$/.test(name))
        frees[name] = (...args) => {
          if (releasing) free(...args);
        };
    make = () => {
      const ctx = new Context('main');
      for (const { prototype } of [ctx.Solver, ctx.Model]) {
        const { release: free } = prototype;
        prototype.release = function () {
          if (exhausted) return;
          releasing = true;
          try {
            free.call(this);
          } finally {
            releasing = false;
          }
        };
      }
      return ctx;
    };
    remove = (ctx) => deleteContext(ctx.ptr);
    copy = (facts, target) => {
      if (!facts.length) return [];
      const { ctx } = facts[0]!;
      const vector = new ctx.AstVector<Bool>();
      for (const fact of facts) vector.push(fact);
      const Copied = target.AstVector as unknown as new (ptr: Z3_ast_vector) => AstVector<'main', Bool>;
      return [...new Copied(Z3.ast_vector_translate(ctx.ptr, vector.ptr, target.ptr))];
    };
    // Restrict the string alphabet to 0..0xFFFF before creating the context.
    // Each SMT character is then exactly one UTF-16 code unit, so length,
    // indexing and lexicographic order agree with JavaScript, lone surrogates
    // included. Every string term, fresh or derived, has this invariant.
    setParam('encoding', 'bmp');
    // The WASM heap stops at 2 GB, and hitting that crashes Z3. Below this limit
    // in MB, Z3 gives up on the call with an error, and solveAlone reports the
    // function as inconclusive. The rest is room for the copy when a large
    // vector grows. The largest proof in the test suite takes 650 MB.
    setParam('memory_max_size', 1000);
    // The bindings ignore an error in these calls, and the next call clears it.
    // A lost pop would keep an old goal among the premises of the next one.
    const check = (c: Z3_context, only?: Z3_error_code) => {
      const code = Z3.get_error_code(c);
      if (code !== Z3_error_code.Z3_OK && (!only || code === only)) throw new Error(Z3.get_error_msg(c, code));
    };
    const calls = Z3 as unknown as Record<string, (c: Z3_context, ...rest: unknown[]) => unknown>;
    for (const [name, call] of Object.entries(calls))
      if (/^(?:mk_(?!config|context)|solver_(?:push|pop)$)/.test(name))
        calls[name] = (c, ...rest) => {
          const result = call(c, ...rest);
          check(c);
          return result;
        };
    // Without memory the answer is unknown, and only the error tells why.
    const { solver_check_assumptions: solverCheck } = Z3;
    const nothing = () => {};
    let interrupt = nothing;
    Z3.solver_check_assumptions = (c, solver, ...rest) => {
      // Z3.interrupt would also cancel the calls after a check that has just ended.
      interrupt = () => Z3.solver_interrupt(c, solver);
      const answer = solverCheck(c, solver, ...rest).then((result) => {
        check(c, Z3_error_code.Z3_MEMOUT_FAIL);
        return result;
      });
      // After a crash the bindings throw without waiting for this promise.
      answer.catch(() => {});
      return answer;
    };
    // Z3 can crash instead, when one allocation passes the end of the heap below
    // its own limit. The crashed thread gives no answer and may hold the lock of
    // the allocator, so reject the check and let no later call enter the module.
    // A message from another thread that ends would enter it too, and wait for
    // that lock forever. Stopping the threads also drops the messages they sent.
    const crash = (reason: unknown) => {
      const error = new Error('Z3 module aborted: ' + reason);
      const fail = () => {
        throw error;
      };
      for (const name of Object.keys(calls)) calls[name] = fail;
      em._free = () => {};
      em.PThread.terminateAllThreads();
      em.async_cancel(error);
    };
    em.onAbort = crash;
    // A check starts on the main thread. A crash there throws before the caller
    // has the promise that is rejected, so report it through the promise only.
    const { async_call: start } = em;
    em.async_call = (call: (...args: unknown[]) => void, ...args: unknown[]) => {
      const answer = start(() => {
        try {
          call(...args);
        } catch (error) {
          em.async_cancel(error);
        }
      });
      const done = watch(interrupt, () => crash(endless));
      interrupt = nothing;
      answer.then(done, done);
      return answer;
    };
    const { loadWasmModuleToWorker: load } = em.PThread;
    em.PThread.loadWasmModuleToWorker = (worker: Worker) => {
      const loaded = load(worker);
      // Emscripten throws the error again here, which would end the process.
      worker.onerror = (event) => crash(event.message);
      return loaded;
    };
    return make();
  }));
}

const endless = 'did not stop at its time limit';

// Memory runs out at Z3's own limit, in its allocator, or in the engine when a new heap does not fit. Z3 also recurses
// over a long expression on the stack of JavaScript, and can abort. Its state is broken after any of these.
const breakdown = (error: unknown) => {
  if (!(error instanceof Error)) return;
  if (error.message.startsWith('Maximum call stack size exceeded')) return 'ran out of stack space';
  if (/out of memory|memory allocation failed|cannot enlarge memory|could not allocate memory/i.test(error.message))
    return 'ran out of memory';
  if (error.message.endsWith(endless)) return endless;
  if (error instanceof WebAssembly.RuntimeError || error.message.startsWith('Z3 module aborted')) return 'crashed';
};

// A module holds up to 2 GB, so drop everything that refers to its heap. Its
// threads do. V8 also keeps a heap alive while Atomics.waitAsync waits on it,
// and Emscripten waits again whenever a wait ends. End that wait, and never
// settle the next one. It is on the field of the main thread's record that
// holds the record's own address, in the static data at the start of the heap.
async function releaseHeap({ PThread, HEAPU32 }: { PThread: { terminateAllThreads(): void }; HEAPU32: Uint32Array }) {
  PThread.terminateAllThreads();
  const atomics = Atomics as { waitAsync?: (array: Int32Array, ...rest: number[]) => unknown };
  const { waitAsync } = atomics;
  if (!waitAsync) return;
  const heap = new Int32Array(HEAPU32.buffer);
  await new Promise<void>((resolve) => {
    // Nothing waits in a module that failed to start.
    setTimeout(resolve, 100);
    atomics.waitAsync = (array, ...rest) => {
      if (array.buffer !== heap.buffer) return waitAsync(array, ...rest);
      resolve();
      return { async: true, value: new Promise(() => {}) };
    };
    for (let i = 0; i < 2 ** 24; i++) if (heap[i] === i * 4) Atomics.notify(heap, i);
  });
  atomics.waitAsync = waitAsync;
}

// Term ids and resource counts continue within a context, and can change whether
// a hard query is answered. In a context of its own, the answer for a function
// does not depend on what was checked before it.
export const contexts = {
  async create(): Promise<Context> {
    await getContext();
    if (current) remove(current);
    return (current = make());
  },

  /**
   * Run an extra attempt on a copy of the facts. Each new term changes which way Z3 goes in later searches of the same
   * context, so an attempt that proves nothing could otherwise cost the proof that follows.
   */
  aside: async <T>(facts: Bool[], attempt: (copies: Bool[], ctx: Context) => Promise<T>): Promise<T> => {
    const ctx = make();
    const result = await attempt(copy(facts, ctx), ctx);
    // After an error the module can be broken, and it is discarded as a whole.
    remove(ctx);
    return result;
  },
};

/** Start the next check with a fresh module. */
async function discardContext() {
  context = undefined;
  current = undefined;
  // These closures hold the module.
  make = remove = copy = undefined!;
  await release?.();
  release = undefined;
}

// Infinite two's complement. Each floor division removes a bit. Stop
// once an operand is all zeros or all ones, including on negative inputs.
const intersections = new WeakMap<Context, (a: Arith, b: Arith) => Arith>();
function commonBits(ctx: Context, a: Arith, b: Arith): Arith {
  const known = intersections.get(ctx);
  if (known) return known(a, b);
  const { Int, RecFunc } = ctx;
  const both = RecFunc.declare('#commonBits', Int.sort(), Int.sort(), Int.sort());
  const apply = (a: Arith, b: Arith) => both.call(a, b) as Arith;
  const x = Int.const('#leftBits'),
    y = Int.const('#rightBits');
  const low = x.mod(2).mul(y.mod(2));
  const step = apply(x.div(2), y.div(2)).mul(2).add(low);
  RecFunc.addDefinition(
    both,
    [x, y],
    ctx.If(x.eq(0).or(y.eq(0)), Int.val(0), ctx.If(x.eq(-1), y, ctx.If(y.eq(-1), x, step))),
  );
  intersections.set(ctx, apply);
  return apply(a, b);
}

// Mixed mode parses plain integer tokens as safe integers. Preserve literal
// identity when widening, so unit bounds and endpoint guards can see them.
function floatingLiteral(expr: Expr) {
  if (expr.kind === 'literal' && expr.floating && typeof expr.value === 'number') return expr.value;
  if (expr.kind !== 'convert' || expr.target !== 'float64') return;
  const arg = expr.operand;
  if (arg.kind === 'literal' && typeof arg.value === 'number') return arg.value;
}

// Every JS string has at most 2^53 - 1 code units (ECMA-262 §6.1.4). With one less, the number of its parts is a safe
// integer too, and no engine makes one of either length.
const maxText = Number.MAX_SAFE_INTEGER - 1;
/** The value of an integer literal, which can have a minus sign. */
function integerLiteral(e: Expr): number | undefined {
  if (e.kind === 'convert') return integerLiteral(e.operand);
  if (e.kind === 'unary' && e.op === '-') return -(integerLiteral(e.operand) ?? NaN) || undefined;
  return e.kind === 'literal' && Number.isSafeInteger(e.value) ? (e.value as number) : undefined;
}

/** The length added to a checked starting position in text.slice(i, i + other.length). */
function sliceStep([, start, end]: readonly Expr[]): Expr | undefined {
  if (start?.kind !== 'convert' || start.target !== 'number' || start.operand.kind !== 'var') return;
  if (end?.kind !== 'convert' || end.target !== 'number' || end.operand.kind !== 'binary') return;
  const { op, left, right } = end.operand;
  if (op !== '+' || left.kind !== 'var' || left.name !== start.operand.name) return;
  if (right.kind !== 'convert' || right.target !== 'float64') return;
  const step = right.operand;
  if (step.kind === 'string' && step.method === 'length') return step;
}

const lengthBound = (term: StringTerm) => term.z.length().le(maxText);
/** The length of the text of a safe integer, with its sign. */
const maxDigits = 17;
/** The most code units in the text of a number, as in `-0.0000012345678901234567`. */
const maxNumberText = 25;
/** The text of a finite number that is not negative. */
const decimalText = '(?:0|[1-9][0-9]*)(?:\\.[0-9]+)?(?:e[+-][0-9]+)?';
// Every engine throws a RangeError from 2^31 on. The limit is the one of arrays, so that the code units of a string fit
// in one. Z3 can take a hundred times as long if it sees a limit of 32 bits, so only a proof that reads the length gets
// it, as a limit of the quotient. A smaller divisor would make counterexamples of its size.
const engineBound = (z: Seq) =>
  z
    .length()
    .div(2 ** 32)
    .le(0);
const readsLength = (e: Expr): boolean =>
  (e.kind === 'string' && e.method === 'length') || children(e).some(readsLength);
/** Whether a clause can say something about the length of a string. */
const measures = (e: Expr): boolean => ['string', 'joined', 'call'].includes(e.kind) || children(e).some(measures);

/** The number that a literal gives, as an integer or a float64. It can have a minus sign. */
function numberLiteral(e: Expr): number | undefined {
  if (e.kind === 'literal') return typeof e.value === 'number' ? e.value : undefined;
  if (e.kind === 'convert') return numberLiteral(e.operand);
  const value = e.kind === 'unary' && e.op === '-' ? numberLiteral(e.operand) : undefined;
  return value === undefined ? undefined : -value;
}

/** Whether this is a sum, a difference or a product with a literal, which stays linear for the solver. */
const isLinear = (e: Expr): e is Expr & { kind: 'binary' } =>
  e.kind === 'binary' &&
  (e.op === '+' || e.op === '-' || (e.op === '*' && [e.left, e.right].some((x) => numberLiteral(x) !== undefined)));

/** The largest size of a linear expression by what the function requires of its parameters, such as `a <= 255`. */
function largest(e: Expr, fn: Fn): number {
  const literal = numberLiteral(e);
  if (literal !== undefined) return Math.abs(literal);
  if (e.kind === 'convert') return largest(e.operand, fn);
  if (isLinear(e)) {
    const [x, y] = [largest(e.left, fn), largest(e.right, fn)];
    return e.op === '*' ? x * y : x + y;
  }
  if (e.kind !== 'var') return Infinity;
  let [min, max] = [-Infinity, Infinity];
  const names = (x: Expr): boolean => (x.kind === 'convert' ? names(x.operand) : x.kind === 'var' && x.name === e.name);
  const visit = (test: Expr) => {
    if (test.kind !== 'binary') return;
    const { op, left, right } = test;
    if (op === '&&') [left, right].forEach(visit);
    const [low, high] = op === '<' || op === '<=' ? [left, right] : op === '>' || op === '>=' ? [right, left] : [];
    if (low && names(low)) max = Math.min(max, numberLiteral(high!) ?? max);
    if (high && names(high)) min = Math.max(min, numberLiteral(low!) ?? min);
  };
  fn.requires.forEach(visit);
  return Math.max(Math.abs(min), Math.abs(max));
}

/**
 * Whether an expression is a variable, a length or a size, its negation, a choice of these, as in `x < 0 ? -x : x`, or
 * linear in them, as in `a * 256 + b`.
 */
function reads(e: Expr): boolean {
  if (isLinear(e)) return [e.left, e.right].every((x) => Number.isSafeInteger(numberLiteral(x)) || reads(x));
  if (e.kind === 'convert' || (e.kind === 'unary' && e.op === '-')) return reads(e.operand);
  if (e.kind === 'conditional') return reads(e.yes) && reads(e.else);
  const from = e.kind === 'string' && e.method === 'length' ? e.args[0]! : e;
  return ['var', 'length', 'size'].includes(from.kind);
}

function signed(value: IntegerTerm) {
  return value.z.lt(0).or(minusZero(value));
}
/** A number as any number. */
const floatOf = (term: Numeric): fp.FloatTerm =>
  term.sort === 'float64' ? term : { ...fp.floating(fp.promote(term.z, term.negativeZero)), integer: term };
/** Whether `Math.min`, or `Math.max`, can give `a` where `b` is another argument. */
function precedes(min: boolean, a: Numeric, b: Numeric): Bool {
  if (a.sort !== 'float64' || b.sort !== 'float64') {
    const [x, y] = [a, b] as [IntegerTerm, IntegerTerm];
    const zeros = x.z.eq(0).and(y.z.eq(0));
    const signs = min ? minusZero(y).implies(minusZero(x)) : minusZero(x).implies(minusZero(y));
    return (min ? x.z.le(y.z) : x.z.ge(y.z)).and(zeros.implies(signs));
  }
  const zeros = a.z.isZero().and(b.z.isZero());
  const signs = min ? b.z.isNegative().implies(a.z.isNegative()) : a.z.isNegative().implies(b.z.isNegative());
  const order = (min ? a.z.le(b.z) : a.z.ge(b.z)).and(zeros.implies(signs));
  return fp.classify('isNaN', a).or(fp.classify('isNaN', b).not().and(order));
}
/** The same value, where NaN is one and -0 and 0 are two. */
const identical = (a: Numeric, b: Numeric): Bool =>
  a.sort === 'float64' || b.sort === 'float64'
    ? (a.z as FP).eq(b.z as FP)
    : a.z.eq(b.z).and(minusZero(a).eq(minusZero(b)));
/** The value of the term of a literal, which can have a minus sign. */
function literalInteger(z: Arith): number | undefined {
  if (z.ctx.isIntVal(z)) return Number(z.value());
  const value = z.ctx.isApp(z) && z.decl().kind() === Op.Z3_OP_UMINUS ? literalInteger(z.arg(0) as Arith) : undefined;
  return value === undefined ? undefined : -value;
}
// Math.floor/ceil/trunc(a / b) for safe integers a and nonzero b equals the
// mathematical rounding of the real quotient q = a / b. If q is an integer,
// |q| <= |a| < 2^53 so binary64 represents it. Otherwise q lies at distance at
// least 1 / |b| from every integer, while rounding to nearest moves it by at
// most |q| * 2^-53 = |a| / |b| * 2^-53 < 1 / |b|, so it never reaches an integer.
// A quotient that is no half integer lies at least 1 / (2 * |b|) from each, so
// Math.round is exact up to |a| = 2^52. Otherwise the quotient can reach a half
// integer, but not pass it, so the result differs by at most 1. See roundedUp.
function integerQuotient(ctx: Context, method: string, a: IntegerTerm, b: IntegerTerm): IntegerTerm {
  // SMT div rounds toward -infinity for a positive divisor.
  const floor = (x: Arith, y: Arith) => ctx.If(y.gt(0), x.div(y), x.neg().div(y.neg()));
  const down = floor(a.z, b.z);
  const nearest = (x: Arith, y: Arith): Arith => {
    const divisor = literalInteger(y);
    if (divisor && divisor < 0) return nearest(x.neg(), ctx.Int.val(-divisor));
    const k = floor(x.mul(2).add(y), y.mul(2));
    return k.add(divisor ? roundedUp(x, divisor, k) : nudge(x, y));
  };
  const up = floor(a.z.neg(), b.z).neg();
  const z =
    method === 'floor'
      ? down
      : method === 'ceil'
        ? up
        : method === 'trunc'
          ? ctx.If(a.z.lt(0).xor(b.z.lt(0)), up, down)
          : nearest(a.z, b.z);
  // A zero result is -0 exactly when the quotient is negative or -0.
  return { sort: 'number', z, negativeZero: z.eq(0).and(signed(a).xor(signed(b))) };
}

/**
 * 1 where a quotient below the half integer h = k + 1/2 rounds to h, so that Math.round gives k + 1, and 0 elsewhere.
 * For 2^m < b < 2^(m + 1) and r = (2k + 1) * b - 2a > 0, the distance from h is r / (2b). For 2^e <= |h| < 2^(e + 1), it is
 * at most half the distance of two binary64 values, 2^(e - 53), if r * 2^(52 - e) <= b. Since |a| < 2^53, e is at most
 * 52 - m. So this needs r = 1 and e = 52 - m, and b is no power of two, so there are no ties.
 */
function roundedUp(a: Arith, b: number, k: Arith): Arith | number {
  if (b % 2 === 0 || b === 1) return 0;
  const { ctx } = a;
  const twice = k.mul(2).add(1);
  // The digits after the first one of b are m.
  const limit = 2 ** (54 - b.toString(2).length);
  const reached = twice
    .mul(b)
    .sub(a.mul(2))
    .eq(1)
    .and(twice.ge(limit).or(twice.le(-limit)));
  return ctx.If(reached, ctx.Int.val(1), ctx.Int.val(0)) as Arith;
}

/** The same for an unknown divisor: an unknown -1, 0 or 1 where the results can differ. */
function nudge(a: Arith, b: Arith): Arith {
  const { ctx } = a;
  const int = ctx.Int.sort();
  const any = ctx.Function.declare('#nudge', int, int, int).call(a, b) as Arith;
  const exact = a
    .ge(-(2 ** 52))
    .and(a.le(2 ** 52))
    .or(b.eq(1))
    .or(b.eq(-1));
  return ctx.If(exact.or(any.lt(-1)).or(any.gt(1)), ctx.Int.val(0), any) as Arith;
}

// A field map has the key '.' + its name, which no binding has.
type Env = Map<string, AnyTerm | Cells | Coll | FieldMap | Shared>;
/** An array reference that can change across an await or a local assignment. Branches merge both parts. */
type Shared = { sort: 'shared'; array: ArrayValue };
/** What a function parameter of a callee is in a call: a function parameter of the checked function, or what the caller wrote. */
type Given =
  | { name: string }
  // The arrays are those of the caller, which the names in the body mean.
  | { params: { name: string; sort: Sort }[]; body: Expr; env: Env; arrays: Map<string, ArrayValue> };
/** A path that leaves a list of statements before its end, with the locals and fields as they are there. */
interface Leave {
  path: Bool;
  env: Env;
  loc: Location;
  apart?: readonly string[];
}
interface Exit extends Leave {
  result: AnyTerm;
  fields?: AnyTerm[];
  arrays?: ArrayValue[];
}

class Unsupported extends Error {
  constructor(
    public loc: Location,
    message: string,
  ) {
    super(message);
  }
}

function compareIntegers(op: string, a: Arith, b: Arith) {
  switch (op) {
    case '===':
      return a.eq(b);
    case '!==':
      return a.neq(b);
    case '<':
      return a.lt(b);
    case '<=':
      return a.le(b);
    case '>':
      return a.gt(b);
    case '>=':
      return a.ge(b);
  }
}

/** The value of a formula that only its constants decide. */
function settled(test: Bool): boolean | undefined {
  const { ctx } = test;
  if (ctx.isTrue(test) || ctx.isFalse(test)) return ctx.isTrue(test);
  const kind = ctx.isApp(test) && test.decl().kind();
  if (kind !== Op.Z3_OP_AND && kind !== Op.Z3_OP_OR && kind !== Op.Z3_OP_NOT) return;
  const parts = (test.children() as Bool[]).map(settled);
  if (kind === Op.Z3_OP_NOT) return parts[0] === undefined ? undefined : !parts[0];
  const decides = kind === Op.Z3_OP_OR;
  if (parts.includes(decides)) return decides;
  return parts.includes(undefined) ? undefined : !decides;
}

function predicate(term: AnyTerm, loc: Location): Bool {
  if (term.sort !== 'boolean') throw new Unsupported(loc, 'Expected a boolean');
  return term.z;
}

function apart(term: AnyTerm): Apart {
  return (term.sort === 'boolean' && term.apart) || {};
}

type Jumps = Record<'break' | 'continue', Leave[]>;

/** Where a throw goes. */
interface Handler {
  /** The paths that throw. No two of them can be taken at once. */
  thrown: Leave[];
  /**
   * Whether a `catch` or `finally` of the checked code runs. It also runs if the stack or a size limit ends a call, so
   * each call can throw there.
   */
  guarded: boolean;
}

/** The binary operators that only compare or choose. */
const comparisons = new Set(['===', '!==', '==', '!=', '<', '<=', '>', '>=', '&&', '||', '??', 'is']);
/** What cannot throw if its checks hold and nothing inside it throws. A sum of strings or bigints can be too large. */
const quiet = new Set<Expr['kind']>([
  'literal',
  'convert',
  'var',
  'conditional',
  'binding',
  'length',
  'index',
  'size',
  'field',
  'null',
  'store',
]);

/** Whether a literal value would decide an equality or a regular expression test on the text. */
function testsText(term: Z3Expr, key: Z3Expr, seen = new Set<number>()): boolean {
  const { ctx } = term;
  if (!ctx.isApp(term)) return ctx.isQuantifier(term);
  if (seen.has(term.id())) return false;
  seen.add(term.id());
  const parts = term.children() as Z3Expr[];
  const literal = (part: Z3Expr) => ctx.isString(part) && constantText(part) !== undefined;
  if (term.decl().kind() === Op.Z3_OP_SEQ_IN_RE && parts[0]!.eqIdentity(key)) return true;
  if (ctx.isEq(term) && parts.some((part) => part.eqIdentity(key)) && parts.some(literal)) return true;
  return parts.some((part) => testsText(part, key, seen));
}

// Each disjunct supplies an exact value under which to check the same
// consequent. Keep the guard, including any other conjuncts, in each case.
// A value that decides no test only gives the solver other texts to join.
function specializeText(guard: Bool, claim: Bool): Bool | undefined {
  const { ctx } = guard;
  let remaining = 8;
  const specialize = (condition: Bool): Bool | undefined => {
    if (--remaining < 0) return;
    if (ctx.isOr(condition)) {
      const parts = (condition.children() as Bool[]).map(specialize);
      if (parts.every((part): part is Bool => !!part)) return ctx.And(...parts);
      return;
    }
    const terms = ctx.isAnd(condition) ? (condition.children() as Bool[]) : [condition];
    for (const term of terms) {
      if (!ctx.isEq(term)) continue;
      const [key, value] = term.children();
      if (!ctx.isString(key) || !ctx.isConst(key) || !ctx.isString(value) || constantText(value) === undefined)
        continue;
      if (testsText(claim, key)) return condition.implies(ctx.substitute(claim, [key, value]) as Bool);
    }
  };
  return specialize(guard);
}

/**
 * The test with each condition of the path replaced by its value. The result of a return is then the same term
 * as the branch of `@ensures result === (test ? a : b)` that belongs to it, however hard the arithmetic is.
 */
function given(path: Bool, test: Bool): Bool {
  const facts: [Bool, Bool][] = [];
  const visit = (fact: Bool) => {
    const kind = fact.ctx.isApp(fact) && fact.decl().kind();
    // An `if` that returns leaves `false` for the branch that does not go on.
    const arms = kind === Op.Z3_OP_OR ? (fact.children() as Bool[]).filter((arm) => !fact.ctx.isFalse(arm)) : [];
    if (arms.length === 1) visit(arms[0]!);
    else if (kind === Op.Z3_OP_AND) (fact.children() as Bool[]).forEach(visit);
    else if (kind === Op.Z3_OP_NOT) facts.push([fact.children()[0] as Bool, fact.ctx.Bool.val(false)]);
    else facts.push([fact, fact.ctx.Bool.val(true)]);
  };
  visit(path);
  return test.ctx.substitute(test, ...facts) as Bool;
}

function select<T extends AnyTerm | Cells | Coll | Shared>(ctx: Context, test: Bool, a: T, b: T, loc: Location): T;
function select(
  ctx: Context,
  test: Bool,
  a: AnyTerm | Cells | Coll | Shared,
  b: AnyTerm | Cells | Coll | Shared,
  loc: Location,
): AnyTerm | Cells | Coll | Shared {
  if (a.sort === 'nullable' && b.sort === 'nullable' && a.type === b.type)
    return {
      ...a,
      null: ctx.If(test, a.null, b.null),
      undefined: ctx.If(test, a.undefined, b.undefined),
      value: a.value && b.value && select<Term>(ctx, test, a.value, b.value, loc),
    };
  if (a.sort === 'unknown' && b.sort === 'unknown') {
    const views = { ...b.views, ...a.views };
    // Where only one side has a view, nothing reads it on the other side. It keeps what is known of it, such as that a
    // number is an integer.
    for (const [tag, view] of Object.entries(a.views))
      if (b.views[tag]) views[tag] = select<Term>(ctx, test, view, b.views[tag], loc);
    const identity = a.identity && b.identity ? ctx.If(test, a.identity, b.identity) : (a.identity ?? b.identity);
    return {
      sort: 'unknown',
      tag: ctx.If(test, a.tag, b.tag),
      views,
      ...(identity && { identity }),
      wholeTimes: a.wholeTimes ?? b.wholeTimes,
    };
  }
  if (a.sort === 'object' && b.sort === 'object')
    return a.z.eqIdentity(b.z) ? a : { sort: 'object', z: ctx.If(test, a.z, b.z) };
  const pick = (x?: SMTArray, y?: SMTArray) => x && y && (ctx.If(test, x, y) as SMTArray);
  const nils = (x?: Nils, y?: Nils): Nils | undefined =>
    x && y && { null: pick(x.null, y.null), undefined: pick(x.undefined, y.undefined) };
  if (a.sort === 'collection' && b.sort === 'collection' && a.type === b.type) {
    return {
      ...a,
      z: ctx.If(test, a.z, b.z),
      present: pick(a.present, b.present)!,
      values: pick(a.values, b.values),
      signs: pick(a.signs, b.signs),
      nils: nils(a.nils, b.nils),
    };
  }
  if (a.sort === 'boolean' && b.sort === 'boolean') return bool(ctx.If(test, a.z, b.z));
  if (a.sort === 'string' && b.sort === 'string') return { sort: 'string', z: ctx.If(test, a.z, b.z) };
  if (a.sort === 'shared' && b.sort === 'shared') {
    const [yes, no] = [a.array, b.array];
    const read: ArrayValue['read'] = (index) => select(ctx, test, yes.read(index), no.read(index), loc);
    return { sort: 'shared', array: { length: ctx.If(test, yes.length, no.length), sort: yes.sort, read } };
  }
  if (a.sort === 'cells' && b.sort === 'cells' && a.elem === b.elem)
    return {
      ...a,
      z: ctx.If(test, a.z, b.z),
      values: pick(a.values, b.values)!,
      signs: pick(a.signs, b.signs),
      nils: nils(a.nils, b.nils),
      parts:
        a.parts && Object.fromEntries(Object.entries(a.parts).map(([part, x]) => [part, pick(x, b.parts![part])!])),
    };
  if (a.sort === 'generic' && b.sort === 'generic' && a.type === b.type) return { ...a, z: ctx.If(test, a.z, b.z) };
  if (a.sort === 'float64' && b.sort === 'float64') {
    const [x, y] = a.whole || b.whole ? [fp.wholeOf(a), fp.wholeOf(b)] : [];
    const limit = x && y && Math.max(x.limit, y.limit);
    if (limit && limit <= Number.MAX_SAFE_INTEGER && !x.minusZero && !y.minusZero)
      return fp.fromWhole({ valid: ctx.If(test, x!.valid, y!.valid), z: ctx.If(test, x!.z, y!.z), limit });
    const integer =
      a.integer?.sort === 'number' && b.integer?.sort === 'number' && select(ctx, test, a.integer, b.integer, loc);
    const [p, q] = [a, b].map((x) => x.sum ?? (x.integer && fp.part(x.integer.z)));
    const [m, n] = [fp.bitsOf(a), fp.bitsOf(b)];
    return {
      ...fp.floating(ctx.If(test, a.z, b.z)),
      ...fp.unitBounds(ctx, 'select', [a, b]),
      // Where only one value has a condition, the test of the value itself keeps the connection with the calculation.
      ...((a.ratio || b.ratio) && { ratio: true }),
      ...((a.ratio || b.ratio || (a.nanCondition && b.nanCondition)) && {
        nanCondition: ctx.If(test, fp.classify('isNaN', a), fp.classify('isNaN', b)),
      }),
      ...((a.partly || b.partly) && { partly: true }),
      bits: m && n && Math.max(m, n),
      ...(integer
        ? { integer }
        : p && q && { sum: { z: ctx.If(test, p.z, q.z), nonnegative: p.nonnegative && q.nonnegative } }),
    };
  }
  if ((a.sort === 'number' || a.sort === 'bigint') && a.sort === b.sort) {
    return {
      sort: a.sort,
      z: ctx.If(test, a.z, b.z),
      negativeZero: a.negativeZero || b.negativeZero ? ctx.If(test, minusZero(a), minusZero(b)) : undefined,
      word: selectWord(test, a, b),
    };
  }
  throw new Unsupported(loc, 'Mismatched branch types');
}

const named = (e: Expr) =>
  e.kind === 'var' && !/^(?:#|__verifyscript)/.test(e.name) ? withIndexes(sourceNames(e.name)) : 'The value';

interface Live {
  object: ObjectTerm;
  /** The class of its invariants. */
  type: string;
  nullable?: boolean;
  /** When it can come to exist, if it was not there at entry. */
  since?: Pick<Moment, 'holds'>[];
}

type Numeric = fp.FloatTerm | IntegerTerm;
/** A call of a numeric format. `text` is what an uninterpreted function gives for `args`: the number and the digits. */
interface Formatted {
  /** The text for constants, or undefined where JavaScript does not say it. It can throw a RangeError. */
  print: (value: number, digits?: number) => string | undefined;
  args: Numeric[];
  text: Seq;
  assumption: Assumption;
}

/** The exact text of an integer in a radix, where it is safe. */
interface RadixText {
  text: Seq;
  x: Arith;
  /** The value that the integer is made of. */
  float?: FP;
  safe: Bool;
  radix: number;
  upper: boolean;
}
/** The integer that has this text, and undefined if no safe one has it. */
function radixValue(text: string, { radix, upper }: RadixText): number | undefined {
  const value = Number.parseInt(text, radix);
  const print = value.toString(radix);
  return Number.isSafeInteger(value) && (upper ? print.toUpperCase() : print) === text ? value : undefined;
}

/** An assumption that a formula with a quantifier cannot have. */
const impure = (q: Query | Assumption) => 'assume' in q && !q.total;

type Whole = { sort: 'number'; z: Arith };
type TextCall = Extract<Expr, { kind: 'string' }>;

/** `Number(text)`, or undefined where an engine can round a number with more than 20 significant digits in two ways. */
const numberOf = (text: string) => (text.replace(/\D/g, '').length <= 20 ? Number(text) : undefined);

/** `Number(text)` and `parseInt(text, 10)` of 1 to 15 digits are the safe integer that the digits write. */
function digitsOf(text: Seq): NonNullable<fp.FloatTerm['digits']> {
  return { when: text.ctx.InRe(text, regexTerm(text.ctx, parseRegex('/^[0-9]{1,15}$/'))), z: text.toInt() };
}

interface DomainOptions {
  /** An input or an existing value whose text length is known to fit. */
  given?: boolean;
  /** A callback parameter has a bounded length but is not a top-level input. */
  callback?: boolean;
  /** Avoid a solver term for an unread float32 input. */
  skipRounding?: boolean;
}

// Analyze one function at a time. A path formula records exactly when a
// subexpression is evaluated, including short-circuiting in contracts.
class Execution {
  private queries: (Query | Assumption)[] = [];
  private arrays = new Map<string, ArrayValue>();
  // Array parameters and the concrete-index reads of them, for counterexamples.
  private inputs = new Map<ArrayValue, string>();
  private prefixes = new Map<ArrayValue, Map<string, ArrayValue>>();
  private kept: ({ n: Arith; key: Bool } & ReturnType<typeof filtered>)[] = [];
  /** The name of the function that gives the position of a key. */
  private positions = new Map<ArrayValue, string>();
  private reads: { array: ArrayValue; index: Arith; path: Bool }[] = [];
  // One immutable sequence per receiver. Range projection stays inside
  // quantifiers and keeps two reads at equal offsets consistent.
  private cells = new Map<string, (index: Arith) => Arith>();
  private cell(receiver: string, index: Arith, min: number, max: number) {
    let read = this.cells.get(receiver);
    if (!read) {
      // oxlint-disable-next-line unicorn/no-array-sort
      const sort = this.ctx.Int.sort();
      const raw = this.ctx.Array.const('view' + this.cells.size, sort, sort);
      read = (i) => raw.select(i);
      this.cells.set(receiver, read);
    }
    const x = read(index);
    return this.ctx.If(x.ge(min).and(x.le(max)), x, this.ctx.Int.val(min));
  }
  // Optimization hint only. We still guard each rewrite with the predicate.
  // Use executable isInteger guards for later comparisons. Preconditions on loop limits use the loop encoding.
  private readonly integerTests = new Set<number>();
  private readonly checkedIntegers = new Set<number>();
  /** The lengths of splits with a float64 limit. */
  private readonly splitLimits: { limit: FP; kept: Arith }[] = [];
  private hasExpensiveMath = false;
  private usesExp = false;
  /** The array parameters that something reads. */
  private readonly touched = new Set<string>();
  /** The content of each local Map or Set that a function got, in some order. */
  // Z3 gives the id of a term that is gone to another one, so each is kept.
  private readonly joins = new Map<string, { all: Seq; rest: Seq; terms: { id(): number }[] }>();
  private readonly sequences = new Map<Coll, { name: string; arrays: Record<string, ArrayValue> }>();
  /** The results of toLowerCase and toUpperCase, by the number of the term. */
  private readonly cased = new Map<number, Cased>();
  /** Whether to compare the bits of two integers where both have 32. Integer arithmetic says little about bits. */
  private words = false;
  private readonly equalities: Equality[] = [];
  /** The numbers that the code and the contracts compare for equality. */
  private readonly compared: [Numeric, Numeric][] = [];
  /** The formatted numbers with unspecified text. {@link formatFacts} fills in the assumption of each. */
  private readonly formatted: Formatted[] = [];
  private readonly hosted: Problem['hosted'] = [];
  /** Short texts in the program, for which the number is known. */
  private readonly texts = new Set<string>();
  /** Sums with a constant in the body and products that follow them. */
  private readonly shifted = new Set<number>();
  private readonly shiftedProducts = new Map<number, FP>();
  /** For each remainder by a constant, by the id of its term, whether it is zero. That does not depend on its sign. */
  private readonly remainders = new Map<number, { z: Arith; zero: Bool }>();
  /** Facts that hold for the original terms before substituting free constants in a relaxation. */
  private readonly relaxFacts: Bool[] = [];
  private readonly vague: Bool[] = [];
  private readonly relaxed: Problem['relaxed'] = [];
  /** The numbers that have these texts, by the number of the term. */
  private readonly numbers = new Map<number, { text: Seq; x: FP }>();
  /** The results of `Number(text)`. */
  private readonly conversions = new Map<number, { text: Seq; number: fp.FloatTerm }>();
  /** The code units that the function reads. */
  private readonly units: { code: Arith; text: Seq; index: Arith }[] = [];
  /** The smallest and the largest code unit of a text that passes a test. */
  private readonly alphabets: { text: Seq; test: Bool; min: number; max: number }[] = [];
  /** Whether the function multiplies two values that are not constants. */
  private multiplies = false;
  private readonly ratios: Problem['ratios'] = [];
  private readonly rounded: Problem['rounded'] = [];
  private readonly zeroTests: Problem['zeroTests'] = { tests: [], inputs: [] };
  /** The float64 values that the test of a loop compares with an integer. */
  private readonly loopLimits: LoopLimits;
  /** Whether this is the test of a loop. */
  private testing = false;
  private eager = false;
  private readonly universals: Problem['universals'] = [];
  private readonly free: Problem['free'] = [];
  private readonly parsed: Problem['parsed'] = [];
  private readonly guardedCalls: Problem['guardedCalls'] = [];
  private fresh = 0;
  private approximations = 0;

  /** Preserve the gaps in symbol names at approximation sites. Renaming terms can change Z3's search. */
  private nextSymbol() {
    return this.fresh++ + this.approximations;
  }

  /** Record a possible unreachable state even when the approximation introduces no symbol. */
  private approximate() {
    this.approximations++;
  }

  /** A nested call must see new approximations even if its caller already made one. */
  private get abstractions() {
    return this.fresh + this.approximations;
  }

  // Accumulator symbols of reduce calls without an invariant, by source name.
  // `known` is what every callback query already says about the symbol.
  private readonly folds = new Map<string, { name: string; known?: Bool }>();
  // Break and continue states of each enclosing loop, innermost last.
  private jumps: Jumps[] = [];
  /** How many loops run now, with their tests and updates. */
  private loops = 0;
  /** Absent where a throw only ends the path, because no code that is checked can see the state there. */
  private handler?: Handler;
  /** The statement that runs now. */
  private step: {
    /** The expression that it evaluates last. */
    last?: Expr;
    /** Whether {@link begin} has recorded that it can throw, with the fields as they were. */
    risky?: boolean;
    /** Where the last expression returned, if it is a call of a method that can throw. */
    returned?: Bool;
  } = {};
  private measures = new Map<Fn[], Arith>();
  private remaining = 10_000;
  private guessed = { quantifiers: 0, nodes: 0 };
  private callDepth = 0;
  private quantifierDepth = 0;
  /** Set for a call that `Promise.all` starts. In a callback, `made` has the results, of which the facts hold. */
  private starting?: { name?: string; made?: ArrayValue; facts: Bool[] };
  /** The values that the generator being checked gives. No `finally` runs before its consumer has one. */
  private readonly yielded: Exit[] = [];
  /** The variables of the quantifiers and callbacks around the expression. */
  private bounds: Arith[] = [];
  private quantifiers = 0;
  /** Whether a clause is evaluated. JavaScript never makes its strings, so they can have any length. */
  private inClause = false;
  /** Whether the function is a lemma or a specification. Its arguments can be such strings too. */
  private imagined = false;
  /** Whether the function makes an array that can be too long for JavaScript, which its own code can still read. */
  private long = false;
  /**
   * The greatest length of the strings of the parameters, which exist, and of the text of a number. A clause that calls
   * the function proves {@link lengthBound} first. Z3 gives the id of a term that is gone to another one, so each is kept.
   */
  private readonly longest = new Map<number, { z: Seq; most: number }>();
  /** Whether each fact that a proof uses has to be named. */
  private evidence = false;
  /** The strings of {@link stored}. */
  private readonly existing = new Map<number, { z: Seq; path: Bool }>();
  /** Whether the proof can fail only because it does not use that JavaScript throws for what is too long. */
  readsLength = false;

  // Candidate invariants refuted (or not proved) in this Houdini round.
  readonly refuted = new Map<Expr, Loop>();
  /** The objects that exist at entry, for a method. */
  private heap?: Heap;
  /** Field names for which a loop lost track of the owners. Only for failure hints. */
  private readonly loopFields = new Set<string>();
  /** Returned string terms that approximate a replacement, for failure hints only. */
  private readonly approximateReplacements = new WeakSet<Seq>();
  private invariants: NonNullable<Fn['invariants']> = [];
  /** The objects whose class has invariants, in the order that the method reaches or makes them. */
  private readonly live: Live[] = [];
  /** Those that the method does not know. See `Fn.others`. */
  private others = new Map<ObjectTerm, { shared?: string; since?: Moment[] }>();
  /** What the methods that run now preserve. */
  private preserved: { object: ObjectTerm; field: string; path: string }[] = [];
  /** The path of each check of a default in the function that is checked on its own. */
  private early?: Map<Stmt, Bool>;
  /** The objects whose constructor runs now. Their invariants need not hold yet. */
  private readonly unfinished: ObjectTerm[] = [];
  private readonly checkedFrames: boolean;

  /** The state at the call whose contract is read. Without one, `old(...)` is the state at the start of the method. */
  private before?: Env;
  /** Where a field got one of these objects. */
  private readonly leaks: { path: Bool; loc: Location }[] = [];

  /** The function whose body runs now, if it runs on its own and is no contract. */
  private executing?: Fn;

  constructor(
    private ctx: Context,
    private functions: Fn[],
    private options: Partial<EngineSettings>,
    private groups: Map<string, Fn[]>,
    private throws: ReadonlySet<string>,
    /** Those that can throw without a conversion. */
    private throwing: ReadonlySet<string>,
    /** See `conversions`. */
    private converting: ReadonlyMap<string, Conversions>,
    /** The functions whose proof needs the limit of a length, or undefined if this one may not use it. */
    private limited: ReadonlySet<string> | undefined,
    // Candidates dropped by earlier rounds. The lowered IR stays unchanged
    // so that incremental sessions can still compare it.
    private dropped = new WeakSet<Expr>(),
    private houdini = false,
  ) {
    this.loopLimits = new LoopLimits(ctx);
    this.checkedFrames = functions.some((fn) => fn.callFrame);
  }

  private createHeap(fields: HeapField[], params: number) {
    const same = (a: Term, b: Term) => {
      const equal = (a.z as Bool).eq(b.z as Bool);
      return a.sort === 'number' && b.sort === 'number' ? equal.and(minusZero(a).eq(minusZero(b))) : equal;
    };
    const domain = (field: HeapField, value: Term | UnknownTerm) => {
      const facts: Bool[] = [];
      if (value.sort === 'number') {
        facts.push(safe(value.z));
        if (field.arrayLength) facts.push(minusZero(value).not());
      }
      const loc = { file: '', line: 0, column: 0 };
      const type = field.refinement && numericRefinement(field.refinement, 'value', loc, false, field.sort);
      if (type) facts.push(predicate(this.expr(type, new Map([['value', value]]), this.ctx.Bool.val(true)), loc));
      return facts.length ? this.ctx.And(...facts) : undefined;
    };
    return new Heap(
      {
        ctx: this.ctx,
        symbol: (sort, name) => {
          if (sort === 'float32') return fp.singleInput(this.ctx, name);
          if (!isMixed(sort)) return this.symbol(this.termSort(sort), name);
          const { term, domain } = this.arbitrary(sort, name);
          this.queries.push({ assume: domain });
          return term as NullableTerm | UnknownTerm | GenericTerm;
        },
        same: (a, b) => {
          // Only values that `arbitrary` made are compared, which have every part. One object gives one of each.
          if (a.sort === 'unknown' && b.sort === 'unknown')
            return this.ctx.And(
              a.tag.eq(b.tag),
              a.identity!.eq(b.identity!),
              ...Object.entries(a.views).map(([tag, view]) => same(view, b.views[tag]!)),
            );
          if (a.sort === 'unknown' || b.sort === 'unknown') throw new Error('Incompatible field types');
          if (a.sort !== 'nullable' && b.sort !== 'nullable') return same(a, b);
          if (a.sort !== 'nullable' || b.sort !== 'nullable' || a.type !== b.type || !a.value || !b.value)
            throw new Error('Incompatible field types');
          return a.null
            .eq(b.null)
            .and(a.undefined.eq(b.undefined))
            .and(a.null.or(a.undefined).or(same(a.value, b.value)));
        },
        select: (test, yes, no) => select<FieldValue>(this.ctx, test, yes, no, { file: '', line: 0, column: 0 }),
        assume: (assume) => {
          // Not about the state. In a quantifier or a callback, only a fact without its variables can stay.
          // A completed quantifier can occur in the path. Its bound variables are de Bruijn
          // indices, while a live callback index or accumulator is still a free symbol.
          const ground =
            this.quantifierDepth > 0 &&
            !!termsOf([assume])?.every(
              (term) => !term.ctx.isApp(term) || !/\b(?:bound|acc\d)/.test(String(term.decl().name())),
            );
          this.queries.push({ assume, ...(ground && { total: true }) });
        },
        bound: () => this.quantifierDepth > 0,
        elements: (field) => {
          const sort = arrayOf(field.sort as Scalar);
          const cells = freshCells(this.ctx, sort, 'heap' + this.nextSymbol(), this.ctx.Int.val(0));
          const { read } = view(this.ctx, cells);
          return (address) => {
            const raw = read(address) as Term;
            if (raw.sort !== 'number') return raw;
            // An element of a typed array of integers is never -0.
            const value: Term = { sort: 'number', z: raw.z };
            return { sort: 'number', z: this.ctx.If(domain(field, value)!, raw.z, this.ctx.Int.val(0)) };
          };
        },
        domain,
        entered: (object, { class: type, nullable }, since) => {
          if (!type) return;
          const live = { object, type, nullable, since };
          this.live.push(live);
          const holds = this.ctx.Bool.val(true);
          for (const moment of since ?? [{ holds, fields: this.heap!.entry }])
            this.trust(live, moment.fields, moment.holds);
        },
      },
      fields,
      params,
      this.functions.some((fn) => fn.someObject),
    );
  }

  /** The invariants of a class for one object. Each is evaluated where those before it hold. */
  private *invariantsOf(object: ObjectTerm, type: string, fields: ReadonlyMap<string, FieldMap>, path: Bool) {
    const env: Env = new Map([['this', object]]);
    for (const [name, map] of fields) env.set('.' + name, map);
    for (const { class: owner, expr } of this.invariants) {
      if (owner !== type) continue;
      const test = predicate(this.clause(expr, env, path), expr.loc);
      yield { test, path, loc: expr.loc };
      path = path.and(test);
    }
  }

  /** Where the object is there, on this path. */
  private exists({ since }: Live, path: Bool) {
    return since ? path.and(this.ctx.Or(...since.map(({ holds }) => holds))) : path;
  }

  /** Assume that the fields satisfy the invariants of an object that is there on this path. */
  private trust({ object, type, nullable }: Live, fields: ReadonlyMap<string, FieldMap>, path: Bool) {
    if (nullable) path = path.and(this.heap!.isNull(object).not());
    for (const { test, path: before } of this.invariantsOf(object, type, fields, path))
      this.queries.push({ assume: before.implies(test) });
  }

  /** Oblige the fields in `env` to satisfy the invariants of an object, and return where they do. */
  private maintain(
    live: Live,
    env: Env,
    path: Bool,
    loc: Location,
    at: 'call' | 'created' | 'exit' | 'throw' | 'await',
  ) {
    const { object, type, nullable } = live;
    if (this.unfinished.some(({ z }) => object.z.eqIdentity(z))) return path;
    const fields = new Map(this.heap!.fields.map(({ name }) => [name, env.get('.' + name) as FieldMap]));
    // They hold at entry or at the return of a call that made the object, and nothing that they read was ever written.
    if (
      at !== 'created' &&
      this.invariants.every(
        ({ class: owner, expr }) =>
          owner !== type || fieldsRead(expr).every((name) => fields.get(name) === this.heap!.entry.get(name)),
      )
    )
      return path;
    const exists = this.exists(live, path);
    const there = nullable ? exists.and(this.heap!.isNull(object).not()) : exists;
    for (const { test, path: before, loc: clause } of this.invariantsOf(object, type, fields, there)) {
      this.queries.push({
        loc,
        coverage: this.coverage('invariant', clause, before),
        message:
          at === 'created'
            ? `The constructor of ${type} does not establish the class invariant`
            : at === 'throw'
              ? `The class invariant of ${type} can be broken where this throws`
              : at === 'await' && !this.others.has(object)
                ? `The class invariant of ${type} can be broken at this await, where other code can use the object`
                : this.others.has(object)
                  ? `This can break the invariant of another ${type}, because ` +
                    (this.others.get(object)!.shared ??
                      `an object that the method changes can be that one or be in it. Limit the new value in @requires, use a constant limit in the invariant, store a new object instead of changing this one, or keep the numbers that it compares in ${type} itself`)
                  : `Precondition failed calling ${type} invariant at ${at}`,
        formula: before.and(test.not()),
      });
      path = path.and(this.ctx.Or(there.not(), test));
    }
    return path;
  }

  /** The values of a field here, or those at entry. */
  private fieldMap({ field, entry }: { field: string; entry?: boolean }, env: Env): FieldMap | undefined {
    if (entry && !this.before) return this.heap!.entry.get(field);
    return (entry ? this.before! : env).get('.' + field) as FieldMap | undefined;
  }

  /** The object of a field access, the entry of a map or the element of a view, which must be inside it. */
  private place(
    access: { object: Expr; field: string; index?: Expr; entry?: boolean },
    env: Env,
    path: Bool,
    count?: Arith,
  ): Place {
    const { object, index } = access;
    const value = this.object(object, env, path);
    if (!index) return value;
    if (this.heap!.fields.find(({ name }) => name === access.field)?.keys) {
      const key = this.expr(index, env, path);
      return { ...value, key: { sort: key.sort, z: keyOf(this.ctx, key) } as Term };
    }
    const at = this.expr(index, env, path).z as Arith;
    const cells = access.field.startsWith('#array cells');
    // The length of an array can change. That of a view cannot, but one that the method made has none at entry.
    const current = cells || !!this.heap!.unset(this.heap!.entry.get('length')!, value);
    const lengths = this.fieldMap({ field: 'length', entry: cells && access.entry }, env)!;
    const size = current ? ((lengths.read(value) as Term).z as Arith) : this.heap!.size(value);
    this.queries.push({
      loc: index.loc,
      kind: 'index-out-of-bounds',
      message: 'Array index out of bounds',
      formula: count
        ? path.and(count.gt(0)).and(at.lt(0).or(at.add(count).gt(size)))
        : path.and(at.lt(0).or(at.ge(size))),
    });
    // An ordinary array has no backing buffer. Two accesses alias exactly when both keys and owners agree.
    if (cells) return { ...value, key: { sort: 'number', z: at } };
    if (!this.heap!.knownStorage(value)) throw new Unsupported(index.loc, 'A shared view needs a known backing store');
    return this.heap!.element(value, at);
  }

  /** The arguments of function parameters that some call gives a number that is not known to be an integer. */
  private readonly fractional = new Set<string>();

  /** What each function parameter of the function that a call runs stands for. The checked function has none. */
  private given = new Map<string, Given>();

  /** What a call passed for the function parameter that an expression calls, if a call runs. */
  private passed({ name, loc }: Extract<Expr, { kind: 'apply' }>): Given | undefined {
    // A field such as `.id` of a type parameter is no function parameter, and neither is the number of a new object.
    if (/^[.#]/.test(name)) return;
    const given = this.given.get(name);
    if (!given && this.callDepth) throw new Unsupported(loc, `Expected the function that the call passes for ${name}`);
    return given;
  }

  /** What the function parameters of a callee stand for in a call. The caller proves that each one is a function. */
  private functionArguments(fn: Fn, e: Extract<Expr, { kind: 'call' }>, env: Env, path: Bool): Map<string, Given> {
    const given = new Map<string, Given>();
    for (const [name, value] of Object.entries(e.functions ?? {})) {
      if ('parameter' in value) {
        given.set(name, this.given.get(value.parameter) ?? { name: value.parameter });
        if (this.callDepth && !this.given.has(value.parameter))
          throw new Unsupported(e.loc, `Expected the function that the call passes for ${value.parameter}`);
        continue;
      }
      const own = { ...value, env: new Map(env), arrays: this.arrays };
      // It has to give a value of its type for every argument, because the callee was proved for such a function.
      let domain = path;
      const args = value.params.map(({ sort }) => {
        const { term, domain: admitted } = this.arbitrary(sort, 'argument' + this.nextSymbol(), {
          callback: true,
        });
        if (admitted) domain = domain.and(admitted);
        return term;
      });
      this.computed(own, args, domain, e.loc);
      given.set(name, own);
    }
    for (const name of Object.keys(fn.functions ?? {}))
      if (!given.has(name)) throw new Unsupported(e.loc, `Expected the function that the call passes for ${name}`);
    return given;
  }

  /** The value of a function that a call passed. It is an expression that assumes nothing, like an array callback. */
  private computed(given: Extract<Given, { body: Expr }>, args: AnyTerm[], path: Bool, loc: Location) {
    const { params, body, env } = given;
    if (args.length !== params.length) throw new Unsupported(loc, 'Incorrect argument count');
    const scope = new Map(env);
    params.forEach(({ name, sort }, i) => {
      if (!this.fits(args[i]!, sort))
        throw new Unsupported(loc, 'Incorrect argument type for a function that is passed');
      scope.set(name, args[i]!);
    });
    const first = this.queries.length;
    const { arrays } = this;
    this.arrays = given.arrays;
    this.quantifierDepth++;
    try {
      const result = this.anyExpr(body, scope, path);
      for (let i = first; i < this.queries.length; i++)
        if (impure(this.queries[i]!)) throw new Unsupported(loc, 'Impure function argument');
      return result;
    } finally {
      this.quantifierDepth--;
      this.arrays = arrays;
    }
  }

  /** The result of a parameter that is a function. It has no assumptions, so that a quantifier can have one. */
  private apply(
    { name, sort, loc, args: given, fresh }: Extract<Expr, { kind: 'apply' }>,
    args: (Term | UnknownTerm)[],
    component = '',
  ): Term | UnknownTerm {
    // Nothing links two reads of a promise: an object with a `then` of its own can give another value each time.
    const read = fresh ? ` await ${this.nextSymbol()}` : '';
    const inputs = args.flatMap((arg, i) => {
      if (arg.sort === 'unknown') {
        // Keep every possible payload, including object and symbol identity.
        // Unused views may differ, which can only distinguish more applications.
        const { Int, Bool } = this.ctx;
        return [
          arg.tag,
          arg.identity ?? Int.val(0),
          arg.views.boolean?.z ?? Bool.val(false),
          arg.views.number?.z ?? this.ctx.Float.val(0, this.ctx.Float.sort64()),
          arg.views.bigint?.z ?? Int.val(0),
          arg.views.string?.z ?? stringLiteral(this.ctx, ''),
        ];
      }
      // A position such as `i` in `test(xs[i], i)` stays an integer, because the solver cannot search for a binary64 one.
      const value = (given[i] as { value?: number } | undefined)?.value;
      const literal = Number.isSafeInteger(value) && ({ sort: 'number', z: this.ctx.Int.val(value!) } as const);
      const whole = arg.sort === 'float64' && !this.fractional.has(`${i} ${name}`) && (arg.integer ?? literal);
      const input = whole || arg;
      // An integer has the sign of a zero apart.
      return input.sort === 'number' ? [input.z, minusZero(input)] : [input.z];
    });
    // A field such as `.id` is a function of the values of one type parameter, which a call can replace with another.
    const object = args.at(0);
    if (name.startsWith('.') && object?.sort !== 'generic')
      throw new Unsupported(
        loc,
        `A call gives the type parameter of this value the type ${object?.sort}, and the field ${name.slice(1)} of such a value is unknown. Call the function with a value of a type parameter that declares the field`,
      );
    const owner = object?.sort === 'generic' && name.startsWith('.') ? parameterOf(object.type) : '';
    const call = (part: string, result: AnySort) =>
      this.ctx.Function.declare(
        `#apply ${component}${part}${owner}${name}${read}`,
        ...inputs.map((z) => z.sort),
        result,
      ).call(...inputs);
    const { Int, Bool, Float, String } = this.ctx;
    if (sort === 'unknown') return unknownOf(this.ctx, (part, result) => call(part + ' ', result));
    if (isGeneric(sort)) return { sort: 'generic', type: sort, z: call('', Int.sort()) as Arith };
    if (sort === 'bigint') return { sort, z: call('', Int.sort()) as Arith };
    if (sort === 'boolean') return bool(call('', Bool.sort()) as Bool);
    if (sort === 'float64') return { sort, z: call('', Float.sort64()) as FP };
    if (sort === 'string') return { sort, z: call('', String.sort()) as Seq };
    if (sort !== 'number') throw new Unsupported(loc, 'Unsupported result of a function parameter');
    const any = call('', Int.sort()) as Arith;
    const z = this.ctx.If(safe(any), any, Int.val(0)) as Arith;
    return { sort, z, negativeZero: z.eq(0).and(call('-0 ', Bool.sort()) as Bool) };
  }

  // The object of a field access, which must not be null.
  private object(e: Expr, env: Env, path: Bool): ObjectTerm {
    const value = this.expr(e, env, path);
    if (value.sort !== 'object' || !this.heap) throw new Unsupported(e.loc, 'Expected an object');
    const page = e.kind === 'var' && this.functions.some((fn) => fn.page === e.name);
    this.notNull(value, page ? e.name + ' can be undefined' : 'The object can be null', e.loc, path);
    return value;
  }

  private notNull(value: ObjectTerm, message: string, loc: Location, path: Bool) {
    // Only a field, a result or a parameter that can be null leads to null.
    const places = [...this.heap!.fields, ...this.functions, ...this.functions.flatMap((fn) => fn.params)];
    if (!places.some(({ nullable }) => nullable)) return;
    const missing = this.heap!.isNull(value);
    // A checked call can connect files with unrelated nullable parameters. The heap
    // emits unconditional facts for concrete references. Reuse one only if that exact
    // fact is already in this query stream, without a path guard or a source contract.
    if (this.checkedFrames && !this.evidence && !this.quantifierDepth) {
      const present = missing.not();
      if (this.queries.some((q) => 'assume' in q && !q.source && q.assume.eqIdentity(present))) return;
    }
    this.queries.push({ loc, message, formula: path.and(missing) });
  }

  /** The statements that a body can run, also in the functions that it calls. */
  private *running(body: Stmt[], seen = new Set<string>()): Generator<Stmt> {
    yield* statements(body);
    for (const name of dependencies({ requires: [], ensures: [], body }).keys()) {
      if (seen.has(name)) continue;
      seen.add(name);
      yield* this.running(this.functions.find((fn) => fn.name === name)?.body ?? [], seen);
    }
  }

  /** Oblige something never to happen on this path. */
  private refuse(where: Bool | undefined, message: string, loc: Location, path: Bool) {
    if (where) this.queries.push({ loc, message, formula: path.and(where) });
  }

  /** Evaluate where the pairs are distinct. */
  private within<R>(pairs: readonly string[] | undefined, run: () => R) {
    return this.heap ? this.heap.within(pairs, run) : run();
  }

  private termSort(sort: Sort): Exclude<Term, GenericTerm>['sort'] {
    if (isMixed(sort)) throw new Error('Expected a sort without null or a type parameter');
    return sort === 'float32' ? 'float64' : sort;
  }

  private fits(term: AnyTerm | Coll, sort: Sort) {
    return isNullable(sort) || isGeneric(sort)
      ? (term.sort === 'nullable' || term.sort === 'generic') && term.type === sort
      : term.sort === (sort === 'float32' ? 'float64' : sort);
  }

  /** Make a symbolic value and only the facts its type supplies. The caller decides where those facts hold. */
  private arbitrary(type: Mixed, name: string, options?: DomainOptions): { term: AnyTerm; domain: Bool };
  private arbitrary(type: Sort, name: string, options?: DomainOptions): { term: AnyTerm; domain?: Bool };
  private arbitrary(type: Sort, name: string, options: DomainOptions = {}): { term: AnyTerm; domain?: Bool } {
    if (isMixed(type)) return this.mixedValue(type, name, options.given);
    const term = this.symbol(this.termSort(type), name);
    return { term, domain: this.scalarDomain(type, term, options) };
  }

  /** A callee result can already have a term from its effects or an exact integer postcondition. */
  private scalarDomain(type: Sort, term: AnyTerm, options: DomainOptions = {}): Bool | undefined {
    if (term.sort === 'number') return safe(term.z);
    if (term.sort === 'string')
      return options.given ? this.give(term) : options.callback ? lengthBound(term) : this.sized(term);
    if (type === 'float32' && term.sort === 'float64' && !options.skipRounding) return term.z.eq(fp.fround(term.z));
    return undefined;
  }

  /** An arbitrary value of a sort that has no single encoding, and what the sort says about it. */
  private mixedValue(type: Mixed, name: string, given = false): { term: AnyTerm; domain: Bool } {
    if (type === 'unknown') {
      const tag = this.ctx.Int.const(name);
      const string = this.symbol('string', name + 'string') as StringTerm;
      const views = {
        boolean: this.symbol('boolean', name + 'boolean'),
        number: this.symbol('float64', name + 'number'),
        bigint: this.symbol('bigint', name + 'bigint'),
        string,
      };
      const term: UnknownTerm = {
        sort: type,
        tag,
        views,
        identity: this.ctx.Int.const(name + 'identity'),
        wholeTimes: this.wholeTimes,
      };
      // Nothing reads the string of another type, so its length can have the limit too, which the solver finds simpler.
      const domain = this.ctx.And(tag.ge(0), tag.lt(tags.length), this.scalarDomain('string', string, { given })!);
      return { term, domain };
    }
    const { base, ...nil } = sortParts(type);
    if (isGeneric(base)) {
      const z = this.ctx.Int.const(name);
      return { term: { sort: 'generic', type, z }, domain: admitted(type, z) };
    }
    const flag = (key: 'null' | 'undefined') => (nil[key] ? this.ctx.Bool.const(name + key) : this.ctx.Bool.val(false));
    if (!base) {
      const missing = flag('undefined');
      const absent = flag('null');
      return {
        term: { sort: 'nullable', type: type as Nullable, null: absent, undefined: missing },
        domain: absent.neq(missing),
      };
    }
    const value = this.symbol(this.termSort(base), name);
    const term: NullableTerm = {
      sort: 'nullable',
      type: type as Nullable,
      null: flag('null'),
      undefined: flag('undefined'),
      value,
    };
    const facts = [term.null.and(term.undefined).not()];
    const fact = this.scalarDomain(base, value, { given });
    if (fact) facts.push(fact);
    return { term, domain: this.ctx.And(...facts) };
  }

  /** Evaluate an expression whose value goes where only this sort does: a cell, an entry or a field. */
  private content(e: Expr, sort: Sort, env: Env, path: Bool): AnyTerm {
    const value = this.anyExpr(e, env, path);
    if (!this.fits(value, sort)) throw new Unsupported(e.loc, 'Incorrect type of a stored value');
    return value;
  }

  /** A value that nothing reads, beside null or undefined. */
  private unread(sort: Sort, loc: Location, env: Env, path: Bool): Term {
    const zero = sort === 'boolean' ? false : sort === 'string' ? '' : sort === 'bigint' ? 0n : 0;
    return this.expr({ kind: 'literal', value: zero, floating: sort.startsWith('float'), loc }, env, path);
  }

  /** Change a value into one of a nullable sort or back. Oblige it not to be what the target leaves out. */
  private retype(e: Extract<Expr, { kind: 'convert' }>, source: AnyTerm, env: Env, path: Bool): AnyTerm {
    if (e.target === 'unknown') return this.untyped(source, e.loc);
    if (source.sort === 'unknown') return this.typed(e, source, env, path);
    const from = lifted(this.ctx, source);
    const to = sortParts(e.target);
    if (isGeneric(to.base)) return this.retypeGeneric(e, source, path);
    if (source.sort === 'generic') throw new Unsupported(e.loc, 'A type parameter has no conversion');
    for (const nil of ['null', 'undefined'] as const)
      if (!to[nil] && !this.ctx.isFalse(from[nil]))
        this.queries.push({
          loc: e.loc,
          message: e.message ?? `${named(e.operand)} can be ${nil}`,
          formula: path.and(from[nil]),
          missing: true,
        });
    let { value } = from;
    if (to.base && !value) value = this.unread(to.base, e.loc, env, path);
    else if (to.base && source.sort === 'nullable' && sortParts(source.type).base !== to.base) {
      const inner = new Map(env).set('#value', value!);
      const present = path.and(from.null.or(from.undefined).not());
      value = this.expr(
        { ...e, operand: { kind: 'var', name: '#value', loc: e.loc }, target: to.base as 'number' },
        inner,
        present,
      );
    }
    if (!isNullable(e.target)) return value!;
    return { sort: 'nullable', type: e.target, null: from.null, undefined: from.undefined, value: to.base && value };
  }

  /** A value as one that could be anything. */
  private untyped(source: AnyTerm, loc: Location): UnknownTerm {
    if (source.sort === 'unknown') return source;
    if (source.sort === 'generic') return anyValue(source);
    if (source.sort === 'object' || source.sort === 'number') throw new Unsupported(loc, 'Expected a scalar');
    const { null: isNull, undefined: isUndefined, value } = lifted(this.ctx, source);
    const [none, nothing] = [tags.indexOf('undefined'), tags.indexOf('null')].map((n) => this.ctx.Int.val(n));
    // Without a value, it is null or undefined.
    if (!value) return { sort: 'unknown', tag: this.ctx.If(isNull, nothing!, none!), views: {} };
    const name = value.sort === 'float64' ? 'number' : value.sort;
    const present = this.ctx.Int.val(tags.indexOf(name));
    return {
      sort: 'unknown',
      tag: source === value ? present : this.ctx.If(isNull, nothing!, this.ctx.If(isUndefined, none!, present)),
      views: { [name]: value },
    };
  }

  /** The value of an unknown term as one of a sort that does not admit everything. Oblige it to be one. */
  private typed(e: Extract<Expr, { kind: 'convert' }>, source: UnknownTerm, env: Env, path: Bool): AnyTerm {
    const { base, ...nil } = sortParts(e.target);
    if (base && !['float64', 'bigint', 'boolean', 'string'].includes(base))
      throw new Unsupported(e.loc, 'Expected a scalar');
    const name = base === 'float64' ? 'number' : base;
    const names = [name, nil.null && 'null', nil.undefined && 'undefined'].filter((x) => !!x) as string[];
    this.queries.push({
      loc: e.loc,
      message: e.message ?? `${named(e.operand)} can be something other than ${names.join(' or ')}`,
      formula: path.and(hasTag(source, ...names).not()),
    });
    const value = name && (source.views[name] ?? this.unread(base!, e.loc, env, path));
    if (!isNullable(e.target)) return value as Term;
    const flag = (tag: 'null' | 'undefined') => (nil[tag] ? hasTag(source, tag) : this.ctx.Bool.val(false));
    return {
      sort: 'nullable',
      type: e.target,
      null: flag('null'),
      undefined: flag('undefined'),
      ...(value && { value }),
    };
  }

  /** `===`, `!==` or Object.is where an operand can be anything. The others compare with null and undefined. */
  private compareUnknown(
    e: Extract<Expr, { kind: 'binary' }>,
    left: AnyTerm,
    right: AnyTerm,
    env: Env,
    path: Bool,
  ): Term {
    const { op, loc } = e;
    const [a, b] = [this.untyped(left, loc), this.untyped(right, loc)];
    let same: Bool;
    if (op === '==' || op === '!=') {
      if (![left, right].some((side) => side.sort === 'nullable' && !side.value))
        throw new Unsupported(loc, 'Unsupported operator ' + op);
      same = hasTag(a, 'null', 'undefined').and(hasTag(b, 'null', 'undefined'));
    } else if (op === '===' || op === '!==' || op === 'is') {
      same = a.tag.eq(b.tag);
      for (const [tag, view] of Object.entries(a.views)) {
        const other = b.views[tag];
        if (!other) continue;
        const scope = new Map(env).set('#left', view).set('#right', other);
        const operand = (name: string): Expr => ({ kind: 'var', name, loc });
        const equal: Expr = {
          kind: 'binary',
          op: op === 'is' ? op : '===',
          left: operand('#left'),
          right: operand('#right'),
          loc,
        };
        same = same.and(hasTag(a, tag).implies(predicate(this.expr(equal, scope, path.and(hasTag(a, tag))), loc)));
      }
      if (a.identity && b.identity)
        same = same.and(hasTag(a, 'symbol', 'function', 'object').implies(a.identity.eq(b.identity)));
    } else throw new Unsupported(loc, 'Unsupported operator ' + op);
    return bool(op.startsWith('!') ? same.not() : same);
  }

  /** A question about the type of a value, or whether a global exists. */
  private typeTest(e: Extract<Expr, { kind: 'test' }>, env: Env, path: Bool): Bool {
    // The set of global names stays the same while a checked function runs.
    if (!e.operand) return this.ctx.Bool.const('#defined ' + e.of);
    const value = this.untyped(this.anyExpr(e.operand, env, path), e.loc);
    if (e.test === 'typeof') return e.of === 'object' ? hasTag(value, 'object', 'null') : hasTag(value, e.of);
    return classTest(value, e.test, e.of);
  }

  /** Use integer time values for changes to Dates, differences and comparisons. */
  private wholeTimes = false;
  /** A loop measure converts a float64 with BigInt, so values that are stated to be whole become integers. */
  private wholeMeasure = false;
  private comparesDateCalls = false;
  private usesDates = false;
  private readonly radixTexts = new Map<number, RadixText>();
  private readonly hexLiterals = new Set<string>();
  private readonly decimalLiterals = new Set<string>();
  private readonly caseLiterals = new Set<string>();
  private readonly utcLiterals = new Map<string, number>();
  /** A bounded set of integer thresholds for truncated setters and rounded interpolation. */
  private readonly comparisonBounds = new Set<number>([0]);
  /** Literal factors at which to evaluate the rounded floor of a product. */
  private readonly unitSamples = new Set<number>();
  /** Whether a safe integer in a `number` parameter can be an integer for the solver too, and whether one is. */
  readonly integers = { allowed: true, used: false };
  /**
   * Whether to state what the digits and the sign of a text say about its number, and whether some text has one. A number
   * is `printed` where a text is made from it.
   */
  readonly digits = { allowed: false, used: false, printed: false };
  /** Whether each index of a code unit, and each number of a new one, has to be an integer with a code unit. */
  readonly unitIndexes = { exact: true };
  /** The calls of `charCodeAt` whose result is a float64, so that it can be NaN. */
  private readonly floatUnits = new Set<Expr>();
  /** The function that the queries are about. */
  private checking!: Fn;
  /** An integer that the assumption determines for the value of a term. */
  private readonly defined = {
    time: new Map<number, Arith>(),
    cut: new Map<number, Arith>(),
    civil: new Map<number, Civil & { day: Arith }>(),
  };
  private define<T>(known: Map<number, T>, { z }: { z: FP | Arith }, make: () => [T, Bool]): T {
    const previous = known.get(z.id());
    if (previous) return previous;
    const [value, assume] = make();
    known.set(z.id(), value);
    this.queries.push({ assume });
    return value;
  }

  /** The integer of a value, if it is a time value, is calculated from one or is a safe integer. */
  private whole(x: fp.FloatTerm): fp.Whole | undefined {
    const known = fp.wholeOf(x);
    // An assumption in a quantifier could depend on its variable.
    if (known || !x.time || this.quantifierDepth) return known;
    const valid = fp.classify('isNaN', x).not();
    const z = this.define(this.defined.time, x, () => {
      const n = this.ctx.Int.const('#time' + this.nextSymbol());
      const exact = x.z.eq(fp.promote(n));
      // A Date comparison can follow from a shared clipped value alone.
      // Free the conversion only for the unsat retry. Keep the defining
      // equality for concrete witnesses, as well as the valid-time guard.
      if (this.comparesDateCalls) this.relaxed.push([exact, this.ctx.Bool.const('#timeConversion' + n.id())]);
      return [n, valid.implies(exact.and(inRange(n)))];
    });
    return { valid, z, limit: maxTime };
  }

  /** §7.1.7 ToUint32. For a float64 that is not a safe integer, mainly the range is known. */
  private uint32(x: IntegerTerm | fp.FloatTerm): Arith {
    const { ctx } = this;
    const literal = x.sort === 'float64' ? fp.constant(x.z) : undefined;
    if (literal !== undefined) return ctx.Int.val(literal >>> 0);
    const known = x.sort === 'float64' ? x.integer : x;
    if (known)
      return ctx.isIntVal(known.z) ? ctx.Int.val(BigInt.asUintN(32, known.z.value())) : (known.z.mod(2 ** 32) as Arith);
    const given = x as fp.FloatTerm;
    const whole = this.whole(given);
    const integral = whole ? whole.valid.and(safe(whole.z)) : this.isSafe(given);
    const integer = whole ? whole.z : this.projected(given);
    // oxlint-disable-next-line unicorn/no-array-sort
    const result = ctx.Function.declare('#ToUint32', given.z.sort, ctx.Int.sort()).call(given.z) as Arith;
    const none = given.z
      .isNaN()
      .or(given.z.isInf())
      .or(given.z.gt(-1).and(given.z.lt(1)));
    this.queries.push({ assume: result.ge(0).and(result.lt(2 ** 32)) });
    this.queries.push({ assume: integral.implies(result.eq(integer.mod(2 ** 32))) });
    this.queries.push({ assume: none.implies(result.eq(0)) });
    return result;
  }

  /** The date of a time in UTC. */
  private civil(time: Arith): Civil {
    const day = dayOf(time);
    if (this.ctx.isIntVal(time)) {
      const date = new Date(Number(time.value()));
      if (Number.isFinite(+date)) {
        const { Int } = this.ctx;
        return {
          year: Int.val(date.getUTCFullYear()),
          month: Int.val(date.getUTCMonth()),
          date: Int.val(date.getUTCDate()),
        };
      }
    }
    const { civil: dates } = this.defined;
    return this.define(dates, { z: time }, () => {
      const id = this.nextSymbol();
      const { Int } = this.ctx;
      const date = {
        year: Int.const('#year' + id),
        month: Int.const('#month' + id),
        date: Int.const('#date' + id),
        day,
      };
      const others = [...dates.values()].map((other) => sameDay(day, date, other.day, other));
      const made = this.made.get(time.id());
      return [
        date,
        this.ctx.And(isCivil(day, date), ...others, ...(made ? [made.when.implies(madeFrom(date, made.from))] : [])),
      ];
    });
  }
  /** The date that a setter asked for, by the time that it made. */
  private readonly made = new Map<number, { when: Bool; from: Civil }>();

  /** Compare the number of a text of digits with a whole number in integer arithmetic. */
  private compareDigits(op: string, a: fp.FloatTerm, b: fp.FloatTerm): Bool | undefined {
    if (!a.digits && !b.digits) return;
    const { ctx } = this;
    const yes = ctx.Bool.val(true);
    const [x, y] = [a, b].map((t) => (t.digits ? { ...t.digits, valid: yes, minusZero: undefined } : this.whole(t)));
    const rest = fp.compare(op, a.z, b.z);
    if (!x || !y || !rest) return;
    const valid = x.valid.and(y.valid);
    const zero = ctx.Or(...[x, y].flatMap((t) => t.minusZero ?? []));
    const equal = valid.and(x.z.eq(y.z));
    const tests: Record<string, Bool> = {
      '===': equal,
      '!==': equal.not(),
      is: equal.and(zero.not()),
      '<': valid.and(x.z.lt(y.z)),
      '<=': valid.and(x.z.le(y.z)),
      '>': valid.and(x.z.gt(y.z)),
      '>=': valid.and(x.z.ge(y.z)),
    };
    const when = ctx.And(...[a, b].flatMap((t) => t.digits?.when ?? []));
    return tests[op] && ctx.If(when, tests[op], rest);
  }

  /** Compare or calculate with a time value in integer arithmetic. The other side can be a safe integer. */
  private wholes(op: string, a: fp.FloatTerm, b: fp.FloatTerm): Bool | fp.Whole | undefined {
    if (!a.whole && !b.whole) return;
    const [x, y] = [this.whole(a), this.whole(b)];
    if (!x || !y) return;
    const valid = x.valid.and(y.valid);
    const zero = (t: fp.Whole) => t.minusZero ?? this.ctx.Bool.val(false);
    const rounded = (t: fp.Whole) => t.limit > Number.MAX_SAFE_INTEGER;
    if (op === '*' && !rounded(x) && !rounded(y)) {
      const factor = fp.constant(b.z);
      if (factor !== undefined && factor > 0 && Number.isSafeInteger(x.limit * factor))
        return { valid, z: x.z.mul(factor), limit: x.limit * factor, minusZero: x.minusZero };
    }
    if (op === '+' || op === '-') {
      if (rounded(x) || rounded(y)) return;
      // -0 - 0 and -0 + -0 are -0, and every other sum or difference of these is 0 or not zero.
      const other = op === '+' ? zero(y) : y.z.eq(0).and(zero(y).not());
      return {
        valid,
        z: op === '+' ? x.z.add(y.z) : x.z.sub(y.z),
        limit: x.limit + y.limit,
        minusZero: x.minusZero?.and(other),
      };
    }
    const bothRounded = rounded(x) && rounded(y);
    if (bothRounded && op !== 'is') return;
    if (op === 'is') {
      const equal = valid.and(x.z.eq(y.z)).and(zero(x).eq(zero(y)));
      const same = equal.or(x.valid.or(y.valid).not());
      if (!bothRounded) return same;
      // Equal exact differences give identical rounded results. Distinct
      // differences outside the safe range can also round to the same
      // value, so keep the floating comparison for that case.
      const test = a.z.eq(b.z);
      if (!this.quantifierDepth) this.relaxed.push([test, this.ctx.Bool.const('#rounded' + this.relaxed.length)]);
      return same.or(test);
    }
    if (op === '!==') return valid.and(x.z.eq(y.z)).not();
    const comparison = compareIntegers(op, x.z, y.z);
    return comparison && valid.and(comparison);
  }

  /** The same comparison of the bits suits sums of masked numbers, as in a bit count. Only a proof uses it. */
  private alsoWords(op: string, a: IntegerTerm, b: IntegerTerm, comparison: Bool) {
    if (this.quantifierDepth || ![a, b].some((x) => x.word?.origin === 'mixed')) return;
    const same = compareWords(op, a, b, true);
    if (same && !same.eqIdentity(comparison)) this.relaxed.push([comparison, same]);
  }

  /**
   * Whether a remainder is zero, without its sign. The sign of a converted float64 takes many steps to find, and then
   * the solver no longer sees that a multiple of 400 is a multiple of 4.
   */
  private compareRemainder(op: string, a: Arith, b: Arith): Bool | undefined {
    if (op !== '===' && op !== '!==') return;
    const isZero = (z: Arith) => this.ctx.isIntVal(z) && z.value() === 0n;
    const zero = isZero(b) ? this.remainders.get(a.id())?.zero : isZero(a) && this.remainders.get(b.id())?.zero;
    if (zero) return op === '===' ? zero : zero.not();
  }

  /** An argument of a setter as an integer, whether it is finite, and whether it is small enough to calculate with. */
  private dateArgument(x: fp.FloatTerm, most: number): { finite: Bool; small?: Bool; z: Arith } {
    const { ctx } = this;
    const literal = fp.constant(x.z);
    if (literal !== undefined) {
      const small = Math.abs(literal) <= most;
      return {
        finite: ctx.Bool.val(Number.isFinite(literal)),
        small: small ? undefined : ctx.Bool.val(false),
        z: ctx.Int.val(small ? Math.trunc(literal) : 0),
      };
    }
    const fits = (z: Arith) => z.ge(-most).and(z.le(most));
    const whole = this.whole(x);
    if (whole)
      return {
        finite: whole.valid,
        small: whole.limit <= most ? undefined : fits(whole.z),
        z: whole.z,
      };
    const small = x.z.abs().le(most);
    const z = this.define(this.defined.cut, x, () => {
      const n = ctx.Int.const('#cut' + this.nextSymbol());
      const cut = fp.math(ctx, 'trunc', [x.z])!;
      const largest = maxArgument.other;
      const equal = fp.compare('===', cut, fp.promote(n))!.and(n.ge(-largest)).and(n.le(largest));
      // Both signed zeros are the same integer component.
      const holds = ctx.If(x.z.abs().lt(1), n.eq(0), equal);
      // Truncation is monotone and fixes every integer threshold. A
      // strict bound stays strict on the side away from zero. These
      // facts hold for any threshold, even from an unrelated guard.
      this.relaxed.push([holds, ctx.Bool.const('#truncated' + n.id())]);
      const bounds = [...this.comparisonBounds].flatMap((k) => [
        x.z.ge(k).implies(n.ge(k)),
        x.z.le(k).implies(n.le(k)),
        ...(k > 0 ? [x.z.lt(k).implies(n.lt(k))] : k < 0 ? [x.z.gt(k).implies(n.gt(k))] : []),
      ]);
      this.relaxFacts.push(holds.implies(ctx.And(...bounds)));
      return [n, x.z.abs().le(largest).implies(holds)];
    });
    return { finite: fp.classify('isFinite', x), small, z };
  }

  /** The offset of some time zone at some time. Zones change, and a change can skip or repeat a time. */
  private offset(): Arith {
    const seconds = this.ctx.Int.const('#offset' + this.nextSymbol());
    const most = maxOffset / 1000;
    this.queries.push({ assume: seconds.ge(-most).and(seconds.le(most)) });
    return seconds.mul(1000);
  }

  /** A time value, made of a term for each of its parts. */
  private timeFrom(part: (name: string, sort: AnySort) => AnyExpr): fp.FloatTerm {
    const { Bool, Float, Int } = this.ctx;
    if (!this.wholeTimes) return fp.dateTime(part('parsed', Float.sort64()) as FP);
    const z = part('#time', Int.sort()) as Arith;
    const valid = (part('#valid', Bool.sort()) as Bool).and(inRange(z));
    return { ...fp.fromWhole({ valid, z, limit: maxTime }), time: true };
  }

  /** Any time value. */
  private someTime(): fp.FloatTerm {
    const id = this.nextSymbol();
    return this.timeFrom((name, sort) => this.ctx.Const(name + id, sort));
  }

  /** The time value of a Date that the function makes, after a setter or from its parts in local time. */
  private setDate(e: Extract<Expr, { of: 'get' | 'set' }>, date: fp.Whole, env: Env, path: Bool): fp.FloatTerm {
    const { ctx } = this;
    const utc = e.name.startsWith('UTC');
    const name = utc ? e.name.slice(3) : e.name;
    const args = e.args.map((arg, i) =>
      this.dateArgument(this.expr(arg, env, path) as fp.FloatTerm, maxArgument[(setters[name] ?? parts)[i]!]),
    );
    // The host uses the offset before a change for a local time that the change skips or repeats. So a local setter is
    // one in UTC between two offsets, which can differ.
    const local = utc ? date.z : date.z.add(this.offset());
    // Only this setter gives a valid time to a Date that has none.
    const revives = name === 'FullYear';
    const from = revives ? ctx.If(date.valid, local, ctx.Int.val(0)) : local;
    const integers = args.map(({ z }) => z);
    const clock = name === 'Parts' ? timeOfParts(integers) : setClock(name, from, integers);
    const calendar = clock ? undefined : setCalendar(name, from, integers, this.civil(from));
    const made = clock ?? calendar!.time;
    const time = utc ? made : made.sub(this.offset());
    const finite = ctx.And(...args.map((x) => x.finite), ...(revives ? [] : [date.valid]));
    const limits = args.flatMap((x) => x.small ?? []);
    const small = ctx.And(...limits);
    let whole = { valid: inRange(time), z: time };
    if (limits.length) {
      // Nothing is known of the time for a larger argument, except that it is a time value.
      const { valid, z } = this.whole(this.someTime())!;
      whole = { valid: ctx.If(small, whole.valid, valid), z: ctx.If(small, time, z) };
    }
    if (utc && calendar) this.made.set(whole.z.id(), { when: small, from: calendar.from });
    return fp.fromWhole({ valid: finite.and(whole.valid), z: whole.z, limit: maxTime });
  }

  /** The value of a getter. Calculating with each month, day or hour spares the solver the rounding. */
  private dateField(name: string, known: { valid: Bool; z: Arith }): fp.FloatTerm {
    const whole = { ...known, limit: maxField };
    const { valid, z } = whole;
    if (!Object.hasOwn(values, name)) return fp.fromWhole(whole);
    const [from, to] = values[name]!;
    const choices = Array.from({ length: to - from + 1 }, (_, i) => ({
      test: valid.and(z.eq(from + i)),
      value: from + i,
    }));
    return { ...fp.choose(this.ctx, choices), nanCondition: valid.not(), finiteCondition: valid, whole };
  }

  /** The time value of `new Date(x)` for a literal or an integer. */
  private clipped({ z, integer, whole }: fp.FloatTerm): fp.Whole | undefined {
    // An exact integral shift of a date only needs the range check. TimeClip turns either zero into +0.
    if (whole && whole.limit <= Number.MAX_SAFE_INTEGER)
      return { valid: whole.valid.and(inRange(whole.z)), z: whole.z, limit: maxTime };
    const literal = fp.constant(z);
    const { Int, Bool } = this.ctx;
    if (literal === undefined) return integer && { valid: inRange(integer.z), z: integer.z, limit: maxTime };
    const time = +new Date(literal);
    return { valid: Bool.val(!Number.isNaN(time)), z: Int.val(time || 0), limit: maxTime };
  }

  /** The time value of a Date, or of `new Date(x)`. */
  private dateValue(e: Extract<Expr, { kind: 'date' }>, env: Env, path: Bool): fp.FloatTerm {
    if (e.of === 'own' || e.of === 'get' || e.of === 'set') {
      const operand = this.expr(e.operand, env, path) as fp.FloatTerm;
      // Nothing says that the value after a loop is a time value.
      const date = operand.whole || operand.time ? operand : fp.dateTime(operand.z);
      const whole = this.whole(date);
      if (!whole) throw new Unsupported(e.loc, 'A Date that the function makes is unsupported in a quantifier');
      if (e.of === 'set') return this.setDate(e, whole, env, path);
      if (e.of !== 'get') return { ...date, whole };
      const z = field(e.name, whole.z, () => this.civil(whole.z));
      if (!z) throw new Unsupported(e.loc, 'Unknown getter ' + e.name);
      return this.dateField(e.name, { valid: whole.valid, z });
    }
    const value = this.untyped(this.anyExpr(e.operand, env, path), e.loc);
    const date = isDate(value);
    const kinds = e.of === 'new' ? ['number', 'string'] : [];
    this.queries.push({
      loc: e.loc,
      message: `${named(e.operand)} can be something other than ${kinds.length ? 'a number, a string or a Date' : 'a Date'}`,
      formula: path.and(date.or(hasTag(value, ...kinds)).not()),
    });
    let time = timeOf(value);
    if (e.of === 'time') return time;
    const choose = (kind: string, x: fp.FloatTerm) => ({
      ...select<fp.FloatTerm>(this.ctx, hasTag(value, kind), x, time, e.loc),
      time: true,
    });
    if (value.views.string) {
      // Preserve a canonical literal's integer timestamp instead of asking the solver to recover
      // it from a conditional binary64 parse before doing calendar arithmetic.
      const input = e.operand.kind === 'convert' ? e.operand.operand : e.operand;
      if (this.wholeTimes && input.kind === 'literal' && typeof input.value === 'string') {
        const ms = utcLiteral(input.value);
        if (ms !== undefined)
          return {
            ...fp.fromWhole({ valid: this.ctx.Bool.val(true), z: this.ctx.Int.val(ms), limit: maxTime }),
            time: true,
          };
      }
      // Other strings may use the time zone of the host. It stays the same for a whole run, so equal texts give equal
      // times, but nothing is known of the zone or of the format.
      const text = (value.views.string as StringTerm).z;
      let parsed = this.timeFrom((name, sort) => this.ctx.Function.declare(name + 'Text', text.sort, sort).call(text));
      for (const [literal, milliseconds] of this.utcLiterals) {
        const known = fp.floating(this.ctx.Float.val(milliseconds, this.ctx.Float.sort64()));
        const match = text.eq(stringLiteral(this.ctx, literal));
        parsed = select<fp.FloatTerm>(this.ctx, match, known, parsed, e.loc);
      }
      time = choose('string', parsed);
    }
    const number = value.views.number as fp.FloatTerm | undefined;
    if (!number) return time;
    // TimeClip leaves an existing time value (including an invalid Date's NaN) unchanged.
    if (number.time) return this.ctx.isIntVal(value.tag) ? number : choose('number', number);
    const same = number.unchangedTime;
    const clip = fp.timeClip(number.z);
    const clipped = { ...fp.floating(same ? this.ctx.If(same.when, same.time, clip) : clip), time: true };
    const whole = this.wholeTimes ? (this.clipped(number) ?? this.whole(clipped)) : undefined;
    const given = whole ? fp.fromWhole(whole) : clipped;
    return this.ctx.isIntVal(value.tag) ? given : choose('number', given);
  }

  private unknownLength(e: Extract<Expr, { kind: 'lengthOf' }>, env: Env, path: Bool): UnknownTerm {
    const { loc } = e;
    const value = this.untyped(this.anyExpr(e.operand, env, path), loc);
    const length = lengthOf(value);
    this.queries.push({
      loc,
      message: `${named(e.operand)} can be null or undefined`,
      formula: path.and(hasTag(value, 'null', 'undefined')),
      lengthRead: { value, length, path },
    });
    const own = length.views.number as fp.FloatTerm;
    if (e.array && !this.quantifierDepth) {
      const real = this.ctx.And(hasTag(length, 'number'), this.isSafe(own), own.z.ge(0), own.z.le(maxLength));
      this.queries.push({ assume: classTest(value, 'isArray', 'Array').implies(real) });
    }
    const text = value.views.string;
    if (!text) return length;
    const units: Expr = { kind: 'string', method: 'length', args: [{ kind: 'var', name: '#text', loc }], loc };
    const scope = new Map(env).set('#text', text);
    const isText = hasTag(value, 'string');
    const count = this.expr({ kind: 'convert', target: 'float64', operand: units, loc }, scope, path.and(isText));
    // An assumption in a quantifier could depend on its variable.
    if (this.quantifierDepth) return select(this.ctx, isText, this.untyped(count, loc), length, loc);
    const { z } = count as fp.FloatTerm;
    // The conversion of the length to binary64 is hard for the solver, and few proofs need more than this.
    const whole = this.isSafe(own).and(own.z.ge(0));
    const short = isText.and(lengthBound(text as StringTerm));
    this.queries.push({ assume: short.implies(whole.and(own.z.eq(z))) });
    this.relaxed.push([z, this.ctx.Float.const('#count' + z.id(), this.ctx.Float.sort64())]);
    return length;
  }

  /** A new Date with a time value. Nothing says that it is another object than any other. */
  private newDate(e: Extract<Expr, { kind: 'date' }>, env: Env, path: Bool): AnyTerm {
    const time = this.expr(e.operand, env, path) as fp.FloatTerm;
    const { Int } = this.ctx;
    const made: UnknownTerm = {
      sort: 'unknown',
      tag: Int.val(tags.indexOf('object')),
      views: {},
      identity: Int.const('#made' + this.nextSymbol()),
      wholeTimes: this.wholeTimes,
    };
    const own = timeOf(made);
    const same = (this.wholes('is', own, time) as Bool | undefined) ?? own.z.eq(time.z);
    this.queries.push({ assume: isDate(made).and(same) });
    return made;
  }

  /**
   * The same between sorts with one type parameter. It can stand for null or undefined itself, so only a value that the
   * source has beside it, and the target has not, is refused.
   */
  private retypeGeneric(e: Extract<Expr, { kind: 'convert' }>, source: AnyTerm, path: Bool): GenericTerm {
    const [to, from] = [
      sortParts(e.target),
      source.sort === 'nullable' || source.sort === 'generic' ? sortParts(source.type) : undefined,
    ];
    if (!from || (from.base && from.base !== to.base))
      throw new Unsupported(e.loc, 'Expected a value of a type parameter');
    const { null: isNull, undefined: isUndefined } = lifted(this.ctx, source);
    for (const [nil, holds] of [
      ['null', isNull],
      ['undefined', isUndefined],
    ] as const)
      if (from[nil] && !to[nil])
        this.queries.push({
          loc: e.loc,
          message: `${named(e.operand)} can be ${nil}`,
          formula: path.and(holds),
          missing: true,
        });
    const z =
      source.sort === 'generic'
        ? source.z
        : this.ctx.If(isNull, this.ctx.Int.val(special.null), this.ctx.Int.val(special.undefined));
    return { sort: 'generic', type: e.target, z };
  }

  /** `===`, `!==`, `==`, `!=` or Object.is where an operand can be null or undefined. Both are evaluated by now. */
  private compareNullable(
    e: Extract<Expr, { kind: 'binary' }>,
    left: AnyTerm,
    right: AnyTerm,
    env: Env,
    path: Bool,
  ): Term {
    const { op, loc } = e;
    if (!/^(?:[!=]==?|is)$/.test(op)) throw new Unsupported(loc, 'Expected a value, not null or undefined');
    const [a, b] = [lifted(this.ctx, left), lifted(this.ctx, right)];
    const missing = (x: typeof a) => x.null.or(x.undefined);
    let same =
      op === '==' || op === '!=' ? missing(a).and(missing(b)) : a.null.and(b.null).or(a.undefined.and(b.undefined));
    if (a.value && b.value) {
      const scope = new Map(env).set('#left', a.value).set('#right', b.value);
      const operand = (name: string): Expr => ({ kind: 'var', name, loc });
      // A literal keeps the comparison simple for the solver.
      const literal = e.right.kind === 'literal' || floatingLiteral(e.right) !== undefined;
      const other = literal && right.sort !== 'nullable' ? e.right : operand('#right');
      const equal: Expr = { kind: 'binary', op: op === 'is' ? op : '===', left: operand('#left'), right: other, loc };
      const present = missing(a).or(missing(b)).not();
      same = same.or(present.and(predicate(this.expr(equal, scope, path.and(present)), loc)));
    }
    return bool(op.startsWith('!') ? same.not() : same);
  }

  /** Whether JavaScript takes a value for true in a condition. */
  private truth(term: AnyTerm, loc: Location, env: Env, path: Bool): Bool {
    if (term.sort === 'unknown')
      return this.ctx.Or(
        hasTag(term, 'symbol', 'function', 'object'),
        ...Object.entries(term.views).map(([tag, view]) => hasTag(term, tag).and(this.truth(view, loc, env, path))),
      );
    const { null: isNull, undefined: isUndefined, value } = lifted(this.ctx, term);
    if (!value) return this.ctx.Bool.val(false);
    let holds: Bool;
    if (value.sort === 'boolean') holds = value.z;
    else {
      const floating = value.sort === 'float64';
      const zero = value.sort === 'string' ? '' : value.sort === 'bigint' ? 0n : 0;
      const left: Expr = { kind: 'var', name: '#value', loc };
      const test: Expr = {
        kind: 'binary',
        op: '!==',
        left,
        right: { kind: 'literal', value: zero, floating, loc },
        loc,
      };
      holds = predicate(this.expr(test, new Map(env).set('#value', value), path), loc);
      if (floating) holds = holds.and(fp.classify('isNaN', value).not());
    }
    return term.sort === 'nullable' ? isNull.or(isUndefined).not().and(holds) : holds;
  }

  private symbol(sort: Exclude<Term, GenericTerm>['sort'], name: string): Term {
    if (sort === 'object') return { sort, z: reference(this.ctx, name) };
    if (sort === 'boolean') return bool(this.ctx.Bool.const(name));
    if (sort === 'float64') return fp.floating(this.ctx.Float.const(name, this.ctx.Float.sort64()));
    if (sort === 'string') return this.stored({ sort, z: this.ctx.String.const(name) }, this.ctx.Bool.val(true));
    const z = this.ctx.Int.const(name);
    return {
      sort,
      z,
      negativeZero: sort === 'number' ? z.eq(0).and(this.ctx.Bool.const(name + 'MinusZero')) : undefined,
    };
  }

  /** A quotient of two integers without its rounding, which is only needed where they are not equal and neither is 0. */
  private ratio(a: IntegerTerm, b: IntegerTerm, quotient: FP): FP {
    const { Float } = this.ctx;
    const sort = Float.sort64();
    const zero = this.ctx.If(minusZero(a).xor(b.z.lt(0)), Float.zero(sort, true), Float.zero(sort));
    const other = this.ctx.If(a.z.eq(b.z), Float.val(1, sort), Float.const('#ratio' + quotient.id(), sort));
    return this.ctx.If(b.z.eq(0), quotient, this.ctx.If(a.z.eq(0), zero, other));
  }

  /** What the bits of a float64 say in place of a known integer. See `Problem.rounded`. */
  private orFree<T extends Bool | Arith>(bits: T, free: T): T {
    if (!this.quantifierDepth) this.rounded.push([bits, free]);
    return bits;
  }

  // Totalize the projection outside the guarded safe range. The conversion
  // obligation still rejects every reachable non-integer or out-of-range input.
  private project(x: FP, partial = false): Arith {
    return fp.each(x, (value) => {
      const known = fp.constant(value);
      if (Number.isSafeInteger(known)) return this.ctx.Int.val(known!);
      const n = this.ctx.ToInt(value.toReal());
      const cut = this.ctx.If(safe(n), n, this.ctx.Int.val(0));
      if (!partial) return cut;
      const whole = fp.promoted(value);
      const rest = this.orFree(cut, this.ctx.Int.const('#cut' + value.id()));
      return whole ? this.ctx.If(safe(whole), whole, rest) : rest;
    });
  }

  private readonly slicePositions = new Map<string, { x: FP; length: Arith; z: Arith }>();
  /**
   * The start or end of `slice` in an array of `length` elements. An input of type float64, or its sum with an integer,
   * can be any number unless the code tests that it is an integer. JavaScript cuts off its fraction, takes 0 for NaN and
   * then the nearest position (ECMA-262 §7.1.5 and §23.1.3.28).
   */
  private slicePosition(e: Expr, length: Arith, env: Env, path: Bool): Arith {
    if (e.kind !== 'convert' || e.target !== 'number' || this.quantifierDepth)
      return slicePosition(this.expr(e, env, path).z as Arith, length);
    const { ctx } = this;
    const given = this.anyExpr(e.operand, env, path);
    const own = given.sort === 'float64' && !fp.wholeOf(given) && !given.time ? fp.shifted(given.z) : undefined;
    if (!own || this.checked(own.input) || this.integerTests.has(own.input.id())) {
      const scope = new Map(env).set('#position', given);
      // Messages use the name of a variable.
      const operand: Expr =
        e.operand.kind === 'var' ? e.operand : { kind: 'var', name: '#position', loc: e.operand.loc };
      return slicePosition(this.expr({ ...e, operand }, scope, path).z as Arith, length);
    }
    const { z: x } = given as fp.FloatTerm;
    const key = `${x.id()} ${length.id()}`;
    const known = this.slicePositions.get(key);
    if (known) return known.z;
    const z = ctx.Int.const('#position' + this.nextSymbol());
    this.slicePositions.set(key, { x, length, z });
    const size = fp.promote(length);
    const whole = fp.math(ctx, 'trunc', [x])!;
    // Few proofs need these conversions, and they are hard for the solver.
    const same = (position: Arith) => {
      const test = fp.compare('===', fp.promote(position), whole)!;
      this.relaxed.push([test, ctx.Bool.const('#cutPosition' + this.relaxed.length)]);
      return test;
    };
    const facts = ctx.And(
      z.ge(0),
      z.le(length),
      // A sum with an integer rounds to a number on the same side of the length, because the length is a binary64 value.
      own.input.ge(fp.promote(length.sub(own.by))).implies(z.eq(length)),
      x.ge(size).eq(z.eq(length)).or(length.eq(0)),
      x.le(size.neg()).implies(z.eq(0)),
      x.ge(1).or(x.le(-1)).or(z.eq(0)),
      // The first and last positions, without a conversion
      ...[1, 2, 3].flatMap((n) => [
        x
          .ge(n)
          .and(x.lt(n + 1))
          .implies(z.eq(ctx.If(length.lt(n), length, ctx.Int.val(n)))),
        x
          .le(-n)
          .and(x.gt(-n - 1))
          .implies(z.eq(ctx.If(length.lt(n), ctx.Int.val(0), length.sub(n)))),
      ]),
      x.ge(1).and(x.lt(size)).implies(same(z)),
      x
        .le(-1)
        .and(x.gt(size.neg()))
        .implies(same(z.sub(length))),
    );
    this.queries.push({ assume: length.ge(0).and(length.le(maxLength)).implies(facts) });
    return z;
  }

  /**
   * A float64 value as an integer, which it is unless `unsafe` holds. It is `needed` where the declared type of the value
   * can help the proof.
   */
  private integerFrom(source: fp.FloatTerm, path: Bool): { integer: IntegerTerm; unsafe?: Bool; needed?: boolean } {
    if (source.integer) return { integer: source.integer };
    if (source.quotient) {
      const { dividend, divisor } = source.quotient;
      // By integerQuotient, a non-integral ratio of safe integers cannot round to an integer.
      const unsafe = divisor.z.eq(0).or(dividend.z.mod(divisor.z).neq(0));
      return { integer: integerQuotient(this.ctx, 'trunc', dividend, divisor), unsafe, needed: true };
    }
    const { z: value } = source;
    const whole = this.whole(source);
    if (whole) {
      const { valid, z, minusZero: negativeZero } = whole;
      return { integer: { sort: 'number', z, original: value, negativeZero }, unsafe: valid.and(safe(z)).not() };
    }
    const negativeZero = value.isZero().and(value.isNegative());
    // A sum or product of safe integers cannot round back into the safe range from outside it.
    const exact = source.product?.factor.integer
      ? source.product.factor.integer.z.mul(source.product.bound.z)
      : source.sum?.z;
    if (exact) {
      const z = exact;
      // Keep the exact integer for the sign test of a later remainder.
      // Reconstructing it from binary64 can exhaust the solver budget.
      return { integer: { sort: 'number', z, negativeZero }, unsafe: safe(z).not(), needed: true };
    }
    const product = this.quantifierDepth ? undefined : source.floorProduct;
    const guard =
      product &&
      product.factor.z.ge(0).and(product.factor.z.le(1)).and(safe(product.bound.z)).and(product.bound.z.ge(0));
    let projected = this.projected(source);
    if (product && guard) {
      // RNE multiplication is monotone: 0 <= t <= 1 and a safe
      // nonnegative integer n imply 0 <= floor(t*n) <= n. The fresh
      // integer over-approximates that result; all other inputs retain
      // the exact floating-point projection and conversion check.
      // For t < 1 and n >= 1, the result is below n: t is at most 1 - 2^-53, so t*n is at most n - n/2^53. For
      // n = 2^k, that is the next binary64 value below n. For 2^k < n < 2^(k+1), n/2^53 is more than half of the
      // step 2^(k-52) below n, so t*n rounds to at most n - 2^(k-52).
      const abstract = this.ctx.Int.const('#floorProduct' + this.nextSymbol());
      this.queries.push({
        assume: path.and(guard).implies(
          abstract
            .ge(0)
            .and(abstract.le(product.bound.z))
            .and(product.factor.z.isZero().or(product.bound.z.eq(0)).implies(abstract.eq(0)))
            .and(product.factor.z.lt(1).and(product.bound.z.ge(1)).implies(abstract.lt(product.bound.z))),
        ),
      });
      // At a literal scale, evaluate the same rounded product as JavaScript.
      if (this.ctx.isIntVal(product.bound.z)) {
        const n = Number(product.bound.z.value());
        if (Number.isSafeInteger(n) && n >= 0)
          for (const sample of this.unitSamples)
            this.queries.push({
              assume: path
                .and(product.factor.z.eq(this.ctx.Float.val(sample, product.factor.z.sort)))
                .implies(abstract.eq(Math.floor(sample * n))),
            });
      }
      projected = this.ctx.If(guard, abstract, projected);
    }
    const valid = this.isSafe(source);
    if (source.floorRange && !this.quantifierDepth) {
      const { guard: holds, low, high } = source.floorRange;
      this.relaxFacts.push(holds.implies(valid.and(projected.ge(low)).and(projected.le(high))));
      this.relaxed.push(
        [valid, this.ctx.Bool.const('#offsetSafe' + valid.id())],
        [projected, this.ctx.Int.const('#offsetIndex' + projected.id())],
      );
    }
    if (source.floorOf && !product && !this.quantifierDepth) {
      const input = source.floorOf;
      const upper = fp.upperInteger(path, input);
      if (upper) {
        // This implication holds independently of the path. Ignore the expensive
        // conversions only in the proof attempt that keeps these integer bounds.
        const { bound, n, limit } = upper;
        this.relaxFacts.push(
          bound
            .and(input.ge(0))
            .and(safe(n))
            .implies(valid.and(projected.ge(0)).and(projected.le(limit))),
          input.isZero().implies(projected.eq(0)),
        );
        this.relaxed.push(
          [valid, this.ctx.Bool.const('#floorSafe' + valid.id())],
          [projected, this.ctx.Int.const('#floorIndex' + projected.id())],
          [bound, this.ctx.Bool.const('#floorBound' + bound.id())],
        );
      }
    }
    return {
      integer: { sort: 'number', original: value, z: projected, negativeZero },
      unsafe: guard ? guard.not().and(valid.not()) : valid.not(),
      needed: true,
    };
  }

  /**
   * An argument of a string method as an integer, where JavaScript converts any number to one as `other` does. At first
   * it has to be a safe integer, which makes most proofs easier. See `eitherIndex`.
   */
  private integerArgument(e: Expr, other: (x: fp.FloatTerm) => Arith, env: Env, path: Bool): Arith {
    if (e.kind !== 'convert' || e.target !== 'number') return this.expr(e, env, path).z as Arith;
    const { loc } = e;
    const given = this.anyExpr(e.operand, env, path);
    if (given.sort !== 'float64') {
      const operand: Expr = { kind: 'var', name: '#argument', loc };
      return this.expr({ ...e, operand }, new Map(env).set(operand.name, given), path).z as Arith;
    }
    const { integer, unsafe } = this.integerFrom(given, path);
    if (!unsafe) return integer.z;
    if (!this.unitIndexes.exact) return other(given);
    const message = 'Conversion to int requires a safe integer';
    this.queries.push({ loc, kind: 'code-unit-conversion', message, hint: e.hint, formula: path.and(unsafe) });
    return integer.z;
  }

  /** ToIntegerOrInfinity for the index of a code unit. A position before the text, or after the longest one, is -1. */
  private unitIndex(e: Expr, env: Env, path: Bool): Arith {
    const { ctx } = this;
    const position = (x: fp.FloatTerm) => {
      const [none, first] = [ctx.Int.val(-1), ctx.Int.val(0)];
      const whole = this.freed(this.projected(x), x.z.ge(1).and(x.z.le(Number.MAX_SAFE_INTEGER)), 1);
      const inside = ctx.If(x.z.gt(Number.MAX_SAFE_INTEGER), none, whole);
      return ctx.If(x.z.isNaN(), first, ctx.If(x.z.le(-1), none, ctx.If(x.z.lt(1), first, inside))) as Arith;
    };
    return this.integerArgument(e, position, env, path);
  }

  /** `s.charCodeAt(i)` as a float64, which is NaN outside the text. */
  private codeAt({ args, loc }: TextCall, env: Env, path: Bool): fp.FloatTerm {
    const { z: text } = this.expr(args[0]!, env, path) as StringTerm;
    const index = this.unitIndex(args[1]!, env, path);
    const operands: (StringTerm | Whole)[] = [
      { sort: 'string', z: text },
      { sort: 'number', z: index },
    ];
    let outside: Bool | undefined;
    const report = (_: string, violation: Bool) => (outside = violation);
    const { z } = stringOperation(
      this.ctx,
      'charCodeAt',
      operands,
      report,
      () => {},
      () => {},
    );
    if (!outside) throw new Unsupported(loc, 'Expected the bounds of a text');
    if (!this.quantifierDepth) this.units.push({ code: z as Arith, text, index });
    return fp.fromWhole({ valid: outside.not(), z: z as Arith, limit: 0xffff });
  }

  /** `String.fromCharCode(...codes)`. Each number gives one code unit. */
  private codesText(array: ArrayValue, env: Env, path: Bool, loc: Location): StringTerm {
    const { ctx } = this;
    const unit = (index: Arith) => {
      const operand: Expr = { kind: 'var', name: '#code', loc };
      const code: Expr = { kind: 'convert', target: 'number', operand, loc };
      return this.codeUnit(code, new Map(env).set(operand.name, array.read(index)), path);
    };
    const size = difference(array.length, ctx.Int.val(0), new Map());
    if (size !== undefined && size <= 32) {
      const units = Array.from({ length: Number(size) }, (_, k): Whole => ({
        sort: 'number',
        z: unit(ctx.Int.val(k)),
      }));
      return stringOperation(
        ctx,
        'fromCharCode',
        units,
        () => {},
        () => {},
        () => {},
      ) as StringTerm;
    }
    const z = ctx.String.const('#codes' + this.nextSymbol());
    this.queries.push({ assume: z.length().eq(ctx.If(array.length.gt(0), array.length, ctx.Int.val(0))) as Bool });
    // Few proofs need the characters.
    this.digits.used ||= array.sort === 'number';
    if (array.sort === 'number' && this.digits.allowed) {
      const k = ctx.Int.const('#code' + this.nextSymbol());
      const same = z
        .at(k)
        .toCode()
        .eq((array.read(k) as Whole).z.mod(65536));
      this.queries.push({ assume: ctx.ForAll([k], k.ge(0).and(k.lt(array.length)).implies(same)) });
    }
    return { sort: 'string', z };
  }

  /** ToUint16 */
  private codeUnit(e: Expr, env: Env, path: Bool): Arith {
    const { ctx } = this;
    const unit = (x: fp.FloatTerm) => {
      const known = fp.constant(x.z);
      if (known !== undefined) return ctx.Int.val(known & 0xffff);
      const low = this.freed(ctx.BV2Int(toWord(x).extract(15, 0), false) as Arith, ctx.Bool.val(true), 0, 0xffff);
      return ctx.If(fp.classify('isFinite', x), low, ctx.Int.val(0)) as Arith;
    };
    return this.integerArgument(e, unit, env, path);
  }

  /** `z`, a conversion that few proofs need and that is hard for the solver, with its range where `when` holds. */
  private freed(z: Arith, when: Bool, min: number, max?: number): Arith {
    if (this.quantifierDepth || this.ctx.isIntVal(z)) return z;
    const range = max === undefined ? z.ge(min) : z.ge(min).and(z.le(max));
    this.queries.push({ assume: when.implies(range) });
    this.relaxed.push([z, this.ctx.Int.const('#converted' + z.id())]);
    return z;
  }

  /** Where this guard holds the term equals the given safe integer, ignoring the sign of zero. */
  private safePart(x: fp.FloatTerm) {
    if (x.integer) return { guard: this.ctx.Bool.val(true), z: x.integer.z };
    if (x.partly && x.guardedSum) {
      const { guard, z } = x.guardedSum;
      return { guard: guard.and(safe(z)), z };
    }
    if (this.checked(x.z)) return { guard: this.isSafe(x), z: this.project(x.z) };
  }

  private projected(x: fp.FloatTerm): Arith {
    const sum = x.guardedSum;
    return sum
      ? this.ctx.If(sum.guard.and(safe(sum.z)), sum.z, this.project(x.z, x.partly))
      : this.project(x.z, x.partly);
  }

  private isSafe(x: fp.FloatTerm, partial = x.partly): Bool {
    if (x.integer || x.whole || x.scaled) return fp.classify('isSafeInteger', x);
    if (partial && x.guardedSum) {
      const { guard, z } = x.guardedSum;
      return this.ctx.If(guard, safe(z), this.isSafe(fp.floating(x.z), true));
    }
    return fp.each(x.z, (z) => {
      const known = fp.constant(z);
      if (partial && known !== undefined) return this.ctx.Bool.val(Number.isSafeInteger(known));
      const test = fp.classify('isSafeInteger', fp.floating(z));
      this.loopLimits.whole('isSafeInteger', z, test);
      if (!partial) return test;
      const whole = fp.promoted(z);
      const rest = this.orFree(test, this.ctx.Bool.const('#safe' + z.id()));
      return whole ? safe(whole).or(rest) : rest;
    });
  }

  /** Whether the code or a contract tests that the value is a safe integer, in each arm of a conditional. */
  private checked(x: FP): boolean {
    let every = true;
    fp.each(x, (z) => {
      every &&= this.checkedIntegers.has(z.id()) || Number.isSafeInteger(fp.constant(z));
      return this.ctx.Bool.val(true);
    });
    return this.checkedIntegers.has(x.id()) || (every && !!fp.arms(x));
  }

  /**
   * Whether this is code that runs, in a proof that may use that JavaScript throws for a string or an array that is too
   * long. The first proof of a function does not: an assertion can call the function, and nothing throws there.
   */
  private get usesLimit(): boolean {
    return !!this.limited && !this.inClause && !this.imagined;
  }

  /** What is known about the length of a string. Z3 needs a fact about it to find a counterexample. */
  private sized(term: StringTerm): Bool {
    return this.usesLimit || this.short(term.z) ? lengthBound(term) : term.z.length().ge(0);
  }

  private give(term: StringTerm): Bool {
    this.longest.set(term.z.id(), { z: term.z, most: maxText });
    return lengthBound(term);
  }

  /** Whether the length of a string is a safe integer in every proof. */
  private short(z: Seq): boolean {
    return this.most(z) <= maxText;
  }

  /**
   * An upper bound for the length of a string in every proof, for one made of given strings, literals and the text of
   * numbers. A part of a string is not longer than the string, wherever it starts and ends, and an `if` is one of its
   * two arms.
   */
  private most(z: Seq, seen = new Map<number, number>()): number {
    const known = this.longest.get(z.id())?.most ?? seen.get(z.id());
    if (known !== undefined) return known;
    if (!this.ctx.isApp(z)) return Infinity;
    const kind = z.decl().kind();
    // Z3 has no kind for a literal. It writes some characters as longer escapes.
    if (kind === Op.Z3_OP_INTERNAL) return z.children().length ? Infinity : z.sexpr().length;
    const joined = kind === Op.Z3_OP_SEQ_CONCAT;
    if (!joined && kind !== Op.Z3_OP_SEQ_EXTRACT && kind !== Op.Z3_OP_SEQ_AT && kind !== Op.Z3_OP_ITE) return Infinity;
    // The others are positions, or the condition.
    const parts = z.children().flatMap((part) => (this.ctx.isString(part) ? this.most(part, seen) : []));
    const most = joined ? parts.reduce((sum, part) => sum + part) : Math.max(...parts);
    seen.set(z.id(), most);
    return most;
  }

  /**
   * JavaScript throws for an array that is too long, but the first proof cannot use that. The code can still read the
   * array, for which any length is fine, but others expect a real one. See {@link returned} and {@link proved}.
   */
  private locally(array: ArrayValue, path: Bool, loc: Location): ArrayValue {
    if (this.limited) this.reach('array', array.length.le(maxLength), path, loc);
    else this.long = this.readsLength = true;
    return array;
  }

  /** The arrays that a function returns. Its callers expect a real length. */
  private returned(arrays: ArrayValue[] | undefined, path: Bool, loc: Location) {
    // The caller of a body that stands in its place goes on with any length.
    if (this.long && !this.limited && !this.callDepth)
      for (const { length } of arrays ?? []) this.reach('array', length.le(maxLength), path, loc);
    return arrays;
  }

  /**
   * Code goes on only with what is not too long. The first proof has to show this, if it is not known. See
   * {@link usesLimit}.
   */
  private reach(what: string, test: Bool, path: Bool, loc: Location, known = false) {
    if (known || this.inClause || this.imagined) return;
    if (!this.limited) {
      this.readsLength = true;
      this.queries.push({
        loc,
        kind: 'too-long',
        message: `The ${what} can get too long`,
        formula: path.and(test.not()),
      });
    }
    if (!this.quantifierDepth) this.queries.push({ assume: path.implies(test) });
  }

  // Quantified bodies and callbacks must stay assumption-free. Omitting the fact there is only weaker.
  private concat(z: Seq, path: Bool): StringTerm {
    const result: StringTerm = { sort: 'string', z };
    if (this.quantifierDepth) return result;
    this.queries.push({ assume: path.implies(this.sized(result)) });
    return this.stored(result, path);
  }

  /** Remember that the string in an input, or in a stored or returned value, exists on this path. */
  private stored<T extends AnyTerm>(term: T, path: Bool): T {
    const z = stringIn(term)?.z;
    if (!z || this.quantifierDepth || this.inClause || this.imagined) return term;
    const before = this.existing.get(z.id());
    this.existing.set(z.id(), { z, path: before ? before.path.or(path) : path });
    return term;
  }

  /**
   * What is known where a length is read, if this proof may use that engines limit it. This is true only of a string
   * that running code has: an operation that makes a longer one throws, so the code after it does not run. A build
   * erases clauses, so nothing throws there, and the strings that they make and get from calls can have any length. So
   * a clause can use the limit only for the strings of {@link stored}, which its own strings can be made of.
   */
  private limits(z: Seq, path: Bool): Iterable<Bool> {
    if (!this.limited || this.imagined) return [];
    if (!this.inClause) return [path.implies(engineBound(z))];
    const facts = new Map<number, Bool>();
    const seen = new Set<number>();
    const visit = (part: Seq) => {
      if (seen.has(part.id()) || !this.ctx.isApp(part)) return;
      seen.add(part.id());
      const known = this.existing.get(part.id());
      const parts = part.children().filter((child) => this.ctx.isString(child));
      if (known) facts.set(part.id(), known.path.implies(engineBound(part)));
      else parts.forEach(visit);
    };
    visit(z);
    return facts.values();
  }

  /** Where the guarantees of a function hold. They are proved for strings that exist, and a clause can pass others. */
  private proved(fn: Fn, args: (AnyTerm | Coll)[], path: Bool): Bool {
    // The arguments of a call that runs exist, or the code before it threw. This is also so for a library.
    if (this.usesLimit) return path;
    const texts = args.flatMap((arg) => stringIn(arg)?.z ?? []);
    for (const z of fn.lemma ? [] : texts) for (const assume of this.limits(z, path)) this.queries.push({ assume });
    // Nobody proved the contract of a library for strings that no engine can make, which matters if it is about them.
    const engine = fn.trusted ? fn.ensures.some((post) => measures(post.expr)) : this.limited && !fn.lemma;
    const open = args.flatMap((arg) => {
      const z = stringIn(arg)?.z;
      if (!z || (!(fn.trusted && engine) && this.short(z))) return [];
      const bound = engine ? engineBound(z) : lengthBound({ sort: 'string', z });
      // The string of a value that is no string says nothing.
      if (arg.sort === 'unknown') return hasTag(arg, 'string').implies(bound);
      return arg.sort === 'nullable' ? this.ctx.Or(arg.null, arg.undefined, bound) : bound;
    });
    const lengths = this.long
      ? fn.params.flatMap(({ sort }, i) => (isArray(sort) ? [(args[i] as IntegerTerm).z] : []))
      : [];
    if (open.length || lengths.length) this.readsLength = true;
    return this.ctx.And(path, ...open, ...lengths.map((length) => length.le(maxLength)));
  }

  /**
   * The integer that a guarantee such as `implies(Number.isInteger(x), result === x)` gives as the result of a call with
   * an integer, or that `result === xs.length` or `result === (x < 0 ? -x : x)` gives. So does `result === a * 256 + b`
   * if the requirements of the function keep each step a safe integer, because then nothing is rounded. With only the
   * equality, the solver has to go through the bits of the result to get that integer back.
   */
  private sameInteger(
    fn: Fn,
    e: Expr,
    name: string,
    result: fp.FloatTerm,
    env: Env,
    symbol: string,
    holds?: Bool,
  ): fp.FloatTerm | undefined {
    if (e.kind !== 'binary') return;
    const { op, left, right } = e;
    const within = (part: Expr) => this.sameInteger(fn, part, name, result, env, symbol);
    if (op === '&&') return within(left) ?? within(right);
    const scope = new Map(env).set(name, result);
    const value = (part: Expr) =>
      this.executingIn(undefined, () => this.unexecuted(() => this.anyExpr(part, scope, this.ctx.Bool.val(false))));
    if (op === '||') {
      if (left.kind !== 'unary' || left.op !== '!') return;
      const when = predicate(value(left.operand), left.loc);
      const known = settled(when);
      if (known) return within(right);
      const same = holds && known === undefined && within(right);
      return same ? { ...fp.floating(this.ctx.If(holds.and(when), same.z, result.z)), partly: true } : undefined;
    }
    if ((op !== '===' && op !== 'is') || left.kind !== 'var' || left.name !== name) return;
    if (!reads(right)) return;
    const whole = (z: Arith, negativeZero: Bool): fp.FloatTerm & { integer: IntegerTerm } => ({
      ...fp.floating(fp.promote(z, negativeZero)),
      integer: { sort: 'number', z, negativeZero },
    });
    const read = (part: Expr): (fp.FloatTerm & { integer: IntegerTerm }) | undefined => {
      // The negation of a float64 does not keep its integer elsewhere, because most queries need only the bits.
      if (part.kind === 'unary') {
        const integer = read(part.operand)?.integer;
        return integer && whole(integer.z.neg(), integer.z.eq(0).and(minusZero(integer).not()));
      }
      if (part.kind === 'conditional') {
        const [yes, no] = [read(part.yes), read(part.else)];
        return yes && no && select(this.ctx, predicate(value(part.test), part.loc), yes, no, part.loc);
      }
      if (part.kind === 'convert' && isLinear(part.operand)) return read(part.operand);
      if (isLinear(part)) {
        // The sign of a zero is unknown, which only `===` allows.
        if (op === 'is' || !(largest(part, fn) <= Number.MAX_SAFE_INTEGER)) return;
        const [x, y] = [part.left, part.right].map((side) => {
          const literal = numberLiteral(side);
          return literal === undefined ? read(side)?.integer.z : this.ctx.Int.val(literal);
        });
        if (!x || !y) return;
        const z = part.op === '*' ? x.mul(y) : part.op === '+' ? x.add(y) : x.sub(y);
        return whole(z, this.ctx.Bool.val(false));
      }
      const known = value(part);
      // A value that equals the result is not null or undefined.
      const same = known.sort === 'nullable' ? known.value : known;
      if (same?.sort === 'number') return whole(same.z, minusZero(same));
      return same?.sort === 'float64' && same.integer ? { ...same, integer: same.integer } : undefined;
    };
    const same = read(right);
    if (!same || op === 'is') return same;
    const { z } = same.integer;
    // The two zeros are equal.
    const negativeZero = z.eq(0).and(this.ctx.Bool.const(symbol + 'MinusZero'));
    return whole(z, negativeZero);
  }

  /** Evaluate a part of a contract, an invariant, a measure, an assertion or a ghost. */
  private clause(e: Expr, env: Env, path: Bool): Term {
    return this.executingIn(undefined, () => this.unexecuted(() => this.expr(e, env, path)));
  }

  private executingIn<R>(fn: Fn | undefined, run: () => R): R {
    const { executing } = this;
    this.executing = fn;
    try {
      return run();
    } finally {
      this.executing = executing;
    }
  }

  /** Whether a value can be an object whose own code runs here in a conversion. See `conversions`. */
  private runs(e: Expr): boolean {
    return !!this.executing && e.kind === 'var' && !!this.converting.get(this.executing.name)?.objects.has(e.name);
  }

  /** The text of a number that is not finite, or `text` for any other. */
  private special(x: FP, text: Seq): Seq {
    const { ctx } = this;
    const infinite = ctx.If(x.isNegative(), ctx.String.val('-Infinity'), ctx.String.val('Infinity'));
    return ctx.If(x.isNaN(), ctx.String.val('NaN'), ctx.If(x.isInf(), infinite, text)) as Seq;
  }

  /**
   * `String(x)`, ECMA-262 §6.1.6.1.20. A constant has the text that the host gives it, and a safe integer its digits. Any
   * other finite number has some text, which is the same for the same number.
   */
  private numberText(x: fp.FloatTerm, path: Bool): StringTerm {
    const { ctx } = this;
    const { z } = x;
    const value = fp.constant(z);
    if (value !== undefined) return { sort: 'string', z: stringLiteral(ctx, String(value)) };
    // Otherwise `hosted` corrects the text in a model, which makes a counterexample concrete.
    if (this.quantifierDepth) this.approximate();
    const any = ctx.Function.declare('#text', z.sort, ctx.String.sort()).call(z) as Seq;
    const zero = ctx.String.val('0');
    let text = this.special(z, ctx.If(z.isZero().or(any.length().le(0)), zero, any) as Seq);
    // Most proofs about the number of a text do not need its digits.
    if (!x.parsed || this.digits.allowed) {
      const { integer, unsafe } = this.integerFrom(x, path);
      text = ctx.If(unsafe!, text, decimal(ctx, integer.z)) as Seq;
    }
    this.longest.set(text.id(), { z: text, most: maxNumberText });
    if (this.quantifierDepth) return { sort: 'string', z: text };
    this.queries.push({ assume: text.length().gt(0).and(text.length().le(maxNumberText)) });
    this.hosted.push({ input: z, result: text, value: String });
    const assumption = { assume: ctx.Bool.val(true) };
    this.queries.push(assumption);
    this.formatted.push({ print: (known) => String(known), args: [x], text, assumption });
    this.digits.printed = true;
    if (this.digits.allowed) {
      // Many proofs need only the facts about the text.
      this.relaxed.push([text, ctx.String.const('#text' + text.id())]);
      const digits = (sign: string) =>
        ctx.InRe(any, regexTerm(ctx, parseRegex(`/^${sign}${decimalText}$/`))).and(any.neq(ctx.String.val(sign + '0')));
      const finite = fp.classify('isFinite', x);
      this.queries.push({ assume: finite.and(z.gt(0)).implies(digits('')) });
      this.queries.push({ assume: finite.and(z.lt(0)).implies(digits('-')) });
    }
    this.numbers.set(text.id(), { text, x: z });
    return { sort: 'string', z: text };
  }

  /** What is known of the first two parts of `String(x).split('.')` for a finite number. */
  private numberParts([of, separator, index]: [StringTerm, StringTerm, Whole], part: Seq, missing: Bool[]) {
    const { ctx } = this;
    const number = this.numbers.get(of.z.id());
    if (!number || !this.digits.allowed || this.quantifierDepth || constantText(separator.z) !== '.') return;
    const { x } = number;
    const matches = (regex: string) => ctx.InRe(part, regexTerm(ctx, parseRegex(`/^${regex}(?:e[+-][0-9]+)?$/`)));
    const whole = '(?:0|[1-9][0-9]*)';
    const at = ctx.isIntVal(index.z) && index.z.value();
    if (at !== 0n && at !== 1n) return;
    const form = at === 0n ? ctx.If(x.lt(0), matches('-' + whole), matches(whole)) : matches('[0-9]+');
    this.queries.push({ assume: ctx.Or(x.isNaN(), x.isInf(), ...missing, form) });
  }

  /** What is known of `x.toExponential()`, with or without digits, for a finite number (ECMA-262 §21.1.3.2). */
  private exponentialFacts(x: Numeric, text: Seq) {
    const { ctx } = this;
    const [before, after] = [ctx.String.const('#mantissa' + text.id()), ctx.String.const('#exponent' + text.id())];
    const matches = (z: Seq, regex: string) => ctx.InRe(z, regexTerm(ctx, parseRegex(regex)));
    const facts = ctx.And(
      text.eq(before.concat(ctx.String.val('e')).concat(after)),
      ctx.If(
        x.z.lt(0) as Bool,
        matches(before, '/^-[0-9](?:\\.[0-9]+)?$/'),
        matches(before, '/^[0-9](?:\\.[0-9]+)?$/'),
      ),
      matches(after, '/^[+-][0-9]+$/'),
    );
    this.queries.push({ assume: fp.classify('isFinite', floatOf(x)).implies(facts) });
  }

  /** Whether two strings are equal. The text of a safe integer in a radix is a literal only for the number that it writes. */
  private sameText(a: Seq, b: Seq): Bool {
    const { ctx } = this;
    const same = a.eq(b) as Bool;
    for (const [text, other] of [
      [a, b],
      [b, a],
    ] as const) {
      const known = this.radixTexts.get(text.id());
      const literal = known && constantText(other);
      if (literal === undefined) continue;
      const value = radixValue(literal, known!);
      const equal = value === undefined ? ctx.Bool.val(false) : known!.x.eq(value);
      return ctx.If(known!.safe, equal, same) as Bool;
    }
    return same;
  }

  /**
   * Different integers whose texts in a radix are equal, also after a literal of the function, as in `'a' + x === y`. The
   * solver needs long to find some.
   */
  private radixSamples(): [Z3Expr, Z3Expr][][] {
    const { ctx } = this;
    const known = [...this.radixTexts.values()];
    const chosen = ({ x, float, text }: RadixText, value: number, print: string): [Z3Expr, Z3Expr][] => [
      [text, stringLiteral(ctx, print)],
      [x, ctx.Int.val(value)],
      ...(float ? [[float, ctx.Float.val(value, ctx.Float.sort64())] as [Z3Expr, Z3Expr]] : []),
    ];
    const samples = known.flatMap((a) =>
      known.flatMap((b) =>
        ['', ...this.texts].flatMap((start) => {
          for (let n = 0; n <= a.radix && !a.x.eqIdentity(b.x); n++) {
            const own = a.upper ? n.toString(a.radix).toUpperCase() : n.toString(a.radix);
            const m = radixValue(start + own, b);
            if (m !== undefined && m !== n) return [[...chosen(a, n, own), ...chosen(b, m, start + own)]];
          }
          return [];
        }),
      ),
    );
    return samples.slice(0, 4);
  }

  /** The text of a float64 in a radix. JavaScript leaves the digits of a fraction to the engine. */
  private radixText(x: fp.FloatTerm, radix: Whole, upper?: Whole): StringTerm {
    const { ctx } = this;
    const { z } = x;
    const base = Number(ctx.isIntVal(radix.z) && radix.z.value());
    const print = (text: string) => (upper ? text.toUpperCase() : text);
    const literal = (text: string) => ctx.String.val(print(text));
    const any = ctx.Function.declare(print('#digits' + base), z.sort, ctx.String.sort()).call(z.abs()) as Seq;
    const digits = ctx.If(any.length().gt(0).and(literal('-').prefixOf(any).not()), any, literal('0'));
    const magnitude = ctx.If(z.isInf(), literal('Infinity'), digits) as Seq;
    const signed = ctx.If(z.lt(0), literal('-').concat(magnitude), magnitude);
    let text = ctx.If(z.isNaN(), literal('NaN'), ctx.If(z.isZero(), literal('0'), signed)) as Seq;
    // The exact digits make a query slow, so they are only for a value that the program tests or that is known.
    if (this.checked(z) || Number.isSafeInteger(fp.constant(z))) {
      const lemma = (fact: Bool) => {
        if (!this.quantifierDepth) this.queries.push({ assume: fact });
      };
      const integer = { sort: 'number' as const, z: this.projected(x) };
      const args = upper ? [integer, radix, upper] : [integer, radix];
      const exact = stringOperation(ctx, 'radixText', args, () => {}, lemma, lemma) as StringTerm;
      text = ctx.If(this.isSafe(x), exact.z, text) as Seq;
      this.radixTexts.set(text.id(), {
        text,
        x: integer.z,
        float: z,
        safe: this.isSafe(x),
        radix: base,
        upper: !!upper,
      });
    } else if (!this.quantifierDepth) {
      this.relaxed.push([any, ctx.String.const('#digits' + any.id())]);
      const assumption = { assume: ctx.Bool.val(true) };
      this.queries.push(assumption);
      const whole = (value: number) => (Number.isSafeInteger(value) ? print(value.toString(base)) : undefined);
      this.formatted.push({ print: whole, args: [x], text, assumption });
    }
    this.approximate();
    if (!this.quantifierDepth) {
      this.queries.push({ assume: text.eq(ctx.String.val('')).not() });
      this.hosted.push({ input: z, result: text, value: (input) => print(Number(input).toString(base)) });
    }
    return { sort: 'string', z: text };
  }

  /** `BigInt(text)`, ECMA-262 §7.1.14. Decimal digits have a known value, also after a minus sign. */
  private parsedBigint(text: Seq, path: Bool, loc: Location): Term {
    const { ctx } = this;
    const matches = (z: Seq, regex: string) => ctx.InRe(z, regexTerm(ctx, parseRegex(regex)));
    const number = '[+-]?[0-9]+|0[xX][0-9a-fA-F]+|0[oO][0-7]+|0[bB][01]+';
    this.queries.push({
      loc,
      message: 'BigInt(x) throws a SyntaxError unless the text x is an integer',
      formula: path.and(matches(text, `/^\\s*(?:${number})?\\s*$/`).not()),
    });
    const valueOf = (known: string) => {
      try {
        return ctx.Int.val(BigInt(known));
      } catch {
        return undefined; // The query above fails for this text.
      }
    };
    const known = constantText(text);
    const value = known === undefined ? undefined : valueOf(known);
    if (value) return { sort: 'bigint', z: value };
    // oxlint-disable-next-line unicorn/no-array-sort
    const other = ctx.Function.declare('#BigInt', ctx.String.sort(), ctx.Int.sort()).call(text) as Arith;
    this.approximate();
    if (!this.quantifierDepth)
      for (const literal of this.texts) {
        const right = valueOf(literal);
        if (right) this.queries.push({ assume: text.eq(stringLiteral(ctx, literal)).implies(other.eq(right)) });
      }
    const digits = matches(text, '/^-[0-9]+$/');
    const negative = ctx.If(digits, text.extract(1, text.length().sub(1)).toInt().neg(), other);
    const z = ctx.If(matches(text, '/^[0-9]+$/'), text.toInt(), negative);
    // The text of the bigint has no zeros in front.
    this.digits.used = true;
    if (this.digits.allowed && !this.quantifierDepth) {
      const shorter = decimal(ctx, z).length().le(text.length()) as Bool;
      this.queries.push({ assume: matches(text, '/^-?[0-9]+$/').implies(shorter) });
    }
    return { sort: 'bigint', z };
  }

  /** `Number(x)` or `String(x)` where the kind of the value does not say the result. */
  private coerce(e: Extract<Expr, { kind: 'coerce' }>, env: Env, path: Bool): Term {
    const operand = this.anyExpr(e.operand, env, path);
    const text = e.text && operand.sort === 'string' ? constantText(operand.z) : undefined;
    const known = text === undefined ? undefined : numberOf(text);
    if (known !== undefined)
      return { ...fp.floating(this.ctx.Float.val(known, this.ctx.Float.sort64())), parsed: true };
    const value = this.untyped(operand, e.loc);
    const refuse = (message: string, ...names: string[]) =>
      this.queries.push({ loc: e.loc, message, formula: path.and(hasTag(value, ...names)) });
    const code = `${named(e.operand)} can be an object, whose own code runs in this conversion and can change what the check relies on. ${testFirst}`;
    // A contract needs one result, and each round of a callback has its own.
    if (!this.executing || this.quantifierDepth) {
      refuse(e.to === 'string' ? textOnly : numberOnly, 'object', 'function', 'symbol');
      if (e.to !== 'string') refuse(numberOnly, 'string', 'bigint');
      return this.unread(e.to, e.loc, env, path);
    }
    if (e.primitive) refuse(numberOnly, 'object', 'function', 'symbol');
    else if (!this.runs(e.operand)) refuse(code, 'object', 'function');
    const earlier = e.text && operand.sort === 'string' ? [...this.conversions.values()] : [];
    const same = earlier.find(({ text }) => text.eqIdentity((operand as StringTerm).z));
    if (same) return same.number;
    // The text of a number has that number again, and -0 has the text of 0.
    const own = e.text && operand.sort === 'string' && this.numbers.get(operand.z.id());
    if (own) {
      const zero = this.ctx.Float.zero(this.ctx.Float.sort64());
      return { ...fp.floating(this.ctx.If(own.x.isZero(), zero, own.x) as FP), parsed: true };
    }
    const result = this.symbol(e.to, 'converted' + this.nextSymbol());
    if (result.sort === 'string') this.queries.push({ assume: lengthBound(result) });
    if (result.sort !== 'float64' || operand.sort !== 'string' || !e.text) return result;
    const { ctx } = this;
    const { z } = operand;
    for (const known of this.texts) {
      const same = result.z.eq(ctx.Float.val(numberOf(known)!, ctx.Float.sort64())) as Bool;
      this.queries.push({ assume: z.eq(stringLiteral(ctx, known)).implies(same) });
    }
    this.digits.used = true;
    if (this.digits.allowed) {
      // Only a text with a minus sign, after white space, gives a value that is negative or -0.
      const minus = ctx.InRe(z, regexTerm(ctx, parseRegex('/^\\s*-/')));
      this.queries.push({ assume: result.z.isNegative().implies(minus) });
      const written = ctx.InRe(z, regexTerm(ctx, parseRegex(`/^-?${decimalText}$/`)));
      this.queries.push({ assume: written.implies(result.z.isNaN().not()) });
    }
    // Text without anything but white space is 0.
    const blank = ctx.InRe(z, regexTerm(ctx, parseRegex('/^\\s*$/')));
    const number = ctx.If(blank, ctx.Float.zero(ctx.Float.sort64()), result.z) as FP;
    this.hosted.push({
      input: z,
      result: number,
      value: (input) => numberOf(String(input)),
      inverse: (x) => (Object.is(x, -0) ? '-0' : String(x)),
    });
    const converted = { ...fp.floating(number), parsed: true, ...(this.digits.allowed && { digits: digitsOf(z) }) };
    for (const { text, number: other } of earlier)
      this.queries.push({ assume: z.eq(text).implies(number.eq(other.z) as Bool) });
    this.conversions.set(z.id(), { text: z, number: converted });
    return converted;
  }

  private unexecuted<R>(run: () => R): R {
    const { inClause } = this;
    this.inClause = true;
    try {
      return run();
    } finally {
      this.inClause = inClause;
    }
  }

  // Without this fact, the solver knows little about a cased string that is compared with a constant.
  private testCased(z: Seq, test: Bool, pattern: Expr | string, start = '', end = '') {
    const source = this.cased.get(z.id());
    const literal = typeof pattern !== 'string' && pattern.kind === 'literal' ? pattern.value : undefined;
    if (!source || this.quantifierDepth || (typeof pattern !== 'string' && typeof literal !== 'string')) return;
    // An exact ASCII lowercase result cannot come from an expansion. In particular
    // U+0130 maps to i followed by U+0307. Uppercasing can turn ß into SS.
    if (
      source.to === 'Lower' &&
      start === '^' &&
      end === '$' &&
      typeof literal === 'string' &&
      Array.from(literal).every((c) => c <= '\x7f')
    )
      this.queries.push({ assume: test.implies(source.source.length().ge(literal.length)) });
    // The expression has one item for each character, and Z3 runs out of stack on a long one.
    if (typeof literal === 'string' && literal.length > 200) return;
    const regex = typeof pattern === 'string' ? pattern : `/${start}${literalPattern(String(literal))}${end}/`;
    this.queries.push({ assume: casedTest(test, source, regex) });
  }

  private arithmetic(
    sort: IntegerTerm['sort'],
    z: Arith,
    path: Bool,
    loc: Location,
    negativeZero?: Bool,
    bits?: () => BitVec<32>,
    operands: IntegerTerm[] = [],
  ): Term {
    if (sort === 'number') {
      this.queries.push({
        loc,
        kind: 'overflow',
        message: 'Unsafe integer arithmetic',
        formula: path.and(safe(z).not()),
      });
    }
    const origin = operands.some((x) => x.word?.origin) ? 'mixed' : undefined;
    return { sort, z, negativeZero, ...(bits && sort === 'number' && { word: { ...word(bits), origin } }) };
  }

  // A readonly array binding or the current state of a local array.
  /** What says which array a value is. See {@link identityOf}. */
  private readonly identities = new Map<ArrayValue, Arith>();
  /** The array that one of two paths gives. */
  private readonly choices = new Map<ArrayValue, { test: Bool; yes: ArrayValue; no: ArrayValue }>();

  /** The value of an array expression under a name of its own. Only a name and a call can give an array that is known. */
  private named(e: Expr, given: ArrayValue): ArrayValue {
    if (e.kind === 'array' || e.kind === 'call' || (e.kind === 'iterate' && e.same)) return given;
    const array = { ...given };
    // Each of these gives an array that nothing has yet. Parameters have no negative number.
    if (e.kind === 'rowCopy' || e.kind === 'filled' || e.kind === 'elements' || e.kind === 'join' || e.kind === 'slice')
      this.identities.set(array, this.ctx.Int.val(-1 - this.identities.size));
    return array;
  }

  /**
   * A number for an array. Equal numbers mean one array. Two parameters can be one array, and nothing is known of any
   * other array that this function did not make, not even that it is another one.
   */
  private identityOf(array: ArrayValue): Arith {
    const known = this.identities.get(array);
    if (known) return known;
    const { ctx } = this;
    const choice = this.choices.get(array);
    const own = ctx.Int.const('#array' + this.nextSymbol());
    const id = choice
      ? ctx.If(choice.test, this.identityOf(choice.yes), this.identityOf(choice.no))
      : this.inputs.has(array)
        ? ctx.If(own.ge(0), own, ctx.Int.val(0))
        : own;
    this.identities.set(array, id);
    return id;
  }

  private array(name: string, env: Env): ArrayValue | undefined {
    const local = env.get(name);
    if (local?.sort === 'shared') return local.array;
    return local?.sort === 'cells' ? view(this.ctx, local) : this.arrays.get(name);
  }

  // Evaluate an inline callback once at a fresh index. Its obligations are
  // checked for every in-bounds index. The body must be a pure function of
  // that index, so no assumptions may be introduced while evaluating it.
  private callback(e: Extract<Expr, { kind: 'iterate' }>, env: Env, path: Bool) {
    const array = this.array(e.name, env);
    if (!array) throw new Unsupported(e.loc, 'Expected an array binding');
    if (this.quantifierDepth >= 8 || ++this.quantifiers > 64)
      throw new Unsupported(e.loc, 'Quantifier budget exceeded');
    this.quantifierDepth++;
    const first = this.queries.length;
    const index = this.ctx.Int.const('bound' + this.nextSymbol());
    const range = index.ge(0).and(index.lt(array.length));
    const element = array.read(index);
    const scope = new Map(env).set(e.element, element);
    if (e.position) scope.set(e.position, { sort: 'number', z: index });
    // A string in an array exists. No assumption can say so here.
    const read = readsLength(e.body);
    this.readsLength ||= read;
    const text = this.limited && !this.imagined && read ? stringIn(element) : undefined;
    const inside = path.and(range);
    this.bounds.push(index);
    const body = this.anyExpr(e.body, scope, text ? inside.and(engineBound(text.z)) : inside);
    this.bounds.pop();
    this.quantifierDepth--;
    for (let i = first; i < this.queries.length; i++) {
      if (impure(this.queries[i]!))
        throw new Unsupported(
          e.loc,
          e.waits
            ? 'The contract of the function that this map calls has a part that is unsupported in a callback. Await the calls in a loop'
            : 'Impure array callback. Call find, filter and reduce outside of it',
        );
    }
    return { array, index, range, body };
  }

  private flatMap(e: Extract<Expr, { kind: 'iterate' }>, env: Env, path: Bool): ArrayValue {
    const { ctx } = this;
    const map = (body: Expr) => this.arrayValue({ ...e, method: 'map', body }, env, path);
    // An element without a row adds nothing, as if a filter took it out before.
    const kept = e.body.kind === 'conditional' ? this.keptPositions({ ...e, body: e.body.test }, env, path) : undefined;
    const rows = e.body.kind === 'conditional' ? e.body.yes : e.body;
    if (rows.kind === 'elements') {
      // Each output position selects one column of a fixed-width row.
      const columns = rows.values.map(map);
      const width = columns.length;
      const { sort } = columns[0]!;
      const total = (kept ?? columns[0]!).length.mul(width);
      // FlattenIntoArray uses CreateDataProperty. Keys above the last array index do not grow length.
      return {
        length: ctx.If(total.le(maxLength), total, ctx.Int.val(maxLength)),
        sort,
        read: (index) => {
          const place = index.div(width);
          const row = kept ? kept.at(place) : place;
          const column = index.mod(width);
          return columns
            .slice(1)
            .reduce(
              (rest, item, i) => select(ctx, column.eq(i + 1), item.read(row), rest, e.loc),
              columns[0]!.read(row),
            );
        },
      };
    }
    if (e.chunkLength) {
      const lengths = this.arrayValue({ ...e, method: 'map', sort: 'number[]' }, env, path);
      const id = this.nextSymbol();
      const length = ctx.Int.const('flatLength' + id);
      const raw = (lengths.read(ctx.Int.val(0)) as Term).z as Arith;
      const first = ctx.If(raw.ge(0).and(raw.le(maxLength)), raw, ctx.Int.val(0));
      this.queries.push({
        assume: ctx.And(
          length.ge(0),
          length.le(maxLength),
          lengths.length.eq(0).implies(length.eq(0)),
          lengths.length.eq(1).implies(length.eq(first)),
          lengths.length.gt(0).implies(length.ge(first)),
        ),
      });
      return freshArray(ctx, e.sort!, 'flatRows' + id, length);
    }
    if (e.body.kind !== 'parts') throw new Unsupported(e.loc, 'Expected a flatMap chunk');
    // Each output is a substring of one source, without a complete separator. A
    // nonempty separator yields at least one part per input, even for the empty string.
    const source = map(e.body.operand);
    const id = this.nextSymbol();
    const length = ctx.Int.const('flatLength' + id);
    const parts = freshArray(ctx, 'string[]', 'flatParts' + id, length);
    const at = ctx.Int.const('bound' + this.nextSymbol());
    // oxlint-disable-next-line unicorn/no-array-sort
    const owner = ctx.Function.declare('flatOwner' + id, ctx.Int.sort(), ctx.Int.sort()).call(at) as Arith;
    const input = (source.read(owner) as StringTerm).z;
    const part = (parts.read(at) as StringTerm).z;
    const { z: separator } = this.expr(e.body.separator, env, path) as StringTerm;
    const inside = at.ge(0).and(at.lt(length));
    const facts = ctx.And(
      owner.ge(0),
      owner.lt(source.length),
      input.contains(part),
      input.contains(separator).not().implies(part.eq(input)),
    );
    this.queries.push({
      assume: ctx.And(
        length.ge(ctx.If(source.length.le(maxLength), source.length, ctx.Int.val(maxLength))),
        length.le(maxLength),
        source.length.eq(0).implies(length.eq(0)),
        // A proof about the separator alone needs no information about owner strings.
        ctx.ForAll([at], inside.implies(part.contains(separator).not())),
        ctx.ForAll([at], inside.implies(facts)),
      ),
    });
    return parts;
  }

  /**
   * `Math.min` or `Math.max` of the fixed arguments and all elements of an array of any length. The result is one of
   * them, and none comes before it. It is NaN if one of them is, and -0 is less than 0. All these facts hold for every
   * array, so they need no path.
   */
  private extreme(min: boolean, array: ArrayValue, fixed: Term[], loc: Location): Term {
    const { ctx } = this;
    const float = array.sort === 'float64' || fixed[0]?.sort === 'float64';
    const item = (i: Arith) => {
      const term = array.read(i);
      if (term.sort !== 'number' && term.sort !== 'float64') throw new Unsupported(loc, 'Expected numeric elements');
      return float ? floatOf(term) : term;
    };
    const infinite = fp.floating(ctx.Float.val(min ? Infinity : -Infinity, ctx.Float.sort64()));
    // The extreme of no integers is infinite, so it stays apart from them.
    const others = float && !fixed.length ? [infinite] : (fixed as Numeric[]);
    const id = this.nextSymbol();
    const result = this.symbol(float ? 'float64' : 'number', 'extreme' + id) as Numeric;
    const at = ctx.Int.const('extremeAt' + id);
    const index = ctx.Int.const('bound' + this.nextSymbol());
    const within = (i: Arith) => i.ge(0).and(i.lt(array.length));
    const holds = (i: Arith) => within(i).implies(precedes(min, result, item(i)));
    const facts = ctx.And(
      ...others.map((other) => precedes(min, result, other)),
      ctx.ForAll([index], holds(index)),
      ...Array.from({ length: 9 }, (_, i) => holds(ctx.Int.val(i))),
      ctx.Or(...others.map((other) => identical(result, other)), within(at).and(identical(result, item(at)))),
    );
    const some = array.length.gt(0);
    this.queries.push({ assume: others.length ? facts : some.implies(facts) });
    if (others.length) return result;
    const value = select<Term>(ctx, some, floatOf(result), infinite, loc) as fp.FloatTerm;
    return { ...value, partly: true, guardedSum: { guard: some, z: result.z as Arith } };
  }

  /** The number of elements that pass the test of the body, and the position of each. */
  private keptPositions(e: Extract<Expr, { kind: 'iterate' }>, env: Env, path: Bool) {
    const { body, ...visit } = this.callback(e, env, path);
    const test = predicate(body, e.body.loc);
    const { array, index } = visit;
    // The positions that it keeps follow from the length and the test alone.
    const key = this.ctx.substitute(test, [index, this.ctx.Int.const('position')]) as Bool;
    let same = this.kept.find((other) => other.n.eqIdentity(array.length) && other.key.eqIdentity(key));
    if (!same) {
      const id = this.nextSymbol();
      same = { n: array.length, key, ...filtered(this.ctx, visit, test, id, 'bound' + this.nextSymbol()) };
      // A predicate and its negation partition the same index range. Compare
      // the symbolic tests so that captures and array reads must also agree.
      const inner = this.ctx.isNot(key) && key.arg(0);
      const opposite = this.kept.find(
        (other) =>
          other.n.eqIdentity(array.length) &&
          ((inner && inner.eqIdentity(other.key)) || (this.ctx.isNot(other.key) && other.key.arg(0).eqIdentity(key))),
      );
      if (opposite) same.facts = same.facts.and(same.length.add(opposite.length).eq(array.length));
      this.kept.push(same);
    }
    this.queries.push({ assume: same.facts });
    return { array, length: same.length, at: same.at };
  }

  private filter(e: Extract<Expr, { kind: 'iterate' }>, env: Env, path: Bool): ArrayValue {
    const { array, length, at } = this.keptPositions(e, env, path);
    const read = (i: Arith) => array.read(at(i));
    const sort = elementSort(e.sort!);
    if (!isNullable(array.sort) || array.sort === sort)
      return { length, sort: array.sort, read, ...(array.within && { within: array.within }) };
    // The callback proves the excluded cases cannot occur at any retained index.
    return {
      length,
      sort,
      read: (i) => {
        const item = read(i) as NullableTerm | GenericTerm;
        if (item.sort === 'generic') return { ...item, type: sort };
        return isNullable(sort) ? { ...item, type: sort } : item.value!;
      },
    };
  }

  /**
   * The position of a key of a Map parameter, or -1. It is a function of the key, so equal keys have one position, also
   * in a callback. The keys of a Map differ from each other.
   */
  private keyPosition({ name }: Extract<Expr, { kind: 'iterate' }>, key: Expr, env: Env, path: Bool) {
    const { ctx } = this;
    const array = this.array(name, env)!;
    const wanted = this.anyExpr(key, env, path);
    const keyAt = (i: Arith) => keyOf(ctx, array.read(i)) as Arith;
    if (wanted.sort !== array.read(ctx.Int.val(0)).sort) return;
    const k = keyOf(ctx, wanted) as Arith;
    // A Set parameter gives its own name, and none starts with `#`.
    const known = this.inputs.get(array) ?? this.positions.get(array) ?? '#at' + this.nextSymbol();
    this.positions.set(array, known);
    const found = positionOf(ctx, known, k);
    const inside = found.ge(0).and(found.lt(array.length)).and(keyAt(found).eq(k));
    const either = found.eq(-1).or(inside);
    const { bounds } = this;
    this.queries.push({
      assume: distinct(ctx, array, known).and(bounds.length ? (ctx.ForAll(bounds as [Arith], either) as Bool) : either),
      total: true,
    });
    return found;
  }

  // Prove the invariants by induction over the visited prefix: the initial
  // value satisfies them at index 0, and one step at an arbitrary index from
  // an arbitrary accumulator preserves them. Callback obligations are checked
  // in that arbitrary state. The result satisfies them at the array length.
  private reduce(e: Extract<Expr, { kind: 'reduce' }>, env: Env, path: Bool): Term {
    const array = this.array(e.name, env);
    if (!array) throw new Unsupported(e.loc, 'Expected an array binding');
    if (this.quantifierDepth >= 8 || ++this.quantifiers > 64)
      throw new Unsupported(e.loc, 'Quantifier budget exceeded');
    const initial = this.expr(e.init, env, path);
    if (initial.sort === 'generic') throw new Unsupported(e.loc, 'The accumulator cannot be of a type parameter');
    this.quantifierDepth++;
    const first = this.queries.length;
    const state = (acc: Term, i: Arith) => {
      const scope = new Map(env).set(e.acc, acc);
      if (e.position) scope.set(e.position, { sort: 'number', z: i });
      return scope;
    };
    const establish = (scope: Env, guard: Bool, message: string) => {
      for (const inv of e.invariants) {
        const check = predicate(this.clause(inv, scope, guard), inv.loc);
        this.queries.push({
          loc: inv.loc,
          coverage: this.coverage('invariant', inv.loc, guard),
          message,
          formula: guard.and(check.not()),
        });
        guard = guard.and(check);
      }
      return guard;
    };
    const assumed = (scope: Env) =>
      this.ctx.And(...e.invariants.map((inv) => predicate(this.expr(inv, scope, this.ctx.Bool.val(false)), inv.loc)));
    establish(state(initial, this.ctx.Int.val(0)), path, 'Reduce invariant failed on entry');
    const name = 'acc' + this.nextSymbol();
    const acc = this.symbol(initial.sort, name);
    const index = this.ctx.Int.const('bound' + this.nextSymbol());
    let step = path.and(index.ge(0)).and(index.lt(array.length));
    if (acc.sort === 'number') step = step.and(safe(acc.z));
    step = step.and(assumed(state(acc, index)));
    const scope = state(acc, index).set(e.element, array.read(index));
    const next = this.expr(e.body, scope, step);
    if (next.sort !== acc.sort) throw new Unsupported(e.loc, 'Incorrect accumulator type');
    establish(state(next, index.add(1)), step, 'Reduce invariant not preserved');
    this.quantifierDepth--;
    for (let i = first; i < this.queries.length; i++) {
      if (impure(this.queries[i]!)) throw new Unsupported(e.loc, 'Impure reduce callback');
    }
    const final = 'reduced' + this.nextSymbol();
    const result = this.symbol(initial.sort, final);
    if (!e.invariants.length) this.folds.set(name, { name: e.acc, known: step }).set(final, { name: e.acc });
    const same =
      result.sort === 'number' && initial.sort === 'number'
        ? result.z.eq(initial.z).and(minusZero(result).eq(minusZero(initial)))
        : (result.z as Bool).eq(initial.z as Bool);
    const facts = [array.length.eq(0).implies(same), assumed(state(result, array.length))];
    if (result.sort === 'number') facts.push(safe(result.z));
    this.queries.push({ assume: path.implies(this.ctx.And(...facts)) });
    return result;
  }

  // The sequence of all intermediate values of a fold is a function of the array and the fold. Each use
  // defines its own entry, and the first one, so an induction over the count proves a loop that folds.
  private prefix(e: Extract<Expr, { kind: 'reduce' }>, upper: Expr, env: Env, path: Bool): Term {
    const array = this.array(e.name, env)!;
    const count = this.expr(upper, env, path) as IntegerTerm;
    const known = this.prefixes.get(array) ?? new Map<string, ArrayValue>();
    this.prefixes.set(array, known);
    const initial = this.expr(e.init, env, path) as Numeric;
    const fold = JSON.stringify([e.init, e.acc, e.element, e.body], (k, v) =>
      k === 'loc' ? undefined : typeof v === 'bigint' ? String(v) + 'n' : typeof v === 'number' ? String(v) : v,
    );
    const values =
      known.get(fold) ??
      freshArray(
        this.ctx,
        initial.sort === 'bigint' ? 'bigint[]' : 'float64[]',
        'fold' + this.nextSymbol(),
        array.length,
      );
    known.set(fold, values);
    const at = (i: Arith) => values.read(i) as Numeric;
    const last = count.z.sub(1);
    const scope = new Map(env).set(e.acc, at(last)).set(e.element, array.read(last));
    const step = this.expr(e.body, scope, path) as Numeric;
    const inside = count.z.ge(1).and(count.z.le(array.length));
    // SMT equality preserves the sign of zero and identifies NaN with itself.
    const equal = (a: Numeric, b: Numeric) => {
      if (a.sort === 'float64' && b.sort === 'float64') return a.z.eq(b.z);
      if (a.sort === 'bigint' && b.sort === 'bigint') return a.z.eq(b.z);
      throw new Unsupported(e.loc, 'Expected matching bigint or float64 prefix values');
    };
    this.queries.push({
      assume: equal(at(this.ctx.Int.val(0)), initial).and(inside.implies(equal(at(count.z), step))),
    });
    return at(count.z);
  }

  /** What is known of an object as a value of a type parameter: what its sort says, and each of its fields. */
  private recordFacts(
    e: Extract<Expr, { kind: 'record' }>,
    term: GenericTerm,
    fields: AnyTerm[],
    env: Env,
    path: Bool,
  ) {
    const { loc } = e;
    const first = this.queries.length;
    const scope = new Map(env).set('#record', term);
    const [object, value]: Expr[] = [
      { kind: 'var', name: '#record', loc },
      { kind: 'var', name: '#field', loc },
    ];
    const facts = recordFields(e.sort)!.map(({ name, sort }, i) => {
      scope.set('#field', fields[i]!);
      const own: Expr = { kind: 'apply', name: '.' + name, sort, args: [object!], loc };
      return predicate(this.expr({ kind: 'binary', op: 'is', left: own, right: value!, loc }, scope, path), loc);
    });
    // The facts hold on every path, so nothing may depend on this one.
    if (this.queries.length > first) throw new Unsupported(loc, 'Unsupported field of an object for a type parameter');
    return this.ctx.And(admitted(e.sort, term.z), ...facts);
  }

  private isArrayExpr(e: Expr): boolean {
    return (
      (e.kind === 'record' && !!e.elements) ||
      (e.kind === 'conditional' && this.isArrayExpr(e.yes)) ||
      e.kind === 'array' ||
      e.kind === 'filled' ||
      e.kind === 'heapArray' ||
      e.kind === 'rowCopy' ||
      e.kind === 'elements' ||
      e.kind === 'join' ||
      e.kind === 'slice' ||
      e.kind === 'chunks' ||
      e.kind === 'pick' ||
      e.kind === 'sorted' ||
      e.kind === 'matchLengths' ||
      e.kind === 'matches' ||
      e.kind === 'parts' ||
      (e.kind === 'external' && isArray(e.spec.sort as Sort)) ||
      e.kind === 'segments' ||
      e.kind === 'keys' ||
      (e.kind === 'iterate' && (e.method === 'map' || e.method === 'flatMap' || e.method === 'filter')) ||
      (e.kind === 'call' && !!this.functions.find((f) => f.name === e.name)?.arrayResult)
    );
  }

  /**
   * The lengths of the rows that `for (let i = 0; i < n; i += stride) rows.push(xs.slice(i, i + stride))` builds. The
   * lowering has proved that the stride is at least 1.
   *
   * `cut` is the stride without its fraction, or n if that is less. Each round starts at least `cut` further, also where
   * the sum rounds, because multiples of `cut` below 2^33 are exact. So round k starts at k * cut or later and its row is
   * not empty. A whole stride below n makes each sum exact, and then the last row takes what is left. A stride of n or
   * more gives one row, and n / 2 or more gives two. Rounding decides the count for other fractions.
   */
  private chunks(n: Arith, stride: AnyTerm, path: Bool): ArrayValue {
    const { ctx } = this;
    const id = this.nextSymbol();
    const count = ctx.Int.const('#rows' + id);
    const some = path.and(n.gt(0));
    let cut: Arith;
    let whole = ctx.Bool.val(true);
    let known = whole;
    if (stride.sort === 'float64') {
      cut = ctx.Int.const('#stride' + id);
      const x = stride.z;
      whole = ctx.Or(...[1, 2, 3].map((k) => x.ge(k).and(x.le(k))));
      // Only strides below 4 have a known integer part, because the conversion of any other one is too hard for the solver.
      known = x.lt(4);
      this.queries.push({
        assume: some.implies(
          ctx.And(
            cut.ge(1),
            cut.le(n),
            x.ge(fp.promote(n)).eq(cut.eq(n)),
            ...[1, 2, 3].map((k) =>
              x
                .ge(k)
                .and(x.lt(k + 1))
                .implies(cut.eq(ctx.If(n.lt(k), n, ctx.Int.val(k)))),
            ),
          ),
        ),
      });
    } else {
      const { z } = stride as IntegerTerm;
      cut = ctx.If(z.lt(n), z, n);
    }
    const two = n.le(cut.mul(2));
    const before = count.sub(1).mul(cut);
    this.queries.push({
      assume: some.implies(
        ctx.And(
          count.ge(1),
          count.le(n),
          cut.eq(n).eq(count.eq(1)),
          two.and(cut.lt(n)).implies(count.eq(2)),
          before.lt(n),
          whole.implies(n.le(count.mul(cut))),
        ),
      ),
    });
    if (stride.sort === 'float64') this.vague.push(ctx.And(some, cut.lt(n), known.and(whole.or(two)).not()));
    const length = ctx.If(n.eq(0), n, count);
    const sizes = freshArray(ctx, 'number[]', '#sizes' + id, length);
    return {
      sort: 'number',
      length,
      read: (i) => {
        const size = (sizes.read(i) as IntegerTerm).z;
        const other = ctx.If(size.lt(1).or(size.gt(n)), n, size);
        const exact = ctx.If(i.lt(count.sub(1)), cut, n.sub(before));
        return { sort: 'number', z: ctx.If(i.eq(0), cut, ctx.If(whole.or(two), exact, other)) };
      },
    };
  }

  private arrayValue(e: Expr, env: Env, path: Bool): ArrayValue {
    // oxlint-disable-next-line typescript/switch-exhaustiveness-check -- the other cases fall through; an empty default only adds a branch
    switch (e.kind) {
      case 'array': {
        const value = e.of
          ? this.contentOf(env.get(e.name) as Coll, path)[e.of === 'identity' ? '#id' : '.' + e.of]
          : this.array(e.name, env);
        if (!value) throw new Unsupported(e.loc, 'Unknown array ' + e.name);
        return value;
      }
      case 'external': {
        const { z: length } = this.expr(e.args[0]!, env, path) as IntegerTerm;
        const name = 'external' + this.nextSymbol();
        this.free.push([name, e.spec.sort as ArraySort]);
        return freshArray(this.ctx, e.spec.sort as ArraySort, name, length);
      }
      case 'chunks':
        return this.chunks(this.array(e.name, env)!.length, this.anyExpr(e.stride, env, path), path);
      case 'pick': {
        const [from, at] = [this.array(e.name, env)!, this.array(e.at, env)!];
        return { length: at.length, sort: from.sort, read: (index) => from.read((at.read(index) as Term).z as Arith) };
      }
      case 'sorted': {
        const array = this.array(e.name, env)!;
        const { at, facts } = sorted(this.ctx, array, this.nextSymbol(), e.descending, e.unordered);
        this.queries.push({ assume: facts });
        if (e.values) return { length: array.length, sort: array.sort, read: (index) => array.read(at(index)) };
        return { length: array.length, sort: 'number', read: (index) => ({ sort: 'number', z: at(index) }) };
      }
      case 'segments': {
        this.expr(e.operand, env, path);
        const name = 'segments' + this.nextSymbol();
        const length = this.ctx.Int.const('length ' + name);
        this.queries.push({ assume: length.ge(0).and(length.le(maxLength)) });
        return freshArray(this.ctx, 'unknown[]', name, length);
      }
      case 'keys': {
        if (e.valuesOf)
          return freshArray(this.ctx, 'unknown[]', 'values' + this.nextSymbol(), this.array(e.valuesOf, env)!.length);
        for (const check of e.checks) this.expr(check, env, path);
        // An object can have other keys than those in its type, and a field in its type can be missing or not enumerable.
        const name = 'keys' + this.nextSymbol();
        const length = this.ctx.Int.const('length ' + name);
        this.queries.push({ assume: length.ge(0).and(length.le(maxLength)) });
        return freshArray(this.ctx, 'string[]', name, length);
      }
      case 'matchLengths':
      case 'matches':
      case 'parts': {
        const text = (x: Expr) => (this.expr(x, env, path) as StringTerm).z;
        const { z } = this.expr(e.operand, env, path) as StringTerm;
        // Only facts about the parts are known, so a counterexample can be impossible.
        this.approximate();
        const define = (assume: Bool) => this.queries.push({ assume });
        const array =
          e.kind === 'parts'
            ? splitParts(this.ctx, z, text(e.separator), e.regex, define)
            : e.kind === 'matches'
              ? matchTexts(this.ctx, z, e.regex, define)
              : matchLengths(this.ctx, z, e.regex, e.floating, define);
        // JavaScript throws a RangeError for more parts than an array can hold.
        this.reach('string', lengthBound({ sort: 'string', z }), path, e.loc, this.short(z));
        this.queries.push({ assume: array.length.le(z.length().add(1)) });
        if (e.kind !== 'parts' || !e.limit) return this.locally(array, path, e.loc);
        // §22.1.3.23: ToUint32 of the limit, which JavaScript converts after the separator.
        const most = this.expr(e.limit, env, path) as IntegerTerm | fp.FloatTerm;
        const limit = this.uint32(most);
        // No array has more parts than this.
        if (this.ctx.isIntVal(limit) && limit.value() >= maxLength) return this.locally(array, path, e.loc);
        const { parts: _, length, ...first } = array;
        const kept = this.ctx.If(length.le(limit), length, limit);
        if (most.sort === 'float64') this.splitLimits.push({ limit: most.z, kept });
        return this.locally({ ...first, length: kept }, path, e.loc);
      }
      case 'record': {
        const ids = this.array(e.elements!, env);
        if (!ids) throw new Unsupported(e.loc, 'Expected an array of objects');
        const fields = e.values.map((x) => this.arrayValue(x, env, path));
        const read = (index: Arith): GenericTerm => ({
          sort: 'generic',
          type: e.sort,
          z: (ids.read(index) as Term).z as Arith,
        });
        // The array is a parameter, so each object in it has its fields on every path.
        const index = this.ctx.Int.const('bound' + this.nextSymbol());
        const facts = this.recordFacts(
          e,
          read(index),
          fields.map((field) => field.read(index)),
          env,
          path,
        );
        const inside = index.ge(0).and(index.lt(ids.length));
        this.queries.push({ assume: this.ctx.ForAll([index], inside.implies(facts)) });
        return { length: ids.length, sort: e.sort, read };
      }
      case 'filled': {
        const length = this.expr(e.length, env, path).z as Arith;
        this.queries.push({
          loc: e.length.loc,
          message: 'Array length must be between 0 and 2^32 - 1',
          formula: path.and(length.lt(0).or(length.gt(maxLength))),
        });
        const sort = elementSort(e.sort);
        // Even for length zero, JavaScript evaluates the argument once.
        const value = this.content(e.value, sort, env, path);
        return { length, sort, read: () => value };
      }
      case 'heapArray': {
        const object = this.object(e.object, env, path);
        const sizes = this.fieldMap({ field: 'length' }, env)!;
        const cells = this.fieldMap({ field: e.cells }, env)!;
        this.refuse(this.heap!.unset(sizes, object), 'The array can have no length', e.loc, path);
        return {
          length: (sizes.read(object) as IntegerTerm).z,
          sort: elementSort(e.sort),
          read: (z) => cells.read({ ...object, key: { sort: 'number', z } }),
        };
      }
      case 'rowCopy': {
        const length = this.expr(e.length, env, path).z as Arith;
        const identity = this.expr(e.identity, env, path);
        const sort = elementSort(e.sort);
        // Use the same cell function as a direct read of rows[i][j].
        return {
          length,
          sort,
          read: (z) =>
            this.apply({ kind: 'apply', name: '#cell', args: [], sort, loc: e.loc }, [identity, { sort: 'number', z }]),
        };
      }
      case 'elements': {
        const sort = elementSort(e.sort);
        const values = e.values.map((x) => this.content(x, sort, env, path));
        const name = 'element' + this.nextSymbol();
        // Every read has to prove that its index is inside.
        const fallback = isMixed(sort) ? this.arbitrary(sort, name).term : this.symbol(this.termSort(sort), name);
        return {
          length: this.ctx.Int.val(values.length),
          sort,
          read: (index) =>
            values.reduceRight<AnyTerm>(
              (rest, value, i) => select(this.ctx, index.eq(i), value, rest, e.loc),
              fallback,
            ),
        };
      }
      case 'join': {
        const sort = elementSort(e.sort);
        let length: Arith = this.ctx.Int.val(0);
        const parts = e.arrays.map((x) => {
          const array = this.arrayValue(x, env, path);
          if (array.sort !== sort) throw new Unsupported(x.loc, 'Incorrect spread element type');
          const start = length;
          length = length.add(array.length);
          return { read: (index: Arith) => array.read(index.sub(start)), end: length };
        });
        // JavaScript throws a RangeError for a longer array, so the code after it can use the bound.
        this.reach('array', length.le(Number.MAX_SAFE_INTEGER), path, e.loc, !this.long);
        const read = (index: Arith) =>
          parts
            .slice(0, -1)
            .reduceRight(
              (rest, { read, end }) => select(this.ctx, index.lt(end), read(index), rest, e.loc),
              parts.at(-1)!.read(index),
            );
        return this.locally({ length, sort, read }, path, e.loc);
      }
      case 'slice': {
        const array = this.array(e.name, env);
        if (!array) throw new Unsupported(e.loc, 'Unknown array ' + e.name);
        const position = (x: Expr) => this.slicePosition(x, array.length, env, path);
        const from = e.from ? position(e.from) : this.ctx.Int.val(0);
        const to = e.to ? position(e.to) : array.length;
        const [first, last] = [e.from ? integerLiteral(e.from) : 0, e.to && integerLiteral(e.to)];
        const { parts } = array;
        const known =
          parts && !parts.from && parts.to === undefined && first !== undefined && !e.to === (last === undefined);
        return {
          ...(known && { parts: { ...parts, from: first, to: last } }),
          ...(array.within && { within: array.within }),
          length: this.ctx.If(to.gt(from), to.sub(from), this.ctx.Int.val(0)),
          sort: array.sort,
          read: (index) => array.read(from.add(index)),
        };
      }
      case 'iterate': {
        if (e.method === 'filter') return this.filter(e, env, path);
        if (e.method === 'flatMap') return this.flatMap(e, env, path);
        if (e.method !== 'map' || !e.sort) break;
        const starting: typeof this.starting = e.waits && { facts: [] };
        this.starting = starting;
        const { array, index, range, body } = this.callback(e, env, path);
        const sort = elementSort(e.sort);
        if (!this.fits(body, sort)) throw new Unsupported(e.loc, 'Incorrect map element type');
        if (starting) {
          const { name, made, facts } = starting;
          const known = path.and(range).implies(this.ctx.And(...facts));
          if (facts.length)
            this.queries.push({
              source: { kind: 'callee', name: name! },
              assume: this.ctx.ForAll([index], known) as Bool,
            });
          if (e.body.kind === 'call') return { ...made!, length: array.length };
        }
        // Each element is the callback body at that index. Substitution keeps
        // reads quantifier-free and exact for every in-bounds index.
        const mapped: ArrayValue = {
          length: array.length,
          sort,
          read: (at) => {
            const replace = <T extends Bool | Arith | FP | Seq>(t: T) => this.ctx.substitute(t, [index, at]) as T;
            const moved = (term: Term): Term => {
              if (term.sort === 'float64') {
                // An index stays an integer, so that a comparison of it does not go through its bits.
                const integer = term.integer && (moved(term.integer) as IntegerTerm);
                return { ...fp.floating(replace(term.z)), ...(integer && { integer }) };
              }
              if (term.sort === 'boolean') return bool(replace(term.z));
              if (term.sort === 'generic') return { ...term, z: replace(term.z) };
              if (term.sort === 'string') return { sort: 'string', z: replace(term.z) };
              if (term.sort === 'object') throw new Unsupported(e.loc, `Arrays of ${term.sort}s are unsupported`);
              return {
                sort: term.sort,
                z: replace(term.z),
                negativeZero: term.negativeZero && replace(term.negativeZero),
              };
            };
            if (body.sort === 'unknown')
              return {
                ...body,
                tag: replace(body.tag),
                views: Object.fromEntries(Object.entries(body.views).map(([tag, view]) => [tag, moved(view)])),
                ...(body.identity && { identity: replace(body.identity) }),
              };
            if (body.sort !== 'nullable') return moved(body);
            return {
              ...body,
              null: replace(body.null),
              undefined: replace(body.undefined),
              value: body.value && moved(body.value),
            };
          },
        };
        if (e.same) this.identities.set(mapped, this.identityOf(array));
        return mapped;
      }
      case 'conditional': {
        const value = this.expr(e.test, env, path);
        const test = predicate(value, e.loc);
        const [left, right] = [new Map(env), new Map(env)];
        const yes = this.within(apart(value).yes, () => this.arrayValue(e.yes, left, path.and(test)));
        const no = this.within(apart(value).no, () => this.arrayValue(e.else, right, path.and(test.not())));
        this.join(env, test, left, right, apart(value), e.loc);
        return {
          length: this.ctx.If(test, yes.length, no.length),
          sort: yes.sort,
          read: (index) => select(this.ctx, test, yes.read(index), no.read(index), e.loc),
        };
      }
      case 'call': {
        const { array } = this.call(e, env, path);
        if (array) return array;
      }
    }
    throw new Unsupported(e.loc, 'Expected an array value');
  }

  private call(
    e: Extract<Expr, { kind: 'call' }>,
    env: Env,
    path: Bool,
    proof = false,
  ): { result: AnyTerm; array?: ArrayValue } {
    const { loc } = e;
    const { starting } = this;
    // The calls in its arguments return before it starts.
    this.starting = undefined;
    const evaluate = (x: Expr) => this.anyExpr(x, env, path);
    let fn = this.functions.find((f) => f.name === e.name);
    if (!fn) throw new Unsupported(loc, 'Unknown function ' + e.name);
    if (e.types) {
      try {
        fn = instantiate(fn, e.types);
      } catch (error) {
        throw error instanceof NullableElements ? new Unsupported(loc, error.message) : error;
      }
    }
    // A contract does not say which fields a method leaves alone, so only its body can stand for it.
    if (fn.heap && !fn.expanded) throw new Unsupported(loc, 'Expected the body of ' + e.name);
    // Evaluate all arguments in caller scope before rebinding array names.
    const caller = this.arrays;
    const arrays: typeof caller = new Map();
    const { params } = fn;
    const argument = (x: Expr, i: number): AnyTerm | Coll => {
      for (const index of e.indices ?? []) if (index.at === i) env.set(index.name, evaluate(index.value));
      const param = params[i];
      if (param && isCollection(param.sort)) {
        // The callee cannot keep the collection, so it reads the current state.
        return env.get((x as Extract<Expr, { kind: 'var' }>).name) as Coll;
      }
      if (!param || !isArray(param.sort)) return evaluate(x);
      const local = x.kind === 'var' ? env.get(x.name) : undefined;
      // An array that is missing has no elements, and a map gives elements that can be null or undefined another sort.
      const none =
        x.kind === 'heapArray' ||
        x.kind === 'parts' ||
        x.kind === 'elements' ||
        x.kind === 'iterate' ||
        x.kind === 'join'
          ? this.arrayValue(x, env, path)
          : undefined;
      const value =
        local?.sort === 'collection'
          ? this.contentOf(local, path)[/\[\](.*)/.exec(param.name)?.[1] ?? '.key']!
          : x.kind === 'var'
            ? this.array(x.name, env)
            : none;
      if (!value || value.sort !== elementSort(param.sort)) throw new Unsupported(x.loc, 'Incorrect array argument');
      arrays.set(param.name, value);
      return { sort: 'number', z: value.length };
    };
    // After the parameters come the values that the callee does not read, of parameters or of fields in an object literal.
    // Only these and the fields of a record can be written in another order than the parameters.
    const more = e.args.length > params.length;
    const args = fn.records || more ? this.inOrder(e.args, argument).slice(0, params.length) : e.args.map(argument);
    for (const index of e.indices ?? []) env.delete(index.name);
    // JavaScript finds the method through the object, so null throws also if the body reads no field of it.
    const [receiver] = e.args;
    if (params[0]?.name === 'this' && !(receiver!.kind === 'var' && receiver!.name === 'this'))
      this.notNull(args[0] as ObjectTerm, 'The object can be null', receiver!.loc, path);
    // Arguments belong to the caller. Only calls in the callee consume
    // another level, even when the callee itself has no postconditions.
    const functions = this.functionArguments(fn, e, env, path);
    const { given } = this;
    this.callDepth++;
    this.arrays = arrays;
    this.given = functions;
    try {
      if (fn.spec) {
        const statement = fn.body[0];
        if (fn.body.length !== 1 || statement?.kind !== 'return')
          throw new Unsupported(loc, 'Expected a single specification expression');
        const scope: Env = new Map(fn.params.map((p, i) => [p.name, args[i]!]));
        return { result: this.executingIn(undefined, () => this.anyExpr(statement.expr, scope, path)) };
      }
      if (this.quantifierDepth && !starting && !(proof && fn.lemma && !fn.trusted))
        throw new Unsupported(loc, 'Expected a specification function');
      const conversion = this.converting.get(fn.name);
      if (conversion?.callback) this.checkFunctionEffect(loc);
      if (conversion)
        fn.params.forEach(({ name }, i) => {
          const arg = args[i]!;
          if (arg.sort !== 'unknown' || !conversion.objects.has(name) || this.runs(e.args[i]!)) return;
          this.queries.push({
            loc: e.args[i]!.loc,
            message: `${named(e.args[i]!)} can be an object, whose own code runs in ${declaredName(fn.name)} and can change what the check relies on. ${testFirst}`,
            formula: path.and(hasTag(arg, 'object', 'function')),
          });
        });
      this.starting = starting;
      const { result, output, arrays: made } = this.run(fn, args, path, e, env);
      if (fn.fields) {
        if (!e.bind) throw new Unsupported(loc, 'Expected record binding');
        fn.fields.forEach((field, i) => env.set(resultField(e.bind!, field.name), output[i]));
      }
      if (fn.recordResult || fn.object) {
        if (!e.bind) throw new Unsupported(loc, 'Expected record binding');
        resultArrays(fn).forEach(({ name }, i) => caller.set(e.bind + name, made[i]!));
      }
      return { result, array: fn.arrayResult && made[0] };
    } finally {
      this.callDepth--;
      this.arrays = caller;
      this.given = given;
    }
  }

  /** The text of a `join`, and what follows its first separator. The same elements and separator give the same text. */
  private unknownJoin({ length, read }: ArrayValue, separator: Seq) {
    const terms = [length, (read(this.ctx.Int.const('#joined')) as Term).z, separator];
    const key = terms.map((term) => term.id()).join(' ');
    let known = this.joins.get(key);
    if (!known) {
      const name = '#join' + this.joins.size;
      known = { all: this.ctx.String.const(name), rest: this.ctx.String.const(name + 'rest'), terms };
      this.joins.set(key, known);
    }
    return known;
  }

  /** The keys of a Map or Set in some order, which stays the same until it changes, and the values in this order. */
  private contentOf(coll: Coll, path: Bool): Record<string, ArrayValue> {
    const known = this.sequences.get(coll);
    const name = known?.name ?? 'order' + this.nextSymbol();
    const { key, value } = collectionParts(coll.type);
    const keys = known?.arrays['.key'] ?? freshArray(this.ctx, arrayOf(key as Scalar), name, coll.z);
    const read = (i: Arith) => valueAt(this.ctx, coll, keyOf(this.ctx, keys.read(i)));
    const arrays = known?.arrays ?? {
      '.key': keys,
      ...(value && {
        '.value': { sort: value as Sort, length: coll.z, read },
        '#id': freshArray(this.ctx, 'bigint[]', name + 'id', coll.z),
      }),
    };
    this.sequences.set(coll, { name, arrays });
    // An assumption in a quantifier could depend on its variable.
    if (!this.quantifierDepth) this.queries.push({ assume: path.implies(ordered(this.ctx, coll, keys, name)) });
    return arrays;
  }

  /** Call a function, and record where it throws in the state of the caller. */
  private run(fn: Fn, args: (AnyTerm | Coll)[], path: Bool, call: Expr, env: Env) {
    const { handler, step } = this;
    const fields = () => (this.heap?.fields ?? []).map(({ name }) => env.get('.' + name));
    const before = fields();
    const count = handler?.thrown.length;
    // A function without objects leaves the state of its caller alone, and `begin` has recorded that it can throw.
    if (!fn.expanded) this.handler = undefined;
    const outcome = this.invoke(fn, args, path, call.loc, env);
    this.handler = handler;
    this.step = step;
    if (!handler || !fn.expanded) return outcome;
    const thrown = handler.thrown.slice(count);
    for (const leave of thrown) {
      const own = leave.env;
      leave.env = new Map(env);
      for (const { name } of this.heap?.fields ?? []) leave.env.set('.' + name, own.get('.' + name)!);
    }
    if (step.last === call) {
      if (thrown.length) step.returned = outcome.path;
    } else if (thrown.length || (step.risky && fields().some((map, i) => map !== before[i])))
      // The rest of the statement would need the state between its calls.
      throw new Unsupported(
        call.loc,
        `This statement does more after the call of ${declaredName(fn.name)}, and ${thrown.length ? 'the call' : 'the rest'} can throw. Store the result in a const first`,
      );
    return outcome;
  }

  /** Whether an expression can throw although its checks hold. Methods record their own throws. */
  private risky(e: Expr, env: Env): boolean {
    if (intrinsicCanThrow(e)) return true;
    if (e.kind === 'coerce' && !e.text && !e.primitive) return true;
    const throws = e.kind === 'call' && this.throws.has(e.name);
    if (throws && !this.functions.find((fn) => fn.name === e.name)?.expanded) return true;
    if (this.handler?.guarded) {
      const arithmetic = e.kind === 'binary' ? !comparisons.has(e.op) : e.kind === 'unary' && !e.op.startsWith('!');
      const small = arithmetic
        ? this.isNumber(e, env)
        : quiet.has(e.kind) ||
          e.kind === 'binary' ||
          e.kind === 'unary' ||
          (e.kind === 'string' && e.method === 'length');
      if (!small) return true;
    }
    return children(e).some((child) => this.risky(child, env));
  }

  /** Whether an expression certainly is a number, and so not a string or a bigint. */
  private isNumber(e: Expr, env: Env): boolean {
    const number = (sort?: string) => sort === 'number' || sort === 'float64' || sort === 'float32';
    switch (e.kind) {
      case 'literal':
        return typeof e.value === 'number';
      case 'var':
        return number(env.get(e.name)?.sort);
      case 'convert':
        return number(e.target);
      case 'index':
        return number(this.array(e.name, env)?.sort);
      case 'field':
        return number(this.heap?.fields.find(({ name }) => name === e.field)?.sort);
      case 'length':
      case 'size':
        return true;
      case 'math':
        return e.method !== 'BigInt';
      case 'conditional':
        return this.isNumber(e.yes, env) && this.isNumber(e.else, env);
      case 'binary':
      case 'unary':
        return children(e).every((child) => this.isNumber(child, env));
      default:
        return false;
    }
  }

  private raise(env: Env, path: Bool, loc: Location) {
    this.handler?.thrown.push({ path, env: new Map(env), loc, apart: this.heap?.known });
  }

  /**
   * Start a statement, and return the path on which its expressions do not throw. Where one of them throws, the state
   * is the one before the statement. Nothing says for which inputs that is.
   */
  private begin(stmt: Stmt, env: Env, path: Bool): Bool {
    const last =
      stmt.kind === 'if'
        ? stmt.test
        : stmt.kind === 'write'
          ? stmt.value
          : 'expr' in stmt && !('fields' in stmt && stmt.fields) && stmt.expr;
    this.step = last ? { last } : {};
    // A build erases lemmas.
    const fails =
      (stmt.calls && this.handler?.guarded) ||
      (stmt.kind !== 'lemma' && expressions(stmt).some((e) => this.risky(e, env)));
    if (!this.handler || !fails) return path;
    this.step.risky = true;
    const completes = this.ctx.Bool.const('completes' + this.nextSymbol());
    const interrupted = path.and(completes.not());
    if (typeof stmt.calls === 'object') this.guardedCalls.push({ ...stmt.calls, loc: stmt.loc, interrupted });
    this.raise(env, interrupted, stmt.loc);
    return path.and(completes);
  }

  /** Give `env` the values that these paths leave, of which at most one is taken. Returns where one is. */
  private meet(env: Env, [first, ...rest]: Leave[]): Bool {
    for (const name of env.keys()) {
      let value = first!.env.get(name)!;
      for (const { path, env: other, apart: yes, loc } of rest) {
        const taken = other.get(name)!;
        if (taken === value) continue;
        value =
          taken.sort === 'field' && value.sort === 'field'
            ? this.heap!.merge(path, taken, value, { yes })
            : select(this.ctx, path, taken as AnyTerm, value as AnyTerm, loc);
      }
      env.set(name, value);
    }
    return rest.reduce((path, other) => path.or(other.path), first!.path);
  }

  /** Run `try`. Each way out of it has its own path, and `finally` runs once for all of them. */
  private attempt(stmt: Extract<Stmt, { kind: 'try' }>, env: Env, path: Bool, exits: Exit[]): Bool {
    const { handler: outer } = this;
    const { loc, finally: last } = stmt;
    const jumps = this.jumps.at(-1);
    const own: Jumps = { break: [], continue: [] };
    const returns: Exit[] = last ? [] : exits;
    if (last && jumps) this.jumps.splice(-1, 1, own);
    let escaped: Leave[] = [];
    this.handler = { thrown: escaped, guarded: true };
    let end = this.block(stmt.body, env, path, returns);
    if (stmt.catch) {
      const caught = escaped;
      escaped = [];
      this.handler = last ? { thrown: escaped, guarded: true } : outer;
      if (caught.length) {
        const scope = new Map(env);
        const from = this.meet(scope, caught);
        const handled = this.block(stmt.catch, scope, from, returns);
        end = this.meet(env, [
          { path: end, env, loc },
          { path: handled, env: scope, loc },
        ]);
      }
    }
    this.handler = outer;
    if (!last) return end;
    if (jumps) this.jumps.splice(-1, 1, jumps);
    const all = this.meet(env, [{ path: end, env, loc }, ...returns, ...escaped, ...own.break, ...own.continue]);
    // It overrides the way out of the block, unless it reaches its end.
    const done = this.block(last, env, all, exits);
    const after = <T extends Leave>(leave: T): T => ({
      ...leave,
      path: leave.path.and(done),
      env: new Map([...leave.env, ...env]),
    });
    exits.push(...returns.map(after));
    outer?.thrown.push(...escaped.map(after));
    for (const kind of ['break', 'continue'] as const) jumps?.[kind].push(...own[kind].map(after));
    return end.and(done);
  }

  /**
   * Evaluate in the order of the source. A check after a call may rely on the call returning, and one
   * before it may not, because the call can throw.
   */
  private inOrder<T>(exprs: Expr[], evaluate: (e: Expr, i: number) => T): T[] {
    const values: T[] = [];
    const order = [...exprs.entries()].toSorted(([, a], [, b]) => byPlace(a.loc, b.loc));
    for (const [i, e] of order) values[i] = evaluate(e, i);
    return values;
  }

  // Create or update a local array. Only statements reach here, so the
  // previous state is never observable through another binding.
  private mutate(e: Expr, env: Env, path: Bool): Cells {
    const { loc } = e;
    if (e.kind === 'fresh') {
      const sort = elementSort(e.sort);
      let cells = freshCells(this.ctx, e.sort, 'fresh' + this.nextSymbol(), this.ctx.Int.val(e.values.length));
      e.values.forEach((x, i) => (cells = write(cells, this.ctx.Int.val(i), this.content(x, sort, env, path))));
      return cells;
    }
    const { name } = e as Extract<Expr, { kind: 'push' | 'store' | 'truncate' }>;
    let cells = env.get(name) as Cells;
    const element = (x: Expr) => this.content(x, elementSort(cells.elem), env, path);
    if (e.kind === 'truncate') {
      const z = this.expr(e.length, env, path).z as Arith;
      this.queries.push({
        loc,
        message: 'Array length must stay between zero and the current length',
        formula: path.and(z.lt(0).or(z.gt(cells.z))),
      });
      return { ...cells, z };
    }
    if (e.kind === 'push') {
      // JavaScript evaluates every argument before writing any element.
      const values = e.values.map(element);
      for (const value of values) {
        this.queries.push({
          loc,
          message: 'Array length may exceed 2^32 - 1',
          formula: path.and(cells.z.ge(maxLength)),
        });
        cells = { ...write(cells, cells.z, value), z: cells.z.add(1) };
      }
      return cells;
    }
    const { index, value, append } = e as Extract<Expr, { kind: 'store' }>;
    const at = this.expr(index, env, path).z as Arith;
    const stored = element(value);
    const { ctx } = this;
    const last = append ? cells.z : cells.z.sub(1);
    this.queries.push({
      loc,
      kind: 'index-out-of-bounds',
      message: 'Array index out of bounds',
      formula: path.and(at.lt(0).or(at.gt(last))),
    });
    if (!append) return write(cells, at, stored);
    this.queries.push({
      loc,
      message: 'Array length may exceed 2^32 - 1',
      formula: path.and(at.eq(cells.z)).and(cells.z.ge(maxLength)),
    });
    return { ...write(cells, at, stored), z: ctx.If(at.eq(cells.z), cells.z.add(1), cells.z) as Arith };
  }

  /** The numbers of `array`, which is the array of `cells` in another order, as cells that statements can write. */
  private reordered(cells: Cells, array: ArrayValue): Cells {
    const { ctx } = this;
    const id = this.nextSymbol();
    const made = freshCells(ctx, cells.elem, 'reordered' + id, array.length);
    const i = ctx.Int.const('bound r' + id);
    const value = array.read(i) as Term;
    const equal = (made.values.select(i) as FP).eq(value.z as FP);
    const signs = made.signs && (made.signs.select(i) as Bool).eq(minusZero(value as IntegerTerm));
    this.queries.push({
      assume: ctx.ForAll(
        [i],
        i
          .ge(0)
          .and(i.lt(array.length))
          .implies(signs ? equal.and(signs) : equal),
      ),
    });
    return made;
  }

  private update(e: Expr, env: Env, path: Bool): Coll {
    if (e.kind === 'collection')
      return emptied(
        this.ctx,
        freshCollection(this.ctx, e.sort, 'new' + this.nextSymbol(), 'key' + this.nextSymbol()).coll,
      );
    const update = e as Extract<Expr, { kind: 'update' }>;
    const coll = env.get(update.name) as Coll;
    if (update.method === 'clear') return emptied(this.ctx, coll);
    // JavaScript evaluates the key, then the value, then updates the entry.
    const key = keyOf(this.ctx, this.anyExpr(update.key!, env, path));
    const value = update.value && this.content(update.value, collectionParts(coll.type).value!, env, path);
    if (update.method === 'delete') return removed(this.ctx, coll, key);
    return inserted(this.ctx, coll, key, value, (fact) => this.queries.push({ assume: path.implies(fact) }));
  }

  private bitwise(e: Extract<Expr, { kind: 'binary' }>, a: Term, b: Term, path: Bool): Term {
    const result = this.bitwiseValue(e, a, b, path);
    if (result.sort !== 'number' || !result.word) return result;
    const [x, y] = [a, b].map((t) => (t.sort === 'float64' ? t.integer : t.sort === 'number' ? t : undefined));
    const origin = [x, y].some((t) => t?.word?.origin === 'mixed') ? 'mixed' : 'masked';
    const made: IntegerTerm = { ...result, word: { ...result.word, origin } };
    return x && y && result.word.native && !this.quantifierDepth ? this.joined(e.op, x, y, made) : made;
  }

  /**
   * What `x << k` and an `|` or `^` of numbers without a common bit are as integers, for the attempt that can only
   * prove. `x | y` is `x + y` if the lowest k bits of y are 0 and x is at least 0 and below 2^k.
   */
  private joined(op: string, x: IntegerTerm, y: IntegerTerm, result: IntegerTerm): IntegerTerm {
    const count = literalInteger(y.z);
    const { z } = result;
    const facts: Bool[] = [];
    let zeros = 0;
    if (op === '<<' && count !== undefined) {
      zeros = count & 31;
      const shifted = x.z.mul(2 ** zeros);
      facts.push(
        shifted
          .ge(-(2 ** 31))
          .and(shifted.lt(2 ** 31))
          .implies(z.eq(shifted)),
        z.eq(
          shifted
            .add(2 ** 31)
            .mod(2 ** 32)
            .sub(2 ** 31),
        ),
      );
    } else if (op === '|' || op === '^') {
      const [left, right] = [x.word?.zeros ?? 0, y.word?.zeros ?? 0];
      zeros = Math.min(left, right);
      for (const [other, k] of [
        [y, left],
        [x, right],
      ] as const)
        if (k)
          facts.push(
            other.z
              .ge(0)
              .and(other.z.lt(2 ** k))
              .implies(z.eq(x.z.add(y.z))),
          );
    } else if (op === '>>>' && count === 0 && x.word?.zeros !== undefined) facts.push(z.eq(x.z.mod(2 ** 32)));
    if (!facts.length) return result;
    this.relaxed.push([z, this.ctx.Int.const('#word' + z.id())]);
    this.relaxFacts.push(...facts);
    return { ...result, word: { ...result.word!, zeros } };
  }

  private bitwiseValue(e: Extract<Expr, { kind: 'binary' }>, a: Term, b: Term, path: Bool): Term {
    if (a.sort === 'bigint' && b.sort === 'bigint' && (e.op === '|' || e.op === '^')) {
      // Addition counts a shared bit twice. OR needs it once and XOR never.
      const shared = commonBits(this.ctx, a.z, b.z);
      const z = a.z.add(b.z).sub(e.op === '|' ? shared : shared.mul(2));
      if (!this.quantifierDepth) {
        const negative = e.op === '|' ? a.z.lt(0).or(b.z.lt(0)) : a.z.lt(0).neq(b.z.lt(0));
        this.relaxed.push([z, this.ctx.Int.const('#bigbits' + z.id())]);
        this.relaxFacts.push(z.lt(0).eq(negative));
      }
      return { sort: 'bigint', z };
    }
    if (a.sort === 'bigint' && b.sort === 'bigint') {
      // For negative inputs too, the low k bits are the Euclidean residue modulo 2^k.
      if (e.op === '&' && e.right.kind === 'literal' && typeof e.right.value === 'bigint') {
        const mask = e.right.value;
        if (mask < 0n || (mask & (mask + 1n)) !== 0n) throw new Unsupported(e.loc, 'Expected a low-bit mask');
        return { sort: 'bigint', z: a.z.mod(mask + 1n) };
      }
      if (e.op === '<<' || e.op === '>>') {
        const shift = (z: Arith, n: bigint) => (e.op === '<<' ? z.mul(2n ** n) : z.div(2n ** n));
        if (this.ctx.isIntVal(b.z) && b.z.value() >= 0n && b.z.value() <= 1024n)
          return { sort: 'bigint', z: shift(a.z, b.z.value()) };
        this.queries.push({
          loc: e.right.loc,
          message: 'A bigint shift count or power of two exponent must be from 0n to 1024n',
          formula: path.and(b.z.lt(0).or(b.z.gt(1024))),
        });
        // Compose shifts for the set bits of the count. SMT division by
        // a positive integer rounds down, even for a negative dividend.
        let z = a.z;
        for (let k = 1; k <= 1024; k *= 2) z = this.ctx.If(b.z.div(k).mod(2).eq(1), shift(z, BigInt(k)), z);
        return { sort: 'bigint', z };
      }
    }
    if ((a.sort !== 'number' && a.sort !== 'float64') || (b.sort !== 'number' && b.sort !== 'float64'))
      throw new Unsupported(e.loc, 'Bitwise operators require numbers');
    // ToInt32 cuts off the fraction, and gives 0 for a division by zero.
    if (a.sort === 'float64' && a.quotient) {
      const { dividend, divisor } = a.quotient;
      const { z } = integerQuotient(this.ctx, 'trunc', dividend, divisor);
      return this.bitwise(e, { sort: 'number', z: this.ctx.If(divisor.z.eq(0), 0, z) }, b, path);
    }
    const literal = e.right.kind === 'literal' && !e.right.floating ? Number(e.right.value) : NaN;
    // `x & -(2 ** k)` clears the lowest k bits.
    const mask = e.op === '&' && b.sort === 'number' ? literalInteger(b.z) : undefined;
    const cleared = mask !== undefined && mask < 0 ? Math.log2(-mask) : NaN;
    if (a.sort === 'number' && !a.word?.native && cleared <= 31 && Number.isInteger(cleared)) {
      const low = a.z.mod(2 ** 32);
      const signed = this.ctx.If(low.ge(2 ** 31), low.sub(2 ** 32), low);
      const z = signed.sub(signed.mod(2 ** cleared));
      return { sort: 'number', z, word: word(() => toWord(a).and(toWord(b)), 'int32') };
    }
    if (a.sort === 'float64' || a.word?.native || Number.isNaN(literal)) {
      const left = toWord(a);
      const right = toWord(b);
      if (e.op === '&' && a.sort === 'float64' && b.sort === 'float64' && !this.quantifierDepth)
        this.relaxFacts.push(...consecutiveWords(a.z, b.z, left, right, this.relaxed));
      const result = operate(e.op, left, right)!;
      // Integer arithmetic cannot see that `hash & (size - 1)` is an index below the size.
      if (e.op === '&' && !this.quantifierDepth)
        for (const mask of [a, b])
          if (mask.sort === 'number' && !mask.word?.native && !this.ctx.isIntVal(mask.z))
            this.queries.push({
              assume: path.and(mask.z.ge(0).and(mask.z.lt(2 ** 31))).implies(result.z.ge(0).and(result.z.le(mask.z))),
            });
      return result;
    }
    // Integer arithmetic suits the use of a masked or shifted integer in sums and as an index.
    const low = a.z.mod(2 ** 32);
    const bits = (as: Word['as']) => ({ word: word(() => operate(e.op, toWord(a), toWord(b))!.word!.bits(), as) });
    if (e.op === '&' && literal >= 0 && literal <= 0x7fffffff) {
      // The low 32 bits are those of ToInt32. The mask excludes the sign bit.
      if (Number.isInteger(Math.log2(literal + 1)))
        return { sort: 'number', z: low.mod(literal + 1), ...bits('int32') };
      // A contiguous field is one residue shifted into position. This
      // keeps the relation to a quotient when the next shift extracts it.
      const unit = literal & -literal;
      const range = literal / unit + 1;
      if (Number.isInteger(Math.log2(range)))
        return { sort: 'number', z: a.z.div(unit).mod(range).mul(unit), ...bits('int32') };
      let z: Arith = this.ctx.Int.val(0);
      for (let bit = 0; bit < 31; bit++) {
        const power = 2 ** bit;
        if (Math.floor(literal / power) % 2 === 1) z = z.add(low.div(power).mod(2).mul(power));
      }
      return { sort: 'number', z, ...bits('int32') };
    }
    if (e.op === '>>' || e.op === '>>>') {
      // JavaScript uses the low five bits of the count.
      const shift = 2 ** (literal & 31);
      const value = e.op === '>>>' ? low : this.ctx.If(low.ge(2 ** 31), low.sub(2 ** 32), low);
      return { sort: 'number', z: value.div(shift), ...bits(e.op === '>>>' ? 'uint32' : 'int32') };
    }
    return operate(e.op, toWord(a), toWord(b))!;
  }

  /** Evaluate an expression whose sort does not admit null or undefined. */
  private expr(e: Expr, env: Env, path: Bool): Term {
    const value = this.anyExpr(e, env, path);
    if (value.sort === 'nullable') throw new Unsupported(e.loc, 'Expected a value, not null or undefined');
    if (value.sort === 'unknown') throw new Unsupported(e.loc, 'Expected a value of a known type');
    return value;
  }

  private anyExpr(e: Expr, env: Env, path: Bool): AnyTerm {
    const { loc } = e;
    if (--this.remaining < 0) throw new Unsupported(loc, 'Inlining budget exceeded');
    const evaluate = (x: Expr, guard = path) => this.expr(x, env, guard);
    switch (e.kind) {
      case 'symbol':
        return {
          sort: 'unknown',
          tag: this.ctx.Int.val(tags.indexOf('symbol')),
          views: {},
          identity: this.ctx.Int.const('#symbol:' + e.id),
        };
      case 'literal':
        if (e.value === null || e.value === undefined)
          return {
            sort: 'nullable',
            type: e.value === null ? 'null' : 'undefined',
            null: this.ctx.Bool.val(e.value === null),
            undefined: this.ctx.Bool.val(e.value === undefined),
          };
        if (typeof e.value === 'boolean') return bool(this.ctx.Bool.val(e.value));
        if (typeof e.value === 'string') return { sort: 'string', z: stringLiteral(this.ctx, e.value) };
        if (typeof e.value === 'bigint') return { sort: 'bigint', z: this.ctx.Int.val(e.value) };
        if (e.floating) return fp.floating(this.ctx.Float.val(e.value, this.ctx.Float.sort64()));
        if (!Number.isSafeInteger(e.value)) throw new Unsupported(loc, 'Expected a safe integer literal');
        return { sort: 'number', z: this.ctx.Int.val(e.value) };
      case 'convert': {
        if (e.target === 'unknown' && this.isArrayExpr(e.operand)) {
          // Evaluate the full expression (including all obligations). Only the
          // tag and an unconstrained reference escape this conversion.
          this.arrayValue(e.operand, env, path);
          const value: UnknownTerm = {
            sort: 'unknown',
            tag: this.ctx.Int.val(tags.indexOf('object')),
            views: {},
            identity: this.ctx.Int.const('#array identity ' + this.nextSymbol()),
          };
          this.queries.push({ assume: path.implies(classTest(value, 'isArray', 'Array')) });
          return value;
        }
        const unit = e.target === 'float64' && e.operand.kind === 'string' && e.operand.method === 'charCodeAt';
        if (unit && !this.unitIndexes.exact) return this.codeAt(e.operand as TextCall, env, path);
        if (unit) this.floatUnits.add(e.operand);
        const source = this.anyExpr(e.operand, env, path);
        if (source.sort === 'unknown' || source.sort === 'nullable' || source.sort === 'generic' || isMixed(e.target))
          return this.retype(e, source, env, path);
        if (e.target === 'bigint' && source.sort === 'number') return { sort: 'bigint', z: source.z };
        if (source.sort !== 'number' && source.sort !== 'float64')
          throw new Unsupported(loc, 'Expected a numeric conversion');
        // Keep the integer term for safe-integer guards, division and round
        // trips. Apply unary minus in binary64 to preserve the sign of zero.
        if (source.sort === 'number' && e.target === 'float64') {
          const { operand } = e;
          const minus = operand.kind === 'unary' && operand.op === '-';
          const arg = minus ? operand.operand : operand;
          if (arg.kind === 'literal' && typeof arg.value === 'number') {
            const z = this.ctx.Float.val(arg.value, this.ctx.Float.sort64());
            return { ...fp.floating(minus ? z.neg() : z), integer: source };
          }
          const choices = !source.negativeZero && fp.literals(source.z);
          if (choices) return { ...fp.choose(this.ctx, choices), integer: source };
        }
        const value =
          source.sort === 'float64'
            ? source.z
            : (source.original ??
              (source.word?.native ? toFloat(source.word) : undefined) ??
              fp.promote(source.z, source.negativeZero));
        if (e.target === 'number') {
          const from = source.sort === 'float64' ? source : fp.floating(value);
          const { integer, unsafe, needed } = this.integerFrom(from, path);
          if (unsafe)
            this.queries.push({
              loc,
              kind: !e.message ? 'integer-conversion' : needed ? 'needed-integer' : undefined,
              message: e.message ?? 'Conversion to int requires a safe integer',
              hint: e.hint,
              formula: path.and(unsafe),
            });
          return integer;
        }
        if (e.target === 'float32') {
          const whole = source.sort === 'float64' ? source.integer : source;
          // Every integer of this magnitude is a binary32 value.
          const small = whole?.z.ge(-(2 ** 24)).and(whole.z.le(2 ** 24));
          this.queries.push({
            loc,
            message: 'Conversion to float32 loses precision. Use Math.fround',
            formula: (small ? path.and(small.not()) : path).and(
              (source.sort === 'float64' ? source.binary32Loss : undefined) ?? value.neq(fp.fround(value)),
            ),
          });
        }
        // Conversion preserves the JS value. Retain the original term so
        // round trips never need to invert a symbolic FP conversion.
        return source.sort === 'float64' ? source : { ...fp.floating(value), integer: source };
      }
      case 'var': {
        this.guard(e, env, path);
        const value = env.get(e.name);
        if (
          !value ||
          value.sort === 'cells' ||
          value.sort === 'collection' ||
          value.sort === 'field' ||
          value.sort === 'shared'
        )
          throw new Unsupported(loc, 'Unknown variable ' + e.name);
        return value;
      }
      case 'null':
        if (!this.heap) throw new Unsupported(loc, 'Expected a method');
        return this.heap.null;
      case 'new':
        if (!this.heap) throw new Unsupported(loc, 'Expected a method');
        // ponytail: after a loop nothing would say which fields an object of an earlier iteration has.
        if (this.jumps.length) throw new Unsupported(loc, 'A new object in a loop is unsupported');
        if (e.shared) {
          const owner = this.object(e.shared.object, env, path);
          const index = this.expr(e.shared.index, env, path).z as Arith;
          const made = this.heap.make(this.heap.element(owner, index));
          if (!this.heap.knownStorage(owner)) throw new Unsupported(loc, 'A shared view needs a known backing store');
          return made;
        }
        return this.heap.make();
      case 'field': {
        const object = this.place(e, env, path);
        const map = this.fieldMap(e, env);
        if (!map) throw new Unsupported(loc, 'Unknown field ' + e.field);
        const when = e.entry ? ' at entry' : ' here';
        this.refuse(this.heap!.unset(map, object), `The field ${e.field} can have no value` + when, loc, path);
        return this.stored(map.read(object), path);
      }
      case 'length':
      case 'index': {
        const a = this.array(e.name, env);
        if (!a) throw new Unsupported(loc, 'Expected array parameter');
        if (e.kind === 'length') return { sort: 'number', z: a.length };
        const index = evaluate(e.index);
        if (index.sort !== 'number') throw new Unsupported(loc, 'Expected number index');
        if (!this.quantifierDepth && this.inputs.has(a)) this.reads.push({ array: a, index: index.z, path });
        this.queries.push({
          loc,
          kind: 'index-out-of-bounds',
          message: 'Array index out of bounds',
          formula: path.and(index.z.lt(0).or(index.z.ge(a.length))),
        });
        return this.stored(a.read(index.z), path);
      }
      case 'quantifier': {
        if (this.quantifierDepth >= 8 || ++this.quantifiers > 64)
          throw new Unsupported(loc, 'Quantifier budget exceeded');
        this.quantifierDepth++;
        const first = this.queries.length;
        const lower = evaluate(e.lower);
        const upper = evaluate(e.upper);
        if (lower.sort !== 'number' || upper.sort !== 'number')
          throw new Unsupported(loc, 'Expected safe integer bounds');
        const index = this.ctx.Int.const('bound' + this.nextSymbol());
        const range = index.ge(lower.z).and(index.lt(upper.z));
        // The runtime starts at lower, preserving -0. Incrementing -1
        // instead reaches +0, so only the initial index can carry the sign.
        const scope = new Map(env).set(e.name, {
          sort: 'number',
          z: index,
          negativeZero: lower.negativeZero?.and(index.eq(lower.z)),
        });
        // Definedness queries use an arbitrary free index, even for exists.
        // Bind it only in the predicate, never in the enclosing path.
        this.bounds.push(index);
        const body = predicate(this.expr(e.body, scope, path.and(range)), e.body.loc);
        this.bounds.pop();
        this.quantifierDepth--;
        for (let i = first; i < this.queries.length; i++) {
          if (impure(this.queries[i]!)) throw new Unsupported(loc, 'Impure quantified expression');
        }
        return bool(
          e.op === 'forall'
            ? this.forAll(index, range, upper.z.le(lower.z), body)
            : this.ctx.Exists([index], range.and(body)),
        );
      }
      case 'unary': {
        if (e.op === '!!') return bool(this.truth(this.anyExpr(e.operand, env, path), loc, env, path));
        if (e.op === '~' && e.operand.kind === 'unary' && e.operand.op === '~') {
          const input = evaluate(e.operand.operand);
          if (input.sort === 'float64' && input.quotient) {
            const { dividend, divisor } = input.quotient;
            const truncated = integerQuotient(this.ctx, 'trunc', dividend, divisor).z;
            // ToInt32 maps NaN and infinities to zero, and wraps finite integers modulo 2^32.
            const signed = truncated
              .add(2 ** 31)
              .mod(2 ** 32)
              .sub(2 ** 31);
            return { sort: 'number', z: this.ctx.If(divisor.z.eq(0), this.ctx.Int.val(0), signed) };
          }
          if (input.sort !== 'number' && input.sort !== 'float64') throw new Unsupported(loc, 'Expected a number');
          return complement(toWord(complement(toWord(input))));
        }
        const v = evaluate(e.operand);
        if (e.op === '!') {
          const { yes, no, exact } = apart(v);
          return bool(predicate(v, loc).not(), (yes ?? no) && { yes: no, no: yes, exact });
        }
        if (e.op === '~' && (v.sort === 'number' || v.sort === 'float64')) return complement(toWord(v));
        if (v.sort === 'float64') {
          if (e.op === '-')
            return v.choices
              ? fp.choose(this.ctx, v.choices, (x) => -x)
              : { ...fp.floating(v.z.neg()), bits: fp.bitsOf(v) };
          throw new Unsupported(loc, 'Expected numeric negation');
        }
        if (e.op === '-' && (v.sort === 'number' || v.sort === 'bigint'))
          return {
            sort: v.sort,
            z: v.z.neg(),
            negativeZero:
              v.sort === 'number' && !(this.ctx.isIntVal(v.z) && v.z.value() !== 0n)
                ? v.z.eq(0).and(minusZero(v).not())
                : undefined,
            ...(v.sort === 'number' && { word: word(() => toWord(v).neg()) }),
          };
        throw new Unsupported(loc, 'Unsupported unary operation ' + e.op);
      }
      case 'binary': {
        if (e.left.kind === 'array' && e.right.kind === 'array') {
          const [x, y] = [e.left, e.right].map((side) => this.arrayValue(side, env, path));
          const same = this.identityOf(x!).eq(this.identityOf(y!));
          if (!this.quantifierDepth) this.queries.push({ assume: same.implies(x!.length.eq(y!.length)) });
          return bool(same);
        }
        const a = this.anyExpr(e.left, env, path);
        if (a.sort === 'unknown' && ['??', '&&', '||'].includes(e.op)) {
          const holds = e.op === '??' ? hasTag(a, 'null', 'undefined').not() : this.truth(a, loc, env, path);
          const runs = e.op === '&&' ? holds : holds.not();
          const scope = new Map(env);
          const other = this.anyExpr(e.right, scope, path.and(runs));
          this.join(env, runs, scope, env, {}, loc);
          return select<AnyTerm>(this.ctx, runs, other, a, loc);
        }
        if (e.op === '??' || ((e.op === '&&' || e.op === '||') && a.sort !== 'boolean')) {
          const { null: isNull, undefined: isUndefined, value } = lifted(this.ctx, a);
          const holds = e.op === '??' ? isNull.or(isUndefined).not() : this.truth(a, loc, env, path);
          // Where the right side runs, it is the result.
          const runs = e.op === '&&' ? holds : holds.not();
          const scope = new Map(env);
          const other = this.anyExpr(e.right, scope, path.and(runs));
          this.join(env, runs, scope, env, {}, loc);
          if (e.op === '&&') return select(this.ctx, runs, other, a, loc);
          if (!value) return other;
          // The right side has the type of the result, which the left side without null and undefined has too.
          if (value.sort === 'generic' && other.sort === 'generic')
            return { ...other, z: this.ctx.If(runs, other.z, value.z) };
          if (other.sort !== 'nullable') return select(this.ctx, runs, other, value, loc);
          return select<AnyTerm>(this.ctx, runs, other, { ...other, ...lifted(this.ctx, value) }, loc);
        }
        if (e.op === '&&' || e.op === '||') {
          const left = predicate(a, loc);
          const side = e.op === '&&' ? 'yes' : 'no';
          const known = apart(a)[side];
          const scope = new Map(env);
          const other = this.within(known, () =>
            this.anyExpr(e.right, scope, path.and(e.op === '&&' ? left : left.not())),
          );
          const [yes, no] = e.op === '&&' ? [scope, env] : [env, scope];
          this.join(env, left, yes, no, apart(a), loc);
          if (other.sort === 'nullable') {
            const runs = e.op === '&&' ? left : left.not();
            return select<AnyTerm>(this.ctx, runs, other, { ...other, ...lifted(this.ctx, a) }, loc);
          }
          let right = predicate(other, loc);
          // In a guarded property (t !== 0 || ...), the second operand can
          // use the known value of t. Keep the original guard on all paths.
          const guard = e.left;
          if (guard.kind === 'binary' && guard.op === (e.op === '||' ? '!==' : '===') && guard.left.kind === 'var') {
            const term = env.get(guard.left.name);
            const value = floatingLiteral(guard.right);
            if (term?.sort === 'float64' && (value === 0 || value === 1)) right = fp.specialize(right, term.z, value);
          }
          if (e.op === '||' && this.inClause && this.ctx.isNot(left)) {
            const specialized = specializeText(left.children()[0] as Bool, right);
            if (specialized) right = specialized;
          }
          const both = [...(known ?? []), ...(apart(other)[side] ?? [])];
          return bool(e.op === '&&' ? left.and(right) : left.or(right), both.length ? { [side]: both } : undefined);
        }
        const b = this.anyExpr(e.right, env, path);
        if (a.sort === 'unknown' || b.sort === 'unknown') return this.compareUnknown(e, a, b, env, path);
        if (a.sort === 'nullable' || b.sort === 'nullable') return this.compareNullable(e, a, b, env, path);
        if (['&', '|', '^', '<<', '>>', '>>>'].includes(e.op)) return this.bitwise(e, a, b, path);
        if (a.sort !== b.sort) throw new Unsupported(loc, 'Mismatched operand types');
        if (/^(?:[!=]==|is)$/.test(e.op) && (a.sort === 'number' || a.sort === 'float64'))
          this.compared.push([a, b as Numeric]);
        if (a.sort === 'generic' && b.sort === 'generic') {
          if (e.op === 'is') return bool(a.z.eq(b.z));
          if (e.op !== '===' && e.op !== '!==') throw new Unsupported(loc, 'Unsupported operator ' + e.op);
          const equal = strictlyEqual(a, b);
          return bool(e.op === '===' ? equal : equal.not());
        }
        // Object.is of two values of a type parameter that the call gives another sort.
        if (e.op === 'is' && a.sort !== 'float64' && a.sort !== 'object') {
          const equal = (a.z as Bool).eq(b.z as Bool);
          return bool(a.sort === 'number' ? equal.and(minusZero(a).eq(minusZero(b as IntegerTerm))) : equal);
        }
        if (a.sort === 'string' && b.sort === 'string') {
          // Code-unit lexicographic order (IsLessThan, ECMA-262 §7.2.13) is
          // str.< over the BMP alphabet.
          switch (e.op) {
            case '===':
            case '!==': {
              const test = this.sameText(a.z, b.z);
              this.testCased(a.z, test, e.right, '^', '$');
              this.testCased(b.z, test, e.left, '^', '$');
              return bool(e.op === '===' ? test : test.not());
            }
            case '<':
              return bool(comparedUnit('<', a.z, b.z) ?? a.z.lt(b.z));
            case '<=':
              return bool(comparedUnit('<=', a.z, b.z) ?? a.z.le(b.z));
            case '>':
              return bool(comparedUnit('<', b.z, a.z) ?? b.z.lt(a.z));
            case '>=':
              return bool(comparedUnit('<=', b.z, a.z) ?? b.z.le(a.z));
            case '+':
              return this.concat(a.z.concat(b.z), path);
          }
        }
        if (a.sort === 'float64' || b.sort === 'float64') {
          if (a.sort !== 'float64' || b.sort !== 'float64') throw new Unsupported(loc, 'Expected two floats');
          if (e.op === '**') {
            const literalBase = floatingLiteral(e.left);
            if (literalBase !== undefined && Number.isFinite(literalBase) && literalBase > 1 && literalBase !== 2) {
              this.approximate();
              return fp.literalPower(literalBase, b);
            }
            if (floatingLiteral(e.right) === 3 && floatingLiteral(e.left) !== 2) {
              this.approximate();
              return fp.cube(a);
            }
            const square = floatingLiteral(e.right) === 2;
            if (!square && floatingLiteral(e.left) !== 2)
              throw new Unsupported(loc, 'Unsupported floating-point operation **');
            if (fp.constant(b.z) === undefined || square) this.approximate();
            if (square) return fp.square(a);
            const power = fp.powerOfTwo(b);
            if (!this.quantifierDepth && fp.constant(b.z) === undefined) {
              // Most proofs need only the bounds of the power, and not the bits of its exponent.
              this.relaxed.push([power.z, this.ctx.Float.const('#power' + power.z.id(), this.ctx.Float.sort64())]);
              this.relaxFacts.push(...fp.powerBounds(b.z, power.z));
              this.hosted.push({ input: b.z, result: power.z, value: (x) => 2 ** Number(x) });
            }
            return power;
          }
          const written = !this.testing && !this.loops && this.compareDigits(e.op, a, b);
          if (written) return bool(written);
          const wholes = this.wholes(e.op, a, b);
          if (wholes && !('limit' in wholes)) return bool(wholes);
          const integerPart = (t: fp.FloatTerm, x: Expr): fp.Sum | undefined => {
            const value = floatingLiteral(x) ?? (x.kind === 'unary' && x.op === '-' ? fp.constant(t.z) : undefined);
            if (t.integer) return fp.part(t.integer.z);
            // ±2^53 itself is representable. It can be a summand but
            // cannot serve as a safe comparison bound: 2^53 + 1 rounds
            // back to 2^53. Only compare a sum to a safe integer below.
            if ((e.op === '+' || e.op === '-') && value !== undefined && Math.abs(value) === 2 ** 53)
              return fp.part(this.ctx.Int.val(BigInt(value)));
            return Number.isSafeInteger(value) ? fp.part(this.ctx.Int.val(value!)) : undefined;
          };
          const [leftPart, rightPart] = [integerPart(a, e.left), integerPart(b, e.right)];
          if ((a.sum && rightPart) || (b.sum && leftPart)) {
            const comparison = compareIntegers(e.op, (leftPart ?? a.sum!).z, (rightPart ?? b.sum!).z);
            if (comparison) return bool(comparison);
          }
          // A reflexive strict comparison tests only for NaN. This keeps
          // the operands of a quotient visible to a matching input guard.
          if (a.nanCondition && (e.op === '===' || e.op === '!==') && a.z.eqIdentity(b.z))
            return bool(e.op === '===' ? a.nanCondition.not() : a.nanCondition);
          // Promotion is exact for safe integers. Keep quantified Object.is
          // checks in integer arithmetic instead of bit-blasting both casts.
          // A widened safe integer (for example a string length), a scaled one
          // or a safe-integer literal compares exactly as an integer. This
          // avoids a symbolic integer-to-binary64 conversion.
          if (a.integer || b.integer || a.scaled || b.scaled) {
            const exact = (t: fp.FloatTerm, x: Expr): [IntegerTerm, number] | undefined => {
              if (t.integer) return [t.integer, 0];
              if (t.scaled) return [t.scaled.base, t.scaled.exponent];
              const value = floatingLiteral(x);
              if (e.op !== 'is' && value !== undefined && Number.isSafeInteger(value))
                return [{ sort: 'number', z: this.ctx.Int.val(value) }, 0];
            };
            const left = exact(a, e.left);
            const right = exact(b, e.right);
            if (left && right) {
              const shift = Math.min(left[1], right[1]);
              const lift = ([t, k]: [IntegerTerm, number]): IntegerTerm => {
                if (k === shift) return t;
                const power = 2n ** BigInt(k - shift);
                return {
                  sort: 'number',
                  z: this.ctx.isIntVal(t.z) ? this.ctx.Int.val(t.z.value() * power) : t.z.mul(power),
                };
              };
              const [x, y] = [lift(left), lift(right)];
              const op = e.op === 'is' ? '===' : e.op;
              const words =
                !left[1] && !right[1]
                  ? (this.compareRemainder(op, left[0].z, right[0].z) ??
                    compareWords(op, left[0], right[0], this.words))
                  : // The bits of `(x >>> 0) / 2 ** 32` show at once that it is below 1, however x is made.
                    this.ctx.isIntVal(x.z) || this.ctx.isIntVal(y.z)
                    ? compareWords(op, x, y, false)
                    : undefined;
              const comparison = words ?? compareIntegers(op, x.z, y.z);
              if (comparison && !left[1] && !right[1]) this.alsoWords(op, left[0], right[0], comparison);
              if (comparison && e.op === 'is') return bool(comparison.and(minusZero(left[0]).eq(minusZero(right[0]))));
              if (comparison) return bool(comparison);
            }
          }
          // x % 1 === 0 is a test of x, which needs no subtraction.
          const [rest, other] = a.zeroCondition ? [a, b] : [b, a];
          if (rest.zeroCondition && (e.op === '===' || e.op === '!==') && fp.constant(other.z) === 0)
            return bool(e.op === '===' ? rest.zeroCondition : rest.zeroCondition.not());
          const own = equalsSource(e.op, a, b);
          if (own) return bool(own);
          if (e.op === '===' || e.op === '!==' || e.op === 'is') {
            const [value, literal] = fp.constant(b.z) === 0 ? [a.z, b.z] : [b.z, a.z];
            const known = fp.constant(literal) === 0 ? fp.zeroTest(value, this.zeroTests.inputs) : undefined;
            if (known && e.op === 'is') {
              const minus = Object.is(fp.constant(literal), -0);
              this.zeroTests.tests.push([a.z.eq(b.z), minus ? known.minus : known.zero.and(known.minus.not())]);
            } else if (known)
              this.zeroTests.tests.push([value.isZero(), known.zero], [fp.compare('===', a.z, b.z)!, known.zero]);
          }
          // Structural equality lets the solver propagate literal inputs.
          // Strict equality admits either signed zero and never matches NaN.
          if ((e.op === '===' || e.op === '!==') && e.right.kind === 'literal' && e.right.floating) {
            const equal = Number.isNaN(e.right.value)
              ? this.ctx.Bool.val(false)
              : e.right.value === 0
                ? a.z.isZero()
                : a.z.eq(b.z);
            return bool(e.op === '===' ? equal : equal.not());
          }
          // Avoid bit-blasting a complete binary64 product for a sign check.
          if (e.op === '<=' || e.op === '>=') {
            const [lower, upper] = e.op === '<=' ? [a, b] : [b, a];
            if (fp.magnifies(upper.z, lower.z)) return bool(lower.z.ge(0).or(lower.z.isInf()));
            if (fp.magnifies(lower.z, upper.z)) return bool(upper.z.le(0).or(upper.z.isInf()));
            const one = this.ctx.Float.val(1, this.ctx.Float.sort64());
            if (upper.nonnegativeOrNaN && lower.z.eqIdentity(this.ctx.Float.zero(this.ctx.Float.sort64())))
              return bool(fp.classify('isNaN', upper).not());
            if (lower.atMostOneOrNaN && upper.z.eqIdentity(one)) return bool(fp.classify('isNaN', lower).not());
            if (upper.atLeastMinusOneOrNaN && lower.z.eqIdentity(one.neg()))
              return bool(fp.classify('isNaN', upper).not());
          }
          const root = fp.rootLowerBound(e.op, a.z, b.z);
          if (root) return bool(root);
          const rounded =
            fp.roundedComparison(e.op, a, b) ?? fp.sharedEquality(e.op, a, b) ?? fp.compare(e.op, a.z, b.z);
          if (rounded) {
            // The solver seldom finds that ToUint32 makes no number larger that is not negative.
            for (const { limit, kept } of this.quantifierDepth ? [] : this.splitLimits)
              if (limit.eqIdentity(a.z) || limit.eqIdentity(b.z))
                this.queries.push({ assume: limit.ge(0).implies(fp.promote(kept).le(limit)) });
            const [counter, limit] = leftPart ? [a, b] : [b, a];
            const loop =
              (this.testing || (this.loops > 0 && !this.inClause && !this.quantifierDepth)) &&
              !leftPart !== !rightPart &&
              fp.constant(counter.z) === undefined &&
              !this.checked(limit.z);
            // A return inside the loop can compare a counter with a floating bound too.
            if (loop && !this.testing) this.eager = true;
            this.loopLimits.comparison(e.op, a, b, rounded, loop);
            const range = a.floorRange ?? b.floorRange;
            const bound = a.floorRange ? rightPart : leftPart;
            let inRange: Bool | undefined;
            if (range && bound && ['<', '>', '<=', '>='].includes(e.op)) {
              const below = (e.op === '<' || e.op === '<=') === !!a.floorRange;
              const end = below ? range.high : range.low;
              const [left, right] = a.floorRange ? [end, bound.z] : [bound.z, end];
              inRange = range.guard.and(compareIntegers(e.op, left, right)!);
            }
            const sufficient =
              inRange ??
              fp.unchangedInteger(e.op, a, b) ??
              fp.unitImplies(e.op, a, b) ??
              (this.inClause && !this.quantifierDepth && e.left.kind === 'var' && e.right.kind === 'var'
                ? fp.stepImplies(e.op, a.z, b.z)
                : undefined);
            // An ordering says that neither side is NaN. With a sum of squares, whose NaN test is one of its inputs,
            // the solver would find that out only from the rounded sum.
            const ordered = /^[<>]/.test(e.op) ? [a, b].filter((x) => x.nonnegativeOrNaN && x.nanCondition) : [];
            const test = ordered.reduce(
              (all, x) => all.and(fp.classify('isNaN', x).not()),
              sufficient ? sufficient.or(rounded) : rounded,
            );
            if (e.op === '===' || e.op === 'is') this.equalities.push({ op: e.op, left: a.z, right: b.z, test });
            if (sufficient) this.relaxed.push([rounded, this.ctx.Bool.const('#rounded' + this.relaxed.length)]);
            if (e.op !== 'is' && !a.integer && !b.integer && (a.guardedSum || b.guardedSum)) {
              const x = this.safePart(a),
                y = this.safePart(b);
              const exact = x && y && compareIntegers(e.op, x.z, y.z);
              if (exact)
                return bool(
                  this.ctx.If(
                    x.guard.and(y.guard),
                    exact,
                    this.orFree(test, this.ctx.Bool.const('#compared' + test.id())),
                  ),
                );
            }
            // In the safe-integer case use the same projection as a later
            // narrowing. This keeps index and range proofs in integer arithmetic.
            if (e.op !== 'is' && !!a.integer !== !!b.integer) {
              const x = a.integer ? b : a;
              const { partly } = x;
              if (!partly && !this.checked(x.z) && !this.integerTests.has(x.z.id())) return bool(test);
              const left = a.integer?.z ?? this.projected(a);
              const right = b.integer?.z ?? this.projected(b);
              const exact = compareIntegers(e.op, left, right);
              const rest = partly ? this.orFree(test, this.ctx.Bool.const('#compared' + test.id())) : test;
              if (exact) return bool(this.ctx.If(this.isSafe(x), exact, rest));
            }
            return bool(test);
          }
          const [m, n] = this.wholeTimes ? [fp.constant(a.z), fp.constant(b.z)] : [];
          if (e.op === '*' && m !== undefined && n !== undefined)
            return fp.floating(this.ctx.Float.val(m * n, this.ctx.Float.sort64()));
          const result = fp.arithmetic(this.ctx, e.op, a, b);
          if (e.op === '%' && !fp.isExactDivisor(fp.divisorSize(b.z))) this.approximate();
          const facts =
            result && !this.quantifierDepth
              ? result.remainder
                ? [fp.remainderFacts(result.remainder)]
                : fp.shiftedRemainder(e.op, a, b, result.z)
              : undefined;
          if (facts) {
            const z = result!.remainder?.rest ?? result!.z;
            this.relaxed.push([z, this.ctx.Float.const('#remainder' + z.id(), this.ctx.Float.sort64())]);
            this.relaxFacts.push(...facts);
          }
          if (result && this.loopLimits.from(e.op, result.z, [a, b])) this.eager = true;
          if (result && wholes) return { ...result, whole: wholes };
          const quotient = e.op === '/' &&
            a.integer &&
            b.integer && { quotient: { dividend: a.integer, divisor: b.integer } };
          if (result && e.op === '%' && a.integer && b.scaled && b.scaled.exponent < 0) {
            // The scaled divisor is exact. When division leaves no fraction and both operands are
            // nonnegative, integer mod agrees with the JavaScript remainder up to the sign of zero.
            const dividend = a.integer.z;
            const base = b.scaled.base.z;
            const scale = 2n ** BigInt(-b.scaled.exponent);
            const guard = dividend.ge(0).and(base.gt(0)).and(base.mod(scale).eq(0));
            result.guardedSum = { guard, z: dividend.mod(base.div(scale)) };
            result.partly = true;
          }
          if (result && (e.op === '*' || e.op === '/')) {
            const scaled =
              fp.scale(e.op, a, floatingLiteral(e.right), result) ??
              (e.op === '*' ? fp.scale(e.op, b, floatingLiteral(e.left), result) : undefined);
            if (scaled) return fp.dividedInteger(path, scaled) ?? { ...scaled, ...quotient };
          }
          if (result && this.usesExp && !this.quantifierDepth) {
            const facts = fp.interpolationFacts(e.op, a.z, b.z, result.z);
            if (facts) {
              this.relaxed.push([result.z, this.ctx.Float.const('#blend' + result.z.id(), this.ctx.Float.sort64())]);
              this.relaxFacts.push(...facts);
            }
          }
          if (result && e.op === '*' && this.shifted.size && !this.quantifierDepth)
            this.shiftedProducts.set(result.z.id(), result.z);
          if (
            result &&
            e.op === '+' &&
            !this.quantifierDepth &&
            Number.isFinite(floatingLiteral(e.right)) &&
            this.ctx.isConst(a.z)
          ) {
            // The guard and an assignment can use the same rounded sum.
            // Monotonicity bounds it against the representable addend, even
            // when an input so close to zero leaves that addend unchanged.
            const z = result.z;
            if (!this.inClause) this.shifted.add(z.id());
            else if (this.shifted.delete(z.id())) {
              this.relaxed.push([z, this.ctx.Float.const('#shift' + z.id(), this.ctx.Float.sort64())]);
              this.relaxFacts.push(a.z.le(0).implies(z.le(b.z)), a.z.ge(0).implies(z.ge(b.z)));
              // A guard can exclude the branches that use these products.
              // Their values need not be known to show those paths impossible.
              for (const [id, product] of this.shiftedProducts)
                this.relaxed.push([product, this.ctx.Float.const('#product' + id, this.ctx.Float.sort64())]);
              this.shiftedProducts.clear();
            }
          }
          if (result && e.op === '/' && !a.integer && !this.quantifierDepth && floatingLiteral(e.left) === undefined) {
            const divisor = floatingLiteral(e.right) ?? fp.constantFactor(b.z);
            if (divisor !== undefined && Number.isFinite(divisor) && divisor >= 1) {
              // See integerQuotient. Date fields are safe integers or NaN.
              if (a.whole && Number.isSafeInteger(divisor) && a.whole.limit <= Number.MAX_SAFE_INTEGER)
                return { ...result, floor: { ...a.whole, z: a.whole.z.div(divisor) } };
              const x = a.z;
              const q = result.z;
              // Rounding preserves weak sign even on underflow. The representable
              // dividend itself bounds the magnitude of the rounded quotient.
              this.relaxed.push([q, this.ctx.Float.const('#quotient' + q.id(), this.ctx.Float.sort64())]);
              this.relaxFacts.push(
                q.isNaN().eq(x.isNaN()),
                x.ge(0).implies(q.ge(0)),
                x.le(0).implies(q.le(0)),
                x.le(b.z).implies(q.le(1)),
                x.isNaN().or(q.abs().le(x.abs())),
              );
            } else if (divisor === undefined && b.integer) {
              // A direct promotion is exact for safe integers. For a guarded projection or a signed
              // zero, test the actual divisor. The converse is false because division can underflow.
              const q = result.z;
              const direct = fp.promoted(b.z);
              const nonzero = direct ? safe(direct).and(direct.neq(0)) : b.z.isZero().not().and(b.z.isNaN().not());
              if (direct && result.nanCondition) {
                const invalid = fp.classify('isNaN', a).or(a.z.isZero().and(direct.eq(0)));
                result.nanCondition = this.ctx.If(safe(direct), invalid, result.nanCondition);
              }
              this.relaxed.push([q, this.ctx.Float.const('#quotient' + q.id(), this.ctx.Float.sort64())]);
              this.relaxFacts.push(path.and(a.z.isZero()).and(nonzero).implies(q.isZero()));
            }
          }
          const order = result && e.op === '-' && !this.quantifierDepth ? fp.quotientOrder(result.z) : [];
          if (result && order.length) {
            this.relaxed.push([result.z, this.ctx.Float.const('#order' + result.z.id(), this.ctx.Float.sort64())]);
            this.relaxFacts.push(...order);
          }
          if (result && e.op === '/' && a.integer && b.integer) {
            // The largest finite quotient of two safe integers has magnitude
            // at most MAX_SAFE_INTEGER. A zero divisor is the only exception.
            result.finiteCondition = b.integer.z.neq(0);
            result.nanCondition = a.integer.z.eq(0).and(b.integer.z.eq(0));
            result.ratio = true;
            if (!this.quantifierDepth) this.ratios.push([result.z, this.ratio(a.integer, b.integer, result.z)]);
          }
          if (result && e.op === '/' && a.integer) {
            const divisor = fp.constant(b.z);
            if (divisor && Number.isFinite(divisor)) result.zeroDividend = a.integer.z;
          }
          if (result && e.op === '+') {
            const product = a.floorProduct ?? b.floorProduct;
            const offset = a.floorProduct ? b.integer : a.integer;
            if (product && offset && !this.quantifierDepth) {
              // As for conversion of floor(t * n), t < 1 keeps the product strictly below a positive
              // safe integer n. Adding the offset is exact when both ends of the sum are safe.
              const {
                factor: { z: t },
                bound: { z: n },
              } = product;
              const low = offset.z;
              const high = low.add(n).sub(1);
              const guard = t.ge(0).and(t.lt(1)).and(n.gt(0)).and(safe(n)).and(safe(low)).and(safe(high));
              result.floorRange = { guard, low, high };
            }
            if (a.integer && b.zeroDividend) result.shiftedInteger = { base: a.integer.z, dividend: b.zeroDividend };
            if (b.integer && a.zeroDividend) result.shiftedInteger = { base: b.integer.z, dividend: a.zeroDividend };
          }
          if (result && e.op === '*') {
            if (b.integer) result.product = { factor: a, bound: b.integer };
            else if (a.integer) result.product = { factor: b, bound: a.integer };
          }
          if (result)
            result.word = arithmeticWord(e.op, a, b, result.z, this.quantifierDepth ? undefined : this.relaxed);
          // A scaled integer is a binary64 value too, so one sum of two such values rounds only once.
          const [first, second] = [leftPart ?? fp.scaledPart(a), rightPart ?? fp.scaledPart(b)];
          const [x, y] = [first ?? a.sum, second ?? b.sum];
          if (result && this.wholeMeasure && (e.op === '+' || e.op === '-')) {
            const [left, right] = [leftPart, rightPart].map((part) => part && { z: part.z, limit: 2 ** 53 });
            result.rounded = fp.roundSum(e.op, left ?? a.rounded, right ?? b.rounded);
          }
          if (result && x && y && (e.op === '+' || e.op === '-')) {
            const nonnegative = e.op === '+' && x.nonnegative && y.nonnegative;
            if (nonnegative || (first && second))
              result.sum = { z: e.op === '+' ? x.z.add(y.z) : x.z.sub(y.z), nonnegative };
          }
          // A masked digit times a whole power of two, or the addition of
          // that product to a checked accumulator. Keep every intermediate guard.
          if (result && (e.op === '*' || e.op === '+') && (a.guardedSum || b.guardedSum)) {
            const x = this.safePart(a),
              y = this.safePart(b);
            if (x && y) {
              const z = e.op === '*' ? x.z.mul(y.z) : x.z.add(y.z);
              result.guardedSum = { guard: x.guard.and(y.guard), z };
              result.partly = true;
            }
          }
          if (result && (e.op === '+' || e.op === '-') && !!leftPart !== !!rightPart) {
            const operand = leftPart ? b : a;
            // Seeing an isSafeInteger test does not mean it held. Under the guard, the
            // exact integer sum agrees with the rounded result whenever that result is safe.
            const { partly } = operand;
            if (partly || this.checked(operand.z)) {
              const integerOf = (x: fp.FloatTerm) => (partly ? this.projected(x) : this.project(x.z));
              const left = leftPart?.z ?? integerOf(a);
              const right = rightPart?.z ?? integerOf(b);
              const z = e.op === '+' ? left.add(right) : left.sub(right);
              result.guardedSum = { guard: this.isSafe(operand), z };
              if (partly) result.partly = true;
            }
          }
          if (result) {
            const integral = ['+', '-', '*'].includes(e.op) && fp.isIntegral(a) && fp.isIntegral(b);
            return {
              ...result,
              ...quotient,
              scaledUnit: fp.scaleUnit(e.op, a, b),
              bits: fp.resultBits(e.op, a, b),
              integral,
            };
          }
          throw new Unsupported(loc, 'Unsupported floating-point operation ' + e.op);
        }
        if (a.sort === 'object' && b.sort === 'object' && this.heap) {
          const pairs = [this.heap.pair(a, b)];
          if (e.op === '===') return bool(a.z.eq(b.z), { no: pairs, exact: true });
          if (e.op === '!==') return bool(a.z.neq(b.z), { yes: pairs, exact: true });
          if (e.op === 'disjoint') return bool(this.heap.disjoint(a, b), { yes: [this.heap.storage(a, b)] });
        }
        if (a.sort !== 'number' || b.sort !== 'number') {
          if (e.op === '===') return bool(a.z.eq(b.z));
          if (e.op === '!==') return bool(a.z.neq(b.z));
        }
        if (a.sort === 'boolean' || b.sort === 'boolean' || a.sort === 'string' || b.sort === 'string')
          throw new Unsupported(loc, 'Expected integers');
        if (a.sort === 'object' || b.sort === 'object' || a.sort === 'generic' || b.sort === 'generic')
          throw new Unsupported(loc, 'Objects support only === and !==');
        const comparison =
          this.compareRemainder(e.op, a.z, b.z) ??
          compareWords(e.op, a, b, this.words) ??
          compareIntegers(e.op, a.z, b.z);
        if (comparison) {
          this.alsoWords(e.op, a, b, comparison);
          return bool(comparison);
        }
        switch (e.op) {
          case '+':
            return this.arithmetic(
              a.sort,
              a.z.add(b.z),
              path,
              loc,
              a.sort === 'number' ? minusZero(a).and(minusZero(b)) : undefined,
              () => toWord(a).add(toWord(b)),
              [a, b],
            );
          case '-':
            return this.arithmetic(
              a.sort,
              a.z.sub(b.z),
              path,
              loc,
              a.sort === 'number' ? minusZero(a).and(b.z.eq(0)).and(minusZero(b).not()) : undefined,
              () => toWord(a).sub(toWord(b)),
              [a, b],
            );
          case '*':
            this.multiplies ||= !this.ctx.isIntVal(a.z) && !this.ctx.isIntVal(b.z);
            return this.arithmetic(
              a.sort,
              a.z.mul(b.z),
              path,
              loc,
              a.sort === 'number'
                ? a.z
                    .eq(0)
                    .or(b.z.eq(0))
                    .and(signed(a).xor(signed(b)))
                : undefined,
              () => toWord(a).mul(toWord(b)),
              [a, b],
            );
          case '/':
          case '%': {
            if (
              a.sort === 'number' &&
              e.op === '%' &&
              e.right.kind === 'literal' &&
              typeof e.right.value === 'number' &&
              e.right.value > 0
            ) {
              const divisor = e.right.value;
              // The checked conversion preserves ordering. Ask the original
              // float for its sign without expanding its projection to Int.
              const negative = a.original ? a.original.lt(0) : a.z.lt(0);
              const z = this.ctx.If(negative, a.z.neg().mod(divisor).neg(), a.z.mod(divisor));
              const zero = a.z.mod(divisor).eq(0);
              // The entry keeps the term, so that no other one gets its id.
              this.remainders.set(z.id(), { z, zero });
              return { sort: 'number', z, negativeZero: zero.and(signed(a)) };
            }
            if (a.sort === 'number' && e.op === '%') {
              this.queries.push({
                loc,
                kind: 'division-by-zero',
                message: 'Division by zero',
                formula: path.and(b.z.eq(0)),
              });
              const abs = (x: Arith) => this.ctx.If(x.lt(0), x.neg(), x);
              const magnitude = abs(a.z).mod(abs(b.z));
              const z = this.ctx.If(a.z.lt(0), magnitude.neg(), magnitude);
              return { sort: 'number', z, negativeZero: z.eq(0).and(signed(a)) };
            }
            if (
              a.sort === 'number' &&
              e.right.kind === 'literal' &&
              typeof e.right.value === 'number' &&
              e.right.value > 0
            ) {
              // For a positive integer divisor an exact quotient is itself a safe integer.
              // Its zero, if any, has the sign of the dividend.
              this.queries.push({
                loc,
                message: 'Unsupported division: the quotient may not be an integer',
                formula: path.and(a.z.mod(b.z).neq(0)),
              });
              return { sort: 'number', z: a.z.div(b.z), negativeZero: minusZero(a) };
            }
            if (a.sort !== 'bigint') throw new Unsupported(loc, 'Expected bigint division');
            this.queries.push({
              loc,
              kind: 'division-by-zero',
              message: 'Division by zero',
              formula: path.and(b.z.eq(0)),
            });
            // SMT integer division rounds differently from JS for negatives.
            const abs = (x: Arith) => this.ctx.If(x.lt(0), x.neg(), x);
            const mag = abs(a.z).div(abs(b.z));
            const quotient = this.ctx.If(a.z.lt(0).xor(b.z.lt(0)), mag.neg(), mag);
            return { sort: 'bigint', z: e.op === '/' ? quotient : a.z.sub(quotient.mul(b.z)) };
          }
          default:
            throw new Unsupported(loc, 'Unsupported operator ' + e.op);
        }
      }
      case 'test':
        return bool(this.typeTest(e, env, path));
      case 'coerce':
        return this.coerce(e, env, path);
      case 'lengthOf':
        return this.unknownLength(e, env, path);
      case 'elementOf': {
        const value = this.untyped(this.anyExpr(e.operand, env, path), loc);
        this.queries.push({
          loc,
          message: `${named(e.operand)} can be something other than an array`,
          formula: path.and(classTest(value, 'isArray', 'Array').not()),
        });
        return elementOf(value, this.expr(e.index, env, path).z as Arith);
      }
      case 'date':
        return e.of === 'made' ? this.newDate(e, env, path) : this.dateValue(e, env, path);
      case 'conditional': {
        const value = evaluate(e.test);
        const test = predicate(value, loc);
        const left = new Map(env),
          right = new Map(env);
        const yes = this.within(apart(value).yes, () => this.anyExpr(e.yes, left, path.and(test)));
        const no = this.within(apart(value).no, () => this.anyExpr(e.else, right, path.and(test.not())));
        this.join(env, test, left, right, apart(value), loc);
        return select(this.ctx, test, yes, no, loc);
      }
      case 'binding': {
        const init = e.value;
        const proof =
          this.quantifierDepth > 0 &&
          init.kind === 'call' &&
          this.functions.some((fn) => fn.name === init.name && fn.lemma);
        if (proof && this.starting) throw new Unsupported(loc, 'A started call cannot contain a proof');
        const value: AnyTerm | Shared | undefined = proof
          ? this.unexecuted(() => this.call(init, env, path, true).result)
          : this.isArrayExpr(init)
            ? { sort: 'shared', array: this.arrayValue(init, env, path) }
            : this.anyExpr(init, env, path);
        // A call in it can change fields, so it runs in this state and not in a copy.
        const before = env.get(e.name);
        env.set(e.name, value);
        let holds = path;
        if (e.check) {
          const test = predicate(this.clause(e.check.expr, env, path), e.loc);
          this.queries.push({
            loc,
            message: e.check.message ?? 'Type invariant failed: ' + e.check.refinement,
            formula: path.and(test.not()),
          });
          holds = path.and(test);
        }
        const result = this.anyExpr(e.body, env, holds);
        if (before) env.set(e.name, before);
        else env.delete(e.name);
        return result;
      }
      case 'math': {
        // Classification never coerces its argument. Evaluate it even when
        // its static sort determines the answer, to check intermediate safety.
        if (['isNaN', 'isFinite', 'isInteger', 'isSafeInteger'].includes(e.method)) {
          const value = this.anyExpr(e.args[0], env, path);
          if (value.sort === 'unknown') {
            // It is false for every other type.
            if (!value.views.number) return bool(this.ctx.Bool.val(false));
            const scope = new Map(env).set('#value', value.views.number);
            const test = this.expr({ ...e, args: [{ kind: 'var', name: '#value', loc }] }, scope, path);
            return bool(hasTag(value, 'number').and(predicate(test, loc)));
          }
          if (value.sort === 'nullable') {
            // It is false for null and undefined.
            if (!value.value) return bool(this.ctx.Bool.val(false));
            const scope = new Map(env).set('#value', value.value);
            const test = this.expr({ ...e, args: [{ kind: 'var', name: '#value', loc }] }, scope, path);
            return bool(value.null.or(value.undefined).not().and(predicate(test, loc)));
          }
          if (value.sort === 'float64') {
            // A field used as a cursor can be tested in a precondition. Comparisons then share the
            // projection of its original value with the index read, guarded by isSafe.
            if (
              e.method === 'isInteger' &&
              (e.args[0].kind === 'field' || (this.executing && !this.inClause && narrowsNumbers(this.executing)))
            )
              this.integerTests.add(value.z.id());
            if (e.method === 'isSafeInteger') {
              this.checkedIntegers.add(value.z.id());
              if (value.guardedSum && value.partly) return bool(this.isSafe(value));
            }
            const test = fp.classify(e.method, value);
            // Whether a sum of rounded values is whole depends only on its size. Only a proof uses this.
            if (value.integral && !value.bits && !this.quantifierDepth && /^is(Safe)?Integer$/.test(e.method)) {
              const { relaxed, facts, size } = fp.sizeFacts(value.z);
              const most = e.method === 'isInteger' ? Number.MAX_VALUE : Number.MAX_SAFE_INTEGER;
              if (size) this.relaxed.push([test, size.abs().le(most)], ...relaxed);
              this.relaxFacts.push(...facts);
            }
            if (e.method === 'isInteger' || e.method === 'isSafeInteger')
              this.loopLimits.whole(e.method, value.z, test);
            return bool(test);
          }
          if (value.sort === 'generic') {
            if (e.method !== 'isNaN') throw new Unsupported(loc, 'Unsupported test of a type parameter');
            return bool(isValue(value, 'NaN'));
          }
          return bool(this.ctx.Bool.val(value.sort === 'number' && e.method !== 'isNaN'));
        }
        if (isConversion(e.method)) {
          const value = evaluate(e.args[0]!);
          if (e.method === 'Number' && value.sort === 'bigint') {
            // A larger one would round to the nearest binary64 value. There is no bigint -0.
            this.queries.push({
              loc,
              message: 'Number(x) of a bigint requires a safe integer',
              formula: path.and(safe(value.z).not()),
            });
            return { sort: 'number', z: value.z };
          }
          if (e.method === 'BigInt' && value.sort === 'string') return this.parsedBigint(value.z, path, loc);
          const whole = value.sort === 'float64' ? value.integer : value;
          if (e.method === 'BigInt' && whole?.sort === 'number') return { sort: 'bigint', z: whole.z };
          if (e.method !== 'BigInt' || value.sort !== 'float64') throw new Unsupported(loc, 'Unexpected conversion');
          if (value.rounded) return { sort: 'bigint', z: value.rounded.z };
          const n = this.ctx.ToInt(value.z.toReal());
          this.queries.push({
            loc,
            message: 'BigInt(x) throws a RangeError unless x is an integer',
            formula: path.and(fp.classify('isInteger', value).not()),
          });
          // The first arm has the same value. It is the term that comparisons of a safe x use.
          const near = this.ctx.If(fp.classify('isSafeInteger', value), this.project(value.z), n);
          return { sort: 'bigint', z: this.checkedIntegers.has(value.z.id()) ? near : n };
        }
        const quotient = e.args[0];
        if (e.quotient && quotient) {
          let a: Term | undefined;
          let b: Term | undefined;
          if (quotient.kind === 'binary') {
            a = evaluate(quotient.left);
            b = evaluate(quotient.right);
          } else {
            // The term of a constant keeps the operands it was computed from.
            const value = evaluate(quotient);
            if (value.sort === 'float64') ({ dividend: a, divisor: b } = value.quotient ?? {});
          }
          if (a?.sort !== 'number' || b?.sort !== 'number') throw new Unsupported(loc, 'Expected safe integers');
          if (e.method === 'round' && literalInteger(b.z) === undefined) this.approximate();
          this.queries.push({
            loc: quotient.loc,
            kind: 'division-by-zero',
            message: 'Division by zero',
            formula: path.and(b.z.eq(0)),
          });
          return integerQuotient(this.ctx, e.method, a, b);
        }
        const terms = e.args.map((arg) => evaluate(arg));
        if (e.method === 'imul') {
          const [a, b] = terms;
          if ((a.sort !== 'number' && a.sort !== 'float64') || (b.sort !== 'number' && b.sort !== 'float64'))
            throw new Unsupported(loc, 'Math.imul requires numbers');
          if (this.words || a.sort === 'float64' || b.sort === 'float64')
            return fromBits(toWord(a).mul(toWord(b)), 'int32');
        }
        if (e.spread) {
          const array = this.arrayValue(e.spread, env, path);
          const size = difference(array.length, this.ctx.Int.val(0), new Map());
          if (size === undefined || size > 32) return this.extreme(e.method === 'min', array, terms, loc);
          for (let i = 0; i < Number(size); i++) terms.push(array.read(this.ctx.Int.val(i)) as Term);
          const best = e.method === 'min' ? Infinity : -Infinity;
          if (!terms.length) return fp.floating(this.ctx.Float.val(best, this.ctx.Float.sort64()));
          // Without a fixed argument, the result can be infinite, so its sort is that of any number.
          const float = !e.args.length || terms[0]!.sort === 'float64';
          if (float) terms.forEach((term, i) => (terms[i] = floatOf(term as Numeric)));
        }
        if (terms[0]?.sort === 'float64') {
          const args = terms.map((term) => {
            if (term.sort !== 'float64') throw new Unsupported(loc, 'Expected binary64 operands');
            return term.z;
          });
          if (errorChecks.includes(e.method)) {
            const budget = floatingLiteral(e.args.at(-1)!);
            if (budget === undefined) throw new Unsupported(loc, 'Expected literal error budget');
            return bool(fp.withinError(e.method, args, budget));
          }
          if (e.method === 'sqrt') {
            if (this.heap) this.hasExpensiveMath = true;
            return fp.sqrt(terms[0]);
          }
          if (fp.abstractMathArity(e.method)) {
            this.approximate();
            return fp.abstractMath(this.ctx, e.method, args);
          }
          if (e.method === 'fround' && terms[0].binary32) return terms[0];
          const { choices } = terms[0];
          const whole = this.wholeTimes ? fp.wholeOf(terms[0]) : terms[0].whole;
          if (whole && ['floor', 'ceil', 'trunc', 'round'].includes(e.method)) return terms[0];
          const size = whole && e.method === 'abs' ? this.ctx.If(whole.z.lt(0), whole.z.neg(), whole.z) : undefined;
          if (choices && ['floor', 'ceil', 'trunc', 'round', 'sign', 'abs'].includes(e.method))
            return fp.choose(this.ctx, choices, Math[e.method as 'floor']);
          const value = e.method === 'fround' ? fp.fround(args[0]) : fp.math(this.ctx, e.method, args);
          if (e.method === 'fround' && value) return { ...fp.floating(value), binary32: true };
          if (!value) throw new Unsupported(loc, 'Unsupported float64 Math.' + e.method);
          this.loopLimits.from(e.method, value, terms as fp.FloatTerm[]);
          // Extrema select an input unless any argument is NaN.
          if (e.method === 'min' || e.method === 'max') {
            const inputs = terms as fp.FloatTerm[];
            return {
              ...fp.floating(value),
              ...fp.unitBounds(this.ctx, e.method, inputs),
              nanCondition: this.ctx.Or(...inputs.map((t) => fp.classify('isNaN', t))),
            };
          }
          if (e.method === 'abs')
            return {
              ...fp.floating(value),
              nonnegativeOrNaN: true,
              atLeastMinusOneOrNaN: true,
              atMostOneOrNaN: terms[0].atLeastMinusOneOrNaN && terms[0].atMostOneOrNaN,
              nanCondition: fp.classify('isNaN', terms[0]),
              whole: size && { ...whole!, z: size, minusZero: undefined },
            };
          const result: fp.FloatTerm = {
            ...fp.floating(value),
            scaledUnit: fp.roundUnit(e.method as 'floor' | 'ceil' | 'trunc' | 'round' | 'sign', terms[0]),
            integral: true,
          };
          if (e.method === 'floor') result.floorOf = args[0];
          if (e.method === 'round') result.roundedFrom = args[0];
          if (e.method === 'floor' && terms[0].floor) result.whole = terms[0].floor;
          if (e.method === 'floor' && terms[0].product) result.floorProduct = terms[0].product;
          return result;
        }
        const integers = terms.map((term) => {
          if (term.sort !== 'number') throw new Unsupported(loc, 'Expected safe integers');
          return term;
        });
        const args = integers.map((term) => term.z);
        const [a, b] = args;
        // oxlint-disable-next-line typescript/unbound-method -- the z3 binding's functions do not use `this`
        const choose = this.ctx.If;
        let z: Arith;
        switch (e.method) {
          case 'abs':
            z = choose(a.lt(0), a.neg(), a);
            break;
          case 'min':
            z = args.reduce((x, y) => choose(x.lt(y), x, y));
            break;
          case 'max':
            z = args.reduce((x, y) => choose(x.gt(y), x, y));
            break;
          case 'imul':
            // Shift before taking the modulus to produce a signed 32-bit result.
            z = a
              .mul(b)
              .add(2 ** 31)
              .mod(2 ** 32)
              .sub(2 ** 31);
            break;
          case 'clz32': {
            const bits = a.mod(2 ** 32);
            z = this.ctx.Int.val(32);
            for (let i = 0; i < 32; i++) z = choose(bits.ge(2 ** i), this.ctx.Int.val(31 - i), z);
            break;
          }
          case 'sign':
            z = choose(a.lt(0), this.ctx.Int.val(-1), choose(a.gt(0), this.ctx.Int.val(1), this.ctx.Int.val(0)));
            break;
          case 'floor':
          case 'ceil':
          case 'trunc':
          case 'round':
            z = a;
            break;
          default:
            throw new Unsupported(loc, 'Unknown Math intrinsic');
        }
        let negativeZero: Bool | undefined;
        if (['sign', 'floor', 'ceil', 'trunc', 'round'].includes(e.method)) negativeZero = integers[0].negativeZero;
        if (e.method === 'min' || e.method === 'max') {
          const signs = integers.map(signed);
          negativeZero = z.eq(0).and(e.method === 'min' ? this.ctx.Or(...signs) : this.ctx.And(...signs));
        }
        return { sort: 'number', z, negativeZero };
      }
      case 'string': {
        const format = numberFormats.find((method) => method === e.method);
        if (format) {
          const x = evaluate(e.args[0]!);
          const digits = e.args[1] && evaluate(e.args[1]);
          if (
            (x.sort !== 'number' && x.sort !== 'float64') ||
            (digits && digits.sort !== 'number' && digits.sort !== 'float64')
          )
            throw new Unsupported(loc, `Expected numbers in ${format}`);
          if (digits) {
            // ToIntegerOrInfinity truncates toward zero and maps NaN to zero.
            const invalid =
              format === 'toPrecision'
                ? digits.z.ge(1).and(digits.z.lt(101)).not()
                : digits.z.le(-1).or(digits.z.ge(101));
            // Only toFixed looks at the digits before it returns the text of NaN or an infinity.
            const reached = format === 'toFixed' || x.sort !== 'float64' ? path : path.and(fp.classify('isFinite', x));
            this.queries.push({ loc, message: `${format} precision out of range`, formula: reached.and(invalid) });
          }
          // Use the host's binary64 formatting, including ties, signed zero and nonfinite values.
          // Keep the range obligation above even when both arguments are constants.
          const literal = (expr: Expr): number | undefined => {
            if (expr.kind === 'literal' && typeof expr.value === 'number') return expr.value;
            if (expr.kind === 'unary' && expr.op === '-') {
              const operand = literal(expr.operand);
              if (operand !== undefined) return -operand;
            }
          };
          const known = (term: fp.FloatTerm | fp.IntegerTerm) =>
            term.sort === 'float64'
              ? fp.constant(term.z)
              : this.ctx.isIntVal(term.z)
                ? Number(term.z.value())
                : undefined;
          const value = literal(e.args[0]!) ?? known(x);
          const precision = digits && (literal(e.args[1]!) ?? known(digits));
          if (value !== undefined && (!digits || precision !== undefined))
            try {
              return { sort: 'string', z: stringLiteral(this.ctx, value[format](precision)) };
            } catch {
              // A RangeError. The query above fails too.
            }
          // Keep equal symbolic calls consistent, but leave the actual digits unspecified for values that are not known.
          const { ctx } = this;
          const given = digits ? [x.z, digits.z] : [x.z];
          const z = ctx.Function.declare('#' + format, ...given.map((arg) => arg.sort), ctx.String.sort()).call(
            ...given,
          ) as Seq;
          this.approximate();
          if (!this.quantifierDepth) {
            const assumption = { assume: ctx.Bool.val(true) };
            this.queries.push(assumption);
            this.formatted.push({
              print: (value, places) => value[format](places),
              args: digits ? [x, digits] : [x],
              text: z,
              assumption,
            });
            if (format === 'toExponential') this.digits.used = true;
            if (format === 'toExponential' && this.digits.allowed) this.exponentialFacts(x, z);
          }
          // With no fractional places, 9.5 is the first nonnegative value that rounds to two digits.
          // -0 prints as 0, but any strictly negative value also prints a sign.
          if (format === 'toFixed' && precision === 0 && !this.quantifierDepth) {
            const digit = x.z.ge(0).and(x.sort === 'number' ? x.z.le(9) : x.z.lt(9.5));
            this.queries.push({ assume: digit.implies(z.length().eq(1)) });
          }
          const text = ctx.If(z.length().gt(0), z, ctx.String.val('0'));
          return { sort: 'string', z: format === 'toFixed' || x.sort !== 'float64' ? text : this.special(x.z, text) };
        }
        if (e.method === 'toUpperCase') {
          const upper = upperDigits(e.args[0]!);
          if (upper) return evaluate(upper);
        }
        if (e.spread) return this.codesText(this.arrayValue(e.spread, env, path), env, path, loc);
        const indexed = ['charAt', 'charCodeAt', 'codePointAt'].includes(e.method);
        const step = e.method === 'slice' && !this.inClause && !this.imagined && sliceStep(e.args);
        const operands: Term[] = [];
        for (const arg of e.args) {
          const [text, first] = operands;
          if (
            step &&
            operands.length === 2 &&
            text?.sort === 'string' &&
            this.short(text.z) &&
            first?.sort === 'number'
          ) {
            // The start was already checked. Adding a length is exact within the safe range.
            // Beyond it the exact and rounded sums both clamp to the end of this string.
            const count = evaluate(step);
            if (count.sort !== 'number') throw new Unsupported(loc, 'Expected a string length');
            operands.push({ sort: 'number', z: first.z.add(count.z) });
          } else if (e.method === 'fromCharCode') {
            operands.push({ sort: 'number', z: this.codeUnit(arg, env, path) });
          } else if (indexed && operands.length > 0) {
            operands.push({ sort: 'number', z: this.unitIndex(arg, env, path) });
          } else operands.push(evaluate(arg));
        }
        if (e.method === 'String') {
          const x = operands[0]!;
          if (x.sort === 'float64') {
            if (!x.integer) return this.numberText(x, path);
            operands[0] = x.integer;
          }
        }
        if (e.method === 'radixText') {
          const [x, radix, upper] = operands;
          if (x!.sort === 'float64') {
            if (!x.integer) return this.radixText(x, radix as Whole, upper as Whole | undefined);
            operands[0] = x.integer;
          }
        }
        // Remaining methods take only strings and integers.
        const args = operands as (StringTerm | Whole)[];
        // The body of a quantifier or a callback must stay free of assumptions.
        const lemma = (fact: Bool) => {
          if (!this.quantifierDepth) this.queries.push({ assume: fact });
        };
        if (e.method === 'test') {
          const test = matchTest(args[0]!.z as Seq, e.regex!, lemma);
          // Only some matches are known for a large Unicode property, so a counterexample can be impossible.
          const { surely, maybe } = matchBounds(e.regex!);
          if (surely !== maybe) this.approximate();
          this.testCased(args[0]!.z as Seq, test, e.regex!);
          const { start, end, runs = [] } = exactMatch(e.regex!) ?? {};
          const ranges = runs.flatMap(({ units }) => units.ranges);
          if (start && end && ranges.length && !this.quantifierDepth)
            this.alphabets.push({
              text: args[0]!.z as Seq,
              test,
              min: Math.min(...ranges.map(({ min }) => min)),
              max: Math.max(...ranges.map(({ max }) => max)),
            });
          return { sort: 'boolean', z: test };
        }
        // This makes other proofs harder, so at first it is only for the texts that are padded.
        const counted = (n: Arith, digits: Seq) =>
          lemma(safe(n).implies(digits.length().eq(decimalLength(this.ctx, n))));
        const [padded] = args;
        if (e.method.startsWith('pad') && padded?.sort === 'string' && padded.decimalInteger)
          counted(padded.decimalInteger, padded.z);
        if (this.bounds.length && e.method === 'quote') {
          const text = this.ctx.String.sort();
          return { sort: 'string', z: this.ctx.Function.declare('#quotedText', text, text).call(args[0]!.z) as Seq };
        }
        const define = (fact: Bool) => {
          if (this.quantifierDepth)
            throw new Unsupported(loc, `String method ${e.method} is unsupported in a quantifier or an array callback`);
          lemma(fact);
        };
        if (this.quantifierDepth && (e.method === 'encodeURIComponent' || e.method === 'decodeURIComponent')) {
          this.approximate();
          return { sort: 'string', z: componentTerm(this.ctx, args[0]!.z as Seq, e.method) };
        }
        // The part of a split or the code unit is undefined in these cases. The frontend obliges it to be there where
        // that matters.
        const missing: Bool[] = [];
        const result = stringOperation(
          this.ctx,
          e.method,
          args,
          (message, violation) => {
            if (['split', 'at', 'codePointAt'].includes(e.method)) missing.push(violation);
            else if (this.floatUnits.has(e))
              this.queries.push({ loc, kind: 'code-unit', message, formula: path.and(violation) });
            else this.queries.push({ loc, message, formula: path.and(violation) });
          },
          this.quantifierDepth && e.method === 'trim' ? lemma : define,
          lemma,
          e.regex,
        );
        if (this.quantifierDepth && e.method === 'trim') {
          // The trim function remains unconstrained under a binder except on the empty input.
          const input = args[0]!.z as Seq;
          return { sort: 'string', z: this.ctx.If(input.length().eq(0), input, result.z as Seq) };
        }
        if (e.method === 'charCodeAt' && !this.quantifierDepth) {
          const [text, index] = args.map(({ z }) => z) as [Seq, Arith];
          this.units.push({ code: result.z as Arith, text, index });
        }
        if (e.method === 'split' && !e.regex)
          this.numberParts(args as [StringTerm, StringTerm, Whole], result.z as Seq, missing);
        // Only the first matches are counted, so a counterexample with more of them can be impossible.
        if (e.regex && e.method === 'split().length') this.approximate();
        // The same holds for the index of a match that is only known to be there.
        if (e.method === 'search' && !exactMatch(e.regex!)) this.approximate();
        // The same holds for a replacement whose text is unknown.
        if ((e.method === 'replace' || e.method === 'replaceAll') && !exactReplacement(e.method, args, e.regex)) {
          this.approximate();
          if (result.sort === 'string') this.approximateReplacements.add(result.z);
        }
        if ((e.method === 'replaceBy' || e.method === 'match') && e.regex && !exactMatch(e.regex)) this.approximate();
        if (missing.length)
          return {
            sort: 'nullable',
            type: nullable(result.sort as Sort, { null: false, undefined: true }) as Nullable,
            null: this.ctx.Bool.val(false),
            undefined: this.ctx.Or(...missing),
            value: result,
          };
        const changesCase = e.method === 'toLowerCase' || e.method === 'toUpperCase';
        if (changesCase && constantText(result.z as Seq) === undefined) {
          // Convert the entire literal so contextual mappings and expansions are preserved.
          for (const value of this.caseLiterals) {
            const known = (args[0]!.z as Seq).eq(stringLiteral(this.ctx, value));
            const mapped = e.method === 'toLowerCase' ? value.toLowerCase() : value.toUpperCase();
            lemma(known.implies((result.z as Seq).eq(stringLiteral(this.ctx, mapped))));
          }
          this.cased.set(result.z.id(), {
            source: args[0]!.z as Seq,
            to: e.method === 'toLowerCase' ? 'Lower' : 'Upper',
          });
          // The model leaves out the Unicode tables, so a counterexample can be impossible.
          this.approximate();
        }
        if (e.method === 'radixText') {
          const [x, radix, upper] = args as Whole[];
          const base = Number(this.ctx.isIntVal(radix!.z) && radix!.z.value());
          const text = result.z as Seq;
          // Only the form of the text of a large bigint is known.
          if (operands[0]!.sort === 'bigint') this.approximate();
          this.radixTexts.set(text.id(), { text, x: x!.z, safe: safe(x!.z), radix: base, upper: !!upper });
        }
        // The same holds for the tables of a normal form and of a language.
        if (e.method === 'normalize' || e.method.includes('ocale')) this.approximate();
        // Only a part of the text with a filler that is not constant is known.
        if (e.method.startsWith('pad') && args[2] && constantText(args[2].z as Seq) === undefined) this.approximate();
        if (result.sort === 'boolean' && e.args.length === 2)
          this.testCased(
            args[0]!.z as Seq,
            result.z,
            e.args[1]!,
            e.method === 'startsWith' ? '^' : '',
            e.method === 'endsWith' ? '$' : '',
          );
        if (e.method === 'length') this.readsLength = true;
        // A position in a string is a safe integer only if its length is one.
        if (result.sort === 'number' && !/CodeAt|codePointAt|localeCompare/.test(e.method) && !this.limited) {
          const string = args[0] as StringTerm;
          this.reach('string', lengthBound(string), path, loc, this.short(string.z));
        }
        if (e.method === 'length' && this.limited) {
          const z = args[0]!.z as Seq;
          const from = this.cased.get(z.id());
          // No code unit becomes more than three.
          if (from && (this.inClause || this.imagined)) lemma(z.length().le(from.source.length().mul(3)));
          // Nothing is read on the path of a clause that is only assumed.
          if (!this.quantifierDepth && !this.ctx.isFalse(path))
            for (const assume of [...this.limits(z, path), ...replacedLengths(z)]) this.queries.push({ assume });
        }
        const [only] = args;
        if (e.method === 'String') {
          const text = result.z as Seq;
          // A bigint can have any number of digits, and so its text is not short, also where a number has the same term.
          const digits = only!.sort === 'number' && this.longest.get(text.id())?.most !== Infinity;
          this.longest.set(text.id(), { z: text, most: digits ? maxDigits : Infinity });
          if (digits) lemma(path.implies(text.length().le(maxDigits)));
          if (digits) this.digits.printed = true;
          if (digits && this.digits.allowed) counted(only!.z as Arith, text);
        }
        if (['encodeURIComponent', 'decodeURIComponent', 'quote', 'replaceCapture'].includes(e.method))
          this.approximate();
        const grows = /^(?:replace|pad|repeat|quote|encodeURIComponent)/.test(e.method);
        return result.sort === 'string' && grows ? this.concat(result.z, path) : result;
      }
      case 'sequence': {
        const args = e.args.map((x) => evaluate(x).z);
        const apply = this.ctx.Function.declare(
          '#' + e.op,
          ...args.map((arg) => arg.sort),
          // oxlint-disable-next-line unicorn/no-array-sort
          this.ctx.Int.sort(),
        );
        return { sort: 'bigint', z: apply.call(...args) as Arith };
      }
      case 'apply': {
        const args = e.args.map((x): Term | UnknownTerm => {
          const value = this.anyExpr(x, env, path);
          if (value.sort === 'nullable') throw new Unsupported(x.loc, 'Expected a value, not null or undefined');
          // RegExp and Error properties depend only on object identity. Callback arguments retain all primitive views.
          if (value.sort !== 'unknown' || !/^#(?:RegExp|Error)\./.test(e.name)) return value;
          return { sort: 'bigint', z: value.identity ?? this.ctx.Int.const('#identity' + this.nextSymbol()) };
        });
        // Each optional field has two stable functions of the same receiver. Evaluate the receiver only once.
        if (e.name.startsWith('.') && isNullable(e.sort)) {
          const missing = this.apply({ ...e, name: '.?' + e.name, sort: 'boolean' }, args);
          return {
            sort: 'nullable',
            type: e.sort,
            null: this.ctx.Bool.val(false),
            undefined: (missing as Term).z as Bool,
            value: this.apply({ ...e, sort: sortParts(e.sort).base! }, args) as Term,
          };
        }
        const given = this.passed(e);
        if (given && !('name' in given)) return this.computed(given, args, path, e.loc);
        const call = given ? { ...e, name: given.name } : e;
        // Missing and false are distinct results. Both components use the same
        // function identity, argument encoding and evaluation of the arguments.
        if (call.sort === 'boolean|undefined') {
          const predicate = { ...call, sort: 'boolean' } as const;
          return {
            sort: 'nullable',
            type: call.sort,
            null: this.ctx.Bool.val(false),
            undefined: (this.apply(predicate, args, 'missing ') as Term).z as Bool,
            value: this.apply(predicate, args) as Term,
          };
        }
        return this.apply(call, args);
      }
      case 'record': {
        const term: GenericTerm = {
          sort: 'generic',
          type: e.sort,
          z: this.ctx.Int.const('#record' + this.nextSymbol()),
        };
        const fields = e.values.map((x) => evaluate(x));
        // The values are those of the fields of one object, so some value has them, whatever the path is.
        this.queries.push({ assume: this.recordFacts(e, term, fields, env, path) });
        return term;
      }
      case 'external': {
        const result = this.external(e, env, path);
        if (!result) throw new Unsupported(loc, 'Expected a non-void external method');
        return result;
      }
      case 'read': {
        this.guard(e, env, path);
        const length = env.get(e.name + '.' + (e.spec.lengthField ?? 'length'));
        const offset = evaluate(e.offset);
        const endian = e.littleEndian && predicate(evaluate(e.littleEndian), e.littleEndian.loc);
        if (length?.sort !== 'number' || offset.sort !== 'number')
          throw new Unsupported(loc, 'Expected numeric offset and length');
        this.queries.push({
          loc,
          message: 'Read out of bounds: ' + e.method,
          formula: path.and(offset.z.lt(0).or(offset.z.add(e.spec.width).gt(length.z))),
        });
        if (e.method === 'indexed read') {
          return { sort: 'number', z: this.cell(e.name, offset.z, e.spec.min, e.spec.max) };
        }
        if (e.spec.encoding) {
          return { sort: 'number', z: decode(this.ctx, e.spec, offset.z, endian, (i) => this.cell(e.name, i, 0, 255)) };
        }
        const result = this.ctx.Int.const('read' + this.nextSymbol());
        this.queries.push({
          source: { kind: 'read', name: e.name + '.' + e.method },
          assume: path.implies(result.ge(e.spec.min).and(result.le(e.spec.max))),
        });
        return { sort: 'number', z: result };
      }
      case 'increase': {
        const input = evaluate(e.operand);
        if (input.sort !== 'bigint') throw new Unsupported(loc, 'Expected bigint callback input');
        // Each invocation can make a different jump. Even inlining the helper
        // must not specialize it to the concrete function supplied by a caller.
        const z = this.ctx.Int.const('increase' + this.nextSymbol());
        if (e.contract) {
          const { name, input: formal, ensures } = e.contract;
          const scope: Env = new Map([[formal, input]]);
          const domain = this.preconditions(e.contract, scope, path, loc);
          const result = { sort: 'bigint' as const, z };
          scope.set('result', result);
          const facts = ensures.map((condition) => predicate(this.clause(condition, scope, domain), loc));
          this.satisfiable(e.contract, facts, domain, loc);
          for (const holds of facts)
            this.queries.push({ source: { kind: 'callback', name }, assume: domain.implies(holds) });
          return result;
        }
        this.queries.push({
          source: { kind: 'callback', name: 'IncreasingBigInt' },
          assume: path.implies(z.gt(input.z)),
        });
        return { sort: 'bigint', z };
      }
      case 'call': {
        const { result, array } = this.call(e, env, path);
        if (array) throw new Unsupported(loc, 'Bind an array result directly to a const or return it');
        return result;
      }
      case 'iterate': {
        if (e.method === 'map' || e.method === 'flatMap' || e.method === 'filter')
          throw new Unsupported(loc, 'Bind an array result directly to a const or return it');
        const at = e.key && this.keyPosition(e, e.key, env, path);
        if (at) return e.method === 'some' ? bool(at.ge(0)) : { sort: 'number', z: at };
        const { array, index, range, body } = this.callback(e, env, path);
        const test = predicate(body, e.body.loc);
        if (e.method === 'every') return bool(this.forAll(index, range, array.length.le(0), test));
        if (e.method === 'some') return bool(this.ctx.Exists([index], range.and(test)));
        const found = this.ctx.Int.const('found' + this.nextSymbol());
        const last = e.method.startsWith('findLast');
        this.queries.push({ assume: firstMatch(this.ctx, { array, index, range }, test, found, last) });
        if (e.method.endsWith('Index')) return { sort: 'number', z: found };
        // Without a match, the element at -1 has no meaning, and the flag says so.
        return this.stored(unlessMissing(this.ctx, found.eq(-1), array.read(found), array.sort), path);
      }
      case 'reduce':
        return e.upper ? this.prefix(e, e.upper, env, path) : this.reduce(e, env, path);
      case 'count':
        return { sort: 'number', z: this.arrayValue(e.array, env, path).length };
      case 'joined': {
        const array = this.arrayValue(e.array, env, path);
        const { z: separator } = evaluate(e.separator) as StringTerm;
        if (array.sort !== 'string') {
          if (this.quantifierDepth)
            throw new Unsupported(loc, 'The text of an array is unsupported in a quantifier or an array callback');
          // Only the text of no elements is known.
          this.approximate();
          const some = this.unknownJoin(array, separator).all;
          return this.concat(this.ctx.If(array.length.gt(0), some, this.ctx.String.val('')) as Seq, path);
        }
        const lemma = (assume: Bool) => {
          if (!this.quantifierDepth) this.queries.push({ assume });
        };
        const define = (assume: Bool) => {
          if (this.quantifierDepth)
            throw new Unsupported(
              loc,
              'join of an array of unknown length is unsupported in a quantifier or an array callback',
            );
          this.queries.push({ assume });
        };
        const { z, exact } = joinedText(
          this.ctx,
          array,
          separator,
          () => this.unknownJoin(array, separator),
          define,
          lemma,
        );
        // Little is known about more elements, so a counterexample can be impossible.
        if (!exact) this.approximate();
        return this.concat(z, path);
      }
      case 'array':
      case 'filled':
      case 'heapArray':
      case 'rowCopy':
      case 'elements':
      case 'join':
      case 'slice':
      case 'chunks':
      case 'pick':
      case 'sorted':
      case 'matchLengths':
      case 'matches':
      case 'parts':
      case 'segments':
      case 'keys':
        throw new Unsupported(loc, 'Arrays support only .length and indexed reads');
      case 'size':
        return { sort: 'number', z: (env.get(e.name) as Coll).z };
      case 'has': {
        const coll = env.get(e.name) as Coll;
        return bool(has(coll, keyOf(this.ctx, this.anyExpr(e.key, env, path))));
      }
      case 'get': {
        const coll = env.get(e.name) as Coll;
        const key = keyOf(this.ctx, this.anyExpr(e.key, env, path));
        return this.stored(valueAt(this.ctx, coll, key), path);
      }
      // Local array and collection updates are statements, handled by `block`.
      default:
        throw new Unsupported(loc, 'Expected a local array statement');
    }
  }

  /**
   * A successful probe starting at the base name and counter 1 has found
   * `count` distinct strings in the same array. Each later probe appends a
   * fixed prefix, the decimal counter and a fixed suffix to that base. A
   * positive safe integer has a nonempty, injective decimal spelling, so no
   * probe repeats the base or an earlier probe. The array length bounds the
   * number of successes even if the array has duplicate entries.
   */
  private nameSearch({ test, body }: Loop, env: Env) {
    if (
      test.kind !== 'iterate' ||
      test.method !== 'some' ||
      test.position ||
      test.key ||
      test.waits ||
      test.body.kind !== 'binary' ||
      test.body.op !== '===' ||
      test.body.left.kind !== 'var' ||
      test.body.left.name !== test.element ||
      test.body.right.kind !== 'var' ||
      test.body.right.name === test.element
    )
      return;
    const [probe, step] = body;
    if (
      body.length !== 2 ||
      probe?.kind !== 'assign' ||
      probe.name !== test.body.right.name ||
      step?.kind !== 'assign' ||
      step.expr.kind !== 'binary' ||
      step.expr.op !== '+' ||
      step.expr.left.kind !== 'var' ||
      step.expr.left.name !== step.name ||
      step.expr.right.kind !== 'literal' ||
      step.expr.right.value !== 1
    )
      return;
    // Template lowering emits an empty head, a base, a separator, a count and a tail.
    const pieces: Expr[] = [];
    let left = probe.expr;
    while (left.kind === 'binary' && left.op === '+' && pieces.length < 4) {
      pieces.unshift(left.right);
      left = left.left;
    }
    if (left.kind !== 'literal' || left.value !== '') return;
    const base = pieces.shift();
    if (base?.kind !== 'var' || base.name === probe.name) return;
    const literal = (part: Expr | undefined) => part?.kind === 'literal' && typeof part.value === 'string';
    if (literal(pieces[0])) pieces.shift();
    const digits = pieces.shift();
    if (
      digits?.kind !== 'string' ||
      digits.method !== 'String' ||
      digits.args.length !== 1 ||
      digits.args[0]?.kind !== 'var' ||
      digits.args[0].name !== step.name ||
      !pieces.every(literal)
    )
      return;
    const original = env.get(base.name);
    const first = env.get(probe.name);
    const start = env.get(step.name);
    const array = this.array(test.name, env);
    if (original?.sort !== 'string' || first?.sort !== 'string' || start?.sort !== 'number' || array?.sort !== 'string')
      return;
    return { counter: step.name, length: array.length, initial: start.z.eq(1).and(first.z.eq(original.z)) };
  }

  private loop(stmt: Loop, env: Env, path: Bool, exits: Exit[]): Bool {
    const { test, body, decreases, invariants, inferred } = stmt;
    let candidates = (stmt.candidates ?? []).filter((c) => !this.dropped.has(c));
    // Tag every obligation a candidate raises. In a Houdini round an
    // unsupported candidate is refuted, which forces another round. Candidates
    // spend their own quantifier and inlining budget, never the user's.
    const guessing = (inv: Expr, run: () => void) => {
      const start = this.queries.length;
      const { quantifiers, quantifierDepth, remaining, bounds } = this;
      this.bounds = [...bounds];
      try {
        run();
        this.guessed.quantifiers += this.quantifiers - quantifiers;
        this.guessed.nodes += remaining - this.remaining;
        if (this.houdini && (this.guessed.quantifiers > 64 || this.guessed.nodes > 10_000))
          throw new Unsupported(inv.loc, 'Candidate budget exceeded');
        for (let k = start; k < this.queries.length; k++) {
          const q = this.queries[k]!;
          if (!('assume' in q)) q.candidate = [inv, stmt];
        }
      } catch (error) {
        if (!(this.houdini && error instanceof Unsupported)) throw error;
        this.queries.length = start;
        this.quantifierDepth = quantifierDepth;
        this.refuted.set(inv, stmt);
        candidates = candidates.filter((c) => c !== inv);
      } finally {
        this.bounds = bounds;
        this.quantifiers = quantifiers;
        this.remaining = remaining;
      }
    };
    // Only publish inferred expressions in evidence for a completely verified function.
    // Failure, unknown and certificate paths all use the annotation request.
    const clause = (key: keyof typeof inferred, message: string) =>
      inferred[key]
        ? {
            message:
              'Supply an explicit loop ' +
              (key === 'invariant' ? 'invariant' : 'decreases clause') +
              ' (' +
              message +
              ')',
            suggestion: message + ' (inferred ' + inferred[key] + ')',
          }
        : { message };
    const establish = (scope: Env, guard: Bool, message: string, loc?: Location) => {
      for (const inv of invariants) {
        const check = predicate(this.clause(inv, scope, guard), inv.loc);
        this.queries.push({
          loc: loc ?? inv.loc,
          coverage: this.coverage('invariant', inv.loc, guard),
          ...clause('invariant', message),
          formula: guard.and(check.not()),
        });
        guard = guard.and(check);
      }
      for (const inv of candidates)
        guessing(inv, () => {
          const check = predicate(this.clause(inv, scope, guard), inv.loc);
          this.queries.push({
            loc: loc ?? inv.loc,
            message,
            suggestion: message + ' (inferred candidate)',
            formula: guard.and(check.not()),
          });
          guard = guard.and(check);
        });
    };
    establish(env, path, 'Loop invariant failed on entry');
    const search = this.nameSearch(stmt, env);

    // Forget exactly the outer locals that could change during any iteration.
    // Preserve the entry path, which constrains inputs and unchanged locals.
    const modified = new Set<string>();
    for (const item of statements(body)) {
      if (item.kind === 'assign') modified.add(item.name);
      if (item.kind === 'wait') for (const name of item.names) modified.add(name);
    }
    // What an iteration starts with, for counterexamples.
    const start: [string, AnyTerm][] = [];
    // A call can bind an object parameter of the same name to another object. At
    // a wait even a field with no write can change. Forget the whole field in
    // both cases, or when a write can target a different object each iteration.
    const runningLoop = [...this.running([stmt])];
    const writes = runningLoop.filter((s) => s.kind === 'write');
    const waits = runningLoop.some((s) => s.kind === 'wait' && s.heap);
    const direct =
      !waits &&
      writes.some((s) => s.objectParameter) &&
      !dependencies({ requires: [], ensures: [], body: [stmt] }).size;
    for (const field of this.heap?.fields ?? []) {
      const stores = writes.filter((s) => s.field === field.name || (isViewCells(s.field) && isViewCells(field.name)));
      if (!waits && !stores.length) continue;
      // Its values are not inputs, so a model can be unreachable.
      this.approximate();
      const key = '.' + field.name;
      const previous = env.get(key) as FieldMap;
      const arbitrary = this.heap!.arbitrary(field, start, previous);
      if (direct && field.sort !== 'object' && !field.keys) {
        const owners = [...new Set(stores.map((s) => s.objectParameter))].map((name) =>
          name && !modified.has(name) ? env.get(name) : undefined,
        );
        if (owners.every((owner): owner is ObjectTerm => owner?.sort === 'object')) {
          // Use ordinary heap stores, so even an alias which is not written
          // through directly gets the same unknown value as its owner.
          let changed = previous;
          for (const owner of owners) changed = this.heap!.write(changed, owner, arbitrary.read(owner));
          env.set(key, changed);
          continue;
        }
      }
      if (!waits && !isHidden(field.name)) this.loopFields.add(field.name);
      env.set(key, arbitrary);
    }
    path = this.forget(modified, env, path, body, invariants);
    for (const name of modified) {
      const value = env.get(name);
      // ponytail: mutable local arrays are not printed. The identity of an object has no text.
      if (value && value.sort !== 'cells' && value.sort !== 'shared' && value.sort !== 'object')
        start.push([name + ' (iteration start)', value as AnyTerm]);
    }
    const first = this.queries.length;
    for (const inv of invariants) {
      // Definedness of the invariant is proved on entry and after the body.
      // Avoid requiring it to be defined on arbitrary non-invariant states.
      const from = this.queries.length;
      path = path.and(predicate(this.clause(inv, env, this.ctx.Bool.val(false)), inv.loc));
      if (!this.queries.slice(from).some((q) => 'missing' in q)) continue;
      // The proof covers that no value is missing where the invariant reads it. A state that satisfies the invariant
      // has these values too, as `undefined >= 1` is false.
      const reads = this.queries.length;
      this.clause(inv, env, path);
      for (const q of this.queries.splice(reads)) if ('missing' in q) path = path.and(q.formula.not());
    }
    for (const inv of candidates)
      guessing(inv, () => (path = path.and(predicate(this.clause(inv, env, this.ctx.Bool.val(false)), inv.loc))));
    path = this.begin(stmt, env, path);
    this.testing = true;
    const condition = predicate(this.expr(test, env, path), test.loc);
    this.testing = false;
    this.eager ||= !!inferred.counter;
    let running = path.and(condition);
    if (search) {
      const counter = env.get(search.counter);
      if (counter?.sort === 'number') running = running.and(search.initial.implies(counter.z.le(search.length)));
    }
    const before = this.clause(decreases, env, running);
    if (before.sort !== 'number' && before.sort !== 'bigint')
      throw new Unsupported(decreases.loc, 'Expected integer loop measure');
    const bounded = (z: Arith, guard: Bool, loc = decreases.loc) =>
      this.queries.push({
        loc,
        coverage: this.coverage('decreases', decreases.loc, guard),
        ...clause('decreases', 'Loop measure may be negative'),
        formula: guard.and(z.lt(0)),
      });
    // Without a test at the start, each back edge begins another pass. The bound is owed there, and not before the
    // first pass, which may be the only one.
    const endless = test.kind === 'literal' && test.value === true;
    if (!endless) bounded(before.z, running);
    const next = new Map(env);
    // Only back edges (fallthrough and continue) owe preservation and progress.
    // Returns carry their own guard to the function postconditions, even in nested loops.
    const jumps: Jumps = { break: [], continue: [] };
    this.jumps.push(jumps);
    let end: Bool;
    try {
      end = this.block(body, next, running, exits);
    } finally {
      this.jumps.pop();
    }
    const back = (state: Env, guard: Bool, at?: Location) => {
      const suffix = at ? ' at continue' : '';
      const from = this.queries.length;
      establish(state, guard, 'Loop invariant not preserved' + suffix, at);
      const after = this.clause(decreases, state, guard);
      if (after.sort !== before.sort) throw new Unsupported(decreases.loc, 'Inconsistent loop measure');
      if (endless) bounded(after.z, guard, at);
      this.queries.push({
        loc: at ?? decreases.loc,
        coverage: this.coverage('decreases', decreases.loc, guard),
        ...clause('decreases', 'Loop measure did not strictly decrease' + suffix),
        formula: guard.and(after.z.ge(before.z)),
      });
      const finish = start.flatMap(([key]): [string, AnyTerm][] => {
        const name = key.slice(0, key.indexOf(' ('));
        const value = state.get(name);
        // ponytail: only the start value of a field is printed. Its end value needs the object here.
        return value ? [[name + ' (iteration end)', value as AnyTerm]] : [];
      });
      for (const q of this.queries.slice(from)) if (!('assume' in q)) q.state = [...start, ...finish];
    };
    back(next, end);
    // The update runs outside each `try` that the `continue` leaves, and after its `finally`. In a `do` loop it can break.
    for (const { env: state, path: from, loc } of jumps.continue) {
      this.jumps.push(jumps);
      const again = this.block(stmt.update, state, from, exits);
      this.jumps.pop();
      back(state, again, loc);
    }
    const step = body.find((s) => s.kind === 'assign' && s.name === inferred.counter);
    for (const q of this.queries.slice(first))
      if (
        inferred.hint &&
        !('assume' in q) &&
        q.kind === 'overflow' &&
        step?.kind === 'assign' &&
        q.loc === step.expr.loc
      )
        q.hint = inferred.hint;
    // Inner loops label their own queries first.
    for (const q of this.queries.slice(first)) if (!('assume' in q)) q.state ??= start;
    // A break leaves with its own state. It assumes neither the invariant nor the negated test.
    return this.meet(env, [{ path: path.and(condition.not()), env, loc: stmt.loc }, ...jumps.break]);
  }

  /**
   * Give each of these names any value of its type, for what the statements of `body` can do to them. Returns the path
   * with what is known about the values.
   */
  private forget(names: Iterable<string>, env: Env, path: Bool, body: Stmt[], invariants: Expr[] = []): Bool {
    const changed = new Set(names);
    // The facts about what an object has go by its identity. Only a value that is an object has one.
    for (const name of [...statements(body)].flatMap((s) => (s.kind === 'wait' ? s.kept : []))) {
      const old = env.get(name);
      if (changed.has(name) || old?.sort !== 'unknown' || !old.identity) continue;
      env.set(name, { ...old, identity: this.ctx.Int.const('object' + this.nextSymbol() + 'identity') });
    }
    // The arrays of an array of records have one length.
    const lengths = new Map<string, Arith>();
    /** The value of a local that the loop does not change, where the path gives one. */
    const bounds = (name: string) => {
      const term = changed.has(name) ? undefined : env.get(name);
      return (
        term?.sort === 'float64' &&
        (!!term.integer || Math.abs(fp.constant(term.z) ?? Infinity) <= Number.MAX_SAFE_INTEGER)
      );
    };
    for (const name of changed) {
      const old = env.get(name);
      if (!old || old.sort === 'field') continue;
      if (old.sort === 'shared') {
        const all = arrayName(name);
        const length = lengths.get(all) ?? this.ctx.Int.const('length' + this.nextSymbol());
        lengths.set(all, length);
        path = path.and(length.ge(0)).and(length.le(maxLength));
        const { sort } = old.array;
        const array = freshArray(this.ctx, arrayOf(sort as Scalar), 'other' + this.nextSymbol(), length);
        env.set(name, { sort: 'shared', array });
        continue;
      }
      const symbol = 'loop' + this.nextSymbol();
      if (old.sort === 'nullable' || old.sort === 'generic' || old.sort === 'unknown') {
        const { term, domain } = this.arbitrary(old.sort === 'unknown' ? old.sort : (old.type as Mixed), symbol);
        path = path.and(domain);
        env.set(name, term);
        continue;
      }
      if (old.sort === 'collection') {
        const { coll, facts } = freshCollection(this.ctx, old.type, symbol, 'key' + this.nextSymbol());
        path = path.and(facts);
        env.set(name, coll);
        continue;
      }
      if (old.sort === 'cells') {
        const length = lengths.get(arrayName(name)) ?? this.ctx.Int.const(symbol);
        if (name.includes('[]')) lengths.set(arrayName(name), length);
        const cells = freshCells(this.ctx, old.elem, symbol, length);
        path = path.and(cells.z.ge(0)).and(cells.z.le(maxLength));
        env.set(name, cells);
        continue;
      }
      // The time value of a Date that the function makes is one after each iteration too.
      const isTime = (s: Stmt) =>
        s.kind === 'wait'
          ? !s.names.includes(name)
          : s.kind !== 'assign' || s.name !== name || (s.expr.kind === 'date' && s.expr.of !== 'get');
      const time =
        old.sort === 'float64' &&
        old.whole &&
        !old.whole.minusZero &&
        old.whole.limit <= maxTime &&
        [...statements(body)].every(isTime);
      // Every state that the loop reaches satisfies its invariants.
      if (
        old.sort === 'float64' &&
        this.wholeMeasure &&
        this.integers.allowed &&
        isWhole(invariants, name, true, this.heap?.fields, bounds)
      ) {
        this.integers.used = true;
        const integer = this.symbol('number', symbol) as IntegerTerm;
        path = path.and(safe(integer.z));
        env.set(name, { ...fp.floating(fp.promote(integer.z, integer.negativeZero)), integer });
        continue;
      }
      const { term: fresh, domain } = time
        ? { term: this.someTime(), domain: undefined }
        : this.arbitrary(old.sort, symbol);
      if (domain) path = path.and(domain);
      // A step such as `i + 1` never gives -0, so only the value before the loop can be one.
      if (fresh.sort === 'number' && old.sort === 'number' && [...statements(body)].every((s) => steps(s, name)))
        fresh.negativeZero = old.negativeZero && fresh.negativeZero?.and(old.negativeZero);
      env.set(name, fresh);
    }
    for (const s of statements(body))
      for (const fact of s.kind === 'wait' ? s.facts : [])
        path = path.and(predicate(this.clause(fact, env, this.ctx.Bool.val(false)), fact.loc));
    return path;
  }

  /** Merge what the two arms of a branch or of an expression left. An operand can call a method that writes fields. */
  private join(env: Env, test: Bool, left: Env, right: Env, sides: Apart, loc: Location) {
    for (const name of env.keys()) {
      const a = left.get(name)!,
        b = right.get(name)!;
      // Both arms can assign the same value, which is not the one from before the branch.
      if (a === b) env.set(name, a);
      else if (a.sort === 'field' && b.sort === 'field') {
        env.set(name, this.heap!.merge(test, a, b, sides));
      } else env.set(name, select(this.ctx, test, a as AnyTerm, b as AnyTerm, loc));
    }
  }

  // Only assignments to outer bindings escape a block. Merge them on
  // fallthrough and keep early returns as separate guarded outcomes.
  private block(body: Stmt[], parent: Env, path: Bool, exits: Exit[]): Bool {
    const env = new Map(parent);
    // The path of the statements around the check of a default, which runs on a path of its own.
    let resume: Bool | undefined;
    for (const stmt of body) {
      if (resume) [path, resume] = [resume, undefined];
      const early = this.early?.get(stmt);
      if (early) [path, resume] = [early, path];
      if (stmt.kind === 'while') {
        this.loops++;
        path = this.loop(stmt, env, path, exits);
        this.loops--;
        continue;
      }
      if (stmt.kind === 'try') {
        path = this.attempt(stmt, env, path, exits);
        continue;
      }
      if (stmt.kind === 'switch') {
        const left: Leave[] = [];
        this.jumps.push({ break: left, continue: this.jumps.at(-1)?.continue ?? [] });
        try {
          path = this.block(stmt.body, env, path, exits);
        } finally {
          this.jumps.pop();
        }
        path = this.meet(env, [{ path, env, loc: stmt.loc }, ...left]);
        continue;
      }
      path = this.begin(stmt, env, path);
      if (stmt.kind === 'if') {
        const { testing } = this;
        this.testing ||= !!stmt.loops;
        const value = this.expr(stmt.test, env, path);
        this.testing = testing;
        path = this.step.returned ?? path;
        const test = predicate(value, stmt.loc);
        const sides = apart(value);
        const left = new Map(env),
          right = new Map(env);
        const yes = this.within(sides.yes, () => this.block(stmt.yes, left, path.and(test), exits));
        const no = this.within(sides.no, () => this.block(stmt.else, right, path.and(test.not()), exits));
        this.join(env, test, left, right, sides, stmt.loc);
        path = yes.or(no);
        continue;
      }
      if (stmt.kind === 'wait') {
        path = this.forget(stmt.names, env, path, [stmt]);
        for (const fact of stmt.after ?? [])
          path = path.and(predicate(this.clause(fact, env, this.ctx.Bool.val(false)), fact.loc));
        if (stmt.heap && this.heap) this.yields(env, path, stmt.loc);
        continue;
      }
      if (stmt.kind === 'start') {
        for (const value of stmt.values) {
          if (value.kind === 'call') {
            this.starting = { facts: [] };
            this.call(value, env, path);
          } else this.anyExpr(value, env, path);
        }
        continue;
      }
      if (stmt.kind === 'write') {
        const field = this.heap!.fields.find(({ name }) => name === stmt.field)!;
        // The entries of a map with another type, which nothing reads.
        if (!field && isHidden(stmt.field)) continue;
        const count = stmt.count && (this.expr(stmt.count, env, path).z as Arith);
        const object = this.place(stmt, env, path, count);
        const key = '.' + stmt.field;
        const from = stmt.from && this.place({ ...stmt.from, field: stmt.field }, env, path, count);
        const unknown = !stmt.value && this.heap!.arbitrary(field, []);
        const value = unknown ? unknown.read(object) : this.anyExpr(stmt.value!, env, path);
        path = this.step.returned ?? path;
        // Evaluating the value can call a method that writes this field.
        const map = env.get(key);
        this.refuse(this.heap!.isGlobal(object, true), 'Cannot mutate a @fixed object', stmt.loc, path);
        // A map holds its keys too. Without a value, nothing is stored.
        for (const held of stmt.value ? [value, object.key] : []) {
          if (held?.sort !== 'object') continue;
          this.refuse(this.heap!.isGlobal(held), 'Cannot store a scratch object in a field', stmt.value!.loc, path);
          const leaks = this.heap!.among(held, this.unfinished);
          if (leaks) this.leaks.push({ path: path.and(leaks), loc: stmt.loc });
        }
        for (const { object: kept, field: name, path: at } of this.preserved)
          if (name === stmt.field)
            this.refuse(this.heap!.among(object, [kept]), 'Cannot prove the preservation of ' + at, stmt.loc, path);
        if (map?.sort !== 'field' || !this.fits(value, field.sort))
          throw new Unsupported(stmt.loc, 'Incorrect write of ' + stmt.field);
        if (stmt.reordered) {
          // NaN can make the comparator inconsistent. Preserve only membership,
          // allowing any permutation without assuming sortedness or stability.
          const length = this.expr(stmt.reordered, env, path).z as Arith;
          const int = this.ctx.Int.sort();
          const order = this.ctx.Array.const('#order' + this.nextSymbol(), int, int);
          const zero = this.ctx.Int.val(0);
          env.set(
            key,
            this.heap!.move(map, object, zero, (index) => {
              const source = order.select(index) as Arith;
              return this.ctx.If(source.ge(0).and(source.lt(length)), source, zero);
            }),
          );
          continue;
        }
        if (stmt.moved) {
          const { from, offset, reversed } = stmt.moved;
          const [first, z] = [from, offset].map((e) => this.expr(e, env, path).z as Arith) as [Arith, Arith];
          env.set(
            key,
            this.heap!.move(map, object, first, (index) => (reversed ? z.sub(index) : z.add(index))),
          );
          continue;
        }
        // Every read relies on the declared type, and the lowering compares only the classes of a write.
        if (value.sort === 'object' && !field.nullable)
          this.notNull(value, 'The value can be null', stmt.value?.loc ?? stmt.loc, path);
        const values = (offset: Arith) =>
          from
            ? map.read(this.heap!.element(from, from.index!.add(offset)))
            : unknown
              ? unknown.read(this.heap!.element(object, object.index!.add(offset)))
              : (value as FieldValue);
        env.set(key, count ? this.heap!.fill(map, object, count, values) : this.heap!.write(map, object, value));
        // A typed array of another kind can share the buffer, except with a new one.
        for (const other of object.index && isViewCells(stmt.field) ? this.heap!.fields : [])
          if (other !== field && isViewCells(other.name)) {
            this.approximate();
            const name = '.' + other.name;
            env.set(name, this.heap!.arbitrary(other, [], env.get(name) as FieldMap));
          }
        continue;
      }
      if (stmt.kind === 'external') {
        this.external(stmt, env, path);
        continue;
      }
      if (stmt.kind === 'break' || stmt.kind === 'continue') {
        this.jumps.at(-1)![stmt.kind].push({ path, env: new Map(env), loc: stmt.loc, apart: this.heap?.known });
        return this.ctx.Bool.val(false);
      }
      if (stmt.kind === 'throw') {
        for (const value of stmt.values) this.anyExpr(value, env, path);
        this.raise(env, path, stmt.loc);
        return this.ctx.Bool.val(false);
      }
      if ((stmt.kind === 'let' || stmt.kind === 'assign') && this.isArrayExpr(stmt.expr)) {
        // A rebindable reference to a readonly array follows control flow
        // in the environment, independently of its presence flag.
        const array = this.arrayValue(stmt.expr, env, path);
        path = this.step.returned ?? path;
        const old = stmt.kind === 'assign' && env.get(stmt.name);
        env.set(stmt.name, old && old.sort === 'cells' ? this.reordered(old, array) : { sort: 'shared', array });
        continue;
      }
      if ((stmt.kind === 'const' || stmt.kind === 'return') && this.isArrayExpr(stmt.expr)) {
        const array = this.named(stmt.expr, this.arrayValue(stmt.expr, env, path));
        path = this.step.returned ?? path;
        if (stmt.kind === 'const') {
          this.arrays.set(stmt.name, array);
          continue;
        }
        exits.push({
          path,
          result: { sort: 'number', z: array.length },
          arrays: this.returned([array], path, stmt.loc),
          fields: 'fields' in stmt ? stmt.fields?.map((x) => this.anyExpr(x, env, path)) : undefined,
          env,
          loc: stmt.loc,
          apart: this.heap?.known,
        });
        return this.ctx.Bool.val(false);
      }
      if ('name' in stmt && ['fresh', 'push', 'store', 'truncate'].includes(stmt.expr.kind)) {
        env.set(stmt.name, this.mutate(stmt.expr, env, path));
        continue;
      }
      if ('name' in stmt && (stmt.expr.kind === 'collection' || stmt.expr.kind === 'update')) {
        env.set(stmt.name, this.update(stmt.expr, env, path));
        continue;
      }
      const known = this.equalities.length;
      // A build erases these.
      const erased = stmt.kind === 'lemma' || stmt.kind === 'assert' || ('ghost' in stmt && stmt.ghost);
      const evaluate = () => this.anyExpr(stmt.expr, env, path);
      const value = erased ? this.unexecuted(evaluate) : evaluate();
      path = this.step.returned ?? path;
      if (stmt.kind === 'lemma') continue;
      if (stmt.kind === 'yield') {
        // The function gives a value on a path of its own, here or later. So one path has one value, as for a return.
        const given = this.ctx.Bool.const('yield' + this.nextSymbol());
        const fields = stmt.fields && this.inOrder(stmt.fields, (x) => this.anyExpr(x, env, path));
        path = this.step.returned ?? path;
        this.yielded.push({ path: path.and(given), result: value, fields, env: new Map(env), loc: stmt.loc });
        path = path.and(given.not());
        continue;
      }
      if (stmt.kind === 'return') {
        const [arrays, fields] = [true, false].map((array) =>
          stmt.fields?.filter((x) => this.isArrayExpr(x) === array),
        );
        exits.push({
          path,
          result: value,
          arrays: this.returned(
            arrays?.map((x) => this.arrayValue(x, env, path)),
            path,
            stmt.loc,
          ),
          fields: fields && this.inOrder(fields, (x) => this.anyExpr(x, env, path)),
          env,
          loc: stmt.loc,
          apart: this.heap?.known,
        });
        return this.ctx.Bool.val(false);
      }
      if ('name' in stmt) {
        env.set(stmt.name, value);
      } else {
        if (value.sort === 'nullable' || value.sort === 'unknown')
          throw new Unsupported(stmt.loc, 'Expected a boolean');
        const test = predicate(value, stmt.loc);
        this.queries.push({
          loc: stmt.loc,
          coverage: stmt.refinement ? undefined : this.coverage('assert', stmt.loc, path),
          kind: stmt.refinement ? undefined : 'assertion',
          message: stmt.refinement ? 'Type invariant failed: ' + stmt.refinement : failed.assertion,
          formula: path.and(test.not()),
          clause: { test, equalities: this.equalities.slice(known) },
        });
        path = path.and(test);
      }
    }
    if (resume) path = resume;
    for (const name of parent.keys()) parent.set(name, env.get(name)!);
    return path;
  }

  /** Remember each integer that a precondition compares with a literal. */
  private stated(fact: Bool) {
    if (!this.heap || !this.ctx.isApp(fact)) return;
    const kind = fact.decl().kind();
    const [term, value] = fact.children() as Arith[];
    if (kind === Op.Z3_OP_AND) (fact.children() as Bool[]).forEach((child) => this.stated(child));
    if (kind === Op.Z3_OP_EQ && this.ctx.isIntVal(value!)) this.heap.state(term!, value.value());
  }

  private preconditions(
    fn: Pick<Fn, 'name' | 'requires' | 'expanded' | 'asks'>,
    env: Env,
    path: Bool,
    call?: Location,
    reached?: Map<Expr, Bool>,
  ) {
    for (const [i, e] of fn.requires.entries()) {
      const value = this.clause(e, env, path);
      const test = predicate(value, e.loc);
      if (call) {
        const callee = fn.expanded ? declaredName(fn.name) : fn.name;
        this.queries.push({
          loc: call,
          ...(fn.asks?.[i] === undefined && { kind: 'precondition' as const, callee }),
          message: fn.asks?.[i] ?? 'Precondition failed calling ' + callee,
          formula: path.and(test.not()),
        });
      } else {
        this.heap?.separate(apart(value).yes);
        this.stated(test);
      }
      path = path.and(test);
      if (!reached?.has(e)) reached?.set(e, path);
    }
    return path;
  }

  // A read through a null object throws, and a missing value has no meaning in a proof.
  private guard({ guard = [], loc }: { guard?: Guard; loc: Location }, env: Env, path: Bool) {
    for (const name of guard) {
      const [, value, missing] = /^(.*) !== (null|undefined)$/.exec(name) ?? [];
      this.queries.push({
        loc,
        message: value ? `${value} can be ${missing}` : 'Record payload requires a successful result',
        formula: path.and(predicate(env.get(name) as Term, loc).not()),
      });
    }
  }

  private forAll(index: Arith, range: Bool, none: Bool, body: Bool): Bool {
    const whole = this.ctx.ForAll([index], range.implies(body));
    this.universals.push({ whole, index, body, none });
    return whole;
  }

  /** Bounds for `parseInt(text, radix)` while every integer of the given length is safe. */
  private radixDigits(result: fp.FloatTerm, text: Seq, radix = NaN) {
    if (!Number.isInteger(radix) || radix < 2 || radix > 36) return;
    this.digits.used = true;
    if (!this.digits.allowed || this.quantifierDepth) return;
    const { ctx } = this;
    const limits: number[] = [];
    while (radix ** (limits.length + 1) - 1 <= Number.MAX_SAFE_INTEGER) limits.push(radix ** (limits.length + 1) - 1);
    // The prefix read by parseInt has at most one digit per code unit. A sign or 0x
    // consumes space, and without a digit the result is NaN. These radices require
    // exact parsing at every length in limits.
    if (radix === 10 || radix === 16) {
      const bounds = limits.map((limit, k) =>
        text
          .length()
          .gt(k + 1)
          .or(result.z.abs().le(limit)),
      );
      this.queries.push({ assume: result.z.isNaN().or(ctx.And(...bounds)) });
      if (radix === 10) return;
    }
    const pattern = `/^[${digitSet(radix, 0, true)}]{1,${limits.length}}$/`;
    const when = ctx.InRe(text, regexTerm(ctx, parseRegex(pattern)));
    const z = ctx.Int.const('#parsed' + this.nextSymbol());
    const most = limits.map((limit, k) =>
      text
        .length()
        .gt(k + 1)
        .or(z.le(limit).and(result.z.le(limit))),
    );
    const facts = ctx.And(z.ge(0), result.z.ge(0), fp.classify('isInteger', result), ...most);
    this.queries.push({ assume: when.implies(facts) });
    result.digits = { when, z };
    this.hosted.push({
      input: text,
      result: result.z,
      value: (input) => {
        const value = Number.parseInt(String(input), radix);
        return Number.isSafeInteger(value) || Number.isNaN(value) ? value : undefined;
      },
      inverse: (x) => x.toString(radix),
    });
  }

  /** What a getter of a Date gives. Its contract says more. Only the offset can have a fraction. */
  private getter({ spec: { name }, host }: ExternalCall, time: fp.FloatTerm, invalid: Bool): fp.FloatTerm {
    const { ctx } = this;
    // The time zone of the host stays the same, so there a getter is a function of the time. A subclass can have others.
    const some = (sort: AnySort) => {
      if (!host) return ctx.Const('getter' + this.nextSymbol(), sort);
      const { z } = (this.wholeTimes && this.whole(time)) || time;
      return ctx.Function.declare('#' + name, z.sort, sort).call(z);
    };
    if (name.endsWith('getTimezoneOffset')) {
      const sort = ctx.Float.sort64();
      // An invalid time can have the integer of a valid one.
      return fp.floating(ctx.If(invalid, ctx.Float.NaN(sort), some(sort) as FP));
    }
    return this.dateField(name.replace(/^.*get(UTC)?/, ''), { valid: invalid.not(), z: some(ctx.Int.sort()) as Arith });
  }

  private checkFunctionEffect(loc: Location, callback = false) {
    if (!this.executing || !this.converting.get(this.executing.name)?.callback)
      throw new Unsupported(
        loc,
        callback
          ? 'Calling a callback with effects can change state that this proof relies on'
          : 'Converting a function to text can change state that this proof relies on',
      );
  }

  private external(call: ExternalCall, caller: Env, path: Bool): AnyTerm | undefined {
    const { spec, receiver, loc } = call;
    if (functionEffect(call)) this.checkFunctionEffect(loc, spec.name === '#effectCallback');
    this.guard(call, caller, path);
    const env: Env = new Map();
    // Bind actuals once, in caller scope. Receiver fields and backing bytes
    // are stable by the pack contract, even across void commands.
    spec.params.forEach(({ name, sort, optional }, i) => {
      const arg = call.args[i];
      // A clause can read an omitted argument only after it compares it with undefined.
      if (arg && spec.name === 'JSON.stringify' && sort === 'unknown') {
        if (!this.runs(arg))
          throw new Unsupported(
            loc,
            'JSON.stringify of an unknown value can run user code. Pass an unchanged parameter in a function without shared state',
          );
        env.set(name, this.anyExpr(arg, caller, path));
      } else
        env.set(
          name,
          arg ? this.expr(arg, caller, path) : this.symbol(this.termSort(sort), 'omitted' + this.nextSymbol()),
        );
      if (optional) env.set(name + ' !== undefined', { sort: 'boolean', z: this.ctx.Bool.val(!!arg) });
    });
    for (const field of spec.fields) {
      const value = caller.get(receiver + '.' + field);
      if (!value) throw new Unsupported(loc, 'Unknown receiver field ' + field);
      env.set('this.' + field, value);
    }
    path = this.preconditions(spec, env, path, loc);
    if (spec.sort === 'void') return;
    if (
      this.quantifierDepth &&
      spec.name === 'NumberConstructor.parseFloat' &&
      spec.sort === 'float64' &&
      spec.params.length === 1
    ) {
      const text = env.get(spec.params[0]!.name);
      // One arbitrary number for the whole callback would wrongly make every input parse alike.
      if (text?.sort === 'string')
        return this.apply({ kind: 'apply', name: '#parseFloat', sort: 'float64', args: call.args, loc, fresh: true }, [
          text,
        ]);
    }
    if (spec.name === 'Math.sqrt' && spec.sort === 'float64' && spec.params.length === 1) {
      this.hasExpensiveMath = true;
      const value = env.get(spec.params[0].name);
      if (value?.sort === 'float64') return fp.sqrt(value);
    }
    const method = spec.name.slice('Math.'.length);
    const abstractMath =
      spec.name.startsWith('Math.') &&
      spec.sort === 'float64' &&
      spec.params.length > 0 &&
      spec.params.length === fp.abstractMathArity(method) &&
      spec.params.every((p) => p.sort === 'float64');
    if (abstractMath) this.hasExpensiveMath = true;
    const time = call.date && (this.expr(call.date, caller, path) as fp.FloatTerm);
    const invalid = time && fp.classify('isNaN', time);
    const special = invalid
      ? this.getter(call, time, invalid)
      : abstractMath
        ? fp.abstractMath(
            this.ctx,
            method,
            spec.params.map((p) => (env.get(p.name) as fp.FloatTerm).z),
          )
        : spec.name === 'DateConstructor.now' || spec.name === 'DateConstructor.UTC'
          ? this.someTime()
          : undefined;
    const type = spec.sort as Sort;
    const { term: result, domain } = special
      ? { term: special, domain: this.scalarDomain(type, special) }
      : this.arbitrary(type, 'external' + this.nextSymbol(), {
          given: isMixed(type) || !!(spec.declaration && !spec.calculated),
        });
    // An ordinary result or a subclass getter already took the result's symbol number.
    if (special && (!invalid || call.host)) this.approximate();
    if (isMixed(type)) this.parsed.push(result);
    if (domain) this.queries.push({ source: { kind: 'external', name: spec.name }, assume: path.implies(domain) });
    if (
      this.options.smallAngleTrigImplementation &&
      abstractMath &&
      (method === 'sin' || method === 'cos') &&
      result.sort === 'float64'
    ) {
      const x = env.get(spec.params[0].name) as fp.FloatTerm;
      this.queries.push({
        source: { kind: 'external', name: spec.name },
        assume: path.implies(fp.smallAngleBound(method, x.z, result.z)),
      });
    }
    if (
      this.options.inverseTrigImplementation &&
      (spec.name === 'Math.asin' || spec.name === 'Math.acos') &&
      spec.params.length === 1 &&
      result.sort === 'float64'
    ) {
      const x = env.get(spec.params[0].name);
      const bound = x?.sort === 'float64' && fp.inverseTrigBound(spec.name, x.z, result.z);
      if (bound) this.queries.push({ source: { kind: 'external', name: spec.name }, assume: path.implies(bound) });
    }
    if (spec.name === 'Math.log2' && spec.params.length === 1 && result.sort === 'float64') {
      const x = env.get(spec.params[0].name);
      if (x?.sort === 'float64')
        this.queries.push({
          source: { kind: 'external', name: spec.name },
          assume: path.implies(fp.log2Bounds(x.z, result.z)),
        });
    }
    if (spec.name === 'NumberConstructor.parseInt' && result.sort === 'float64' && call.args.length === 2) {
      const text = env.get(spec.params[0]!.name);
      const radix = env.get(spec.params[1]!.name);
      if (text?.sort === 'string' && radix?.sort === 'float64') {
        // A decimal digit after an optional sign makes the decimal prefix nonempty.
        const prefix = this.ctx.InRe(text.z, regexTerm(this.ctx, parseRegex('/^[+-]?[0-9]/')));
        const decimalBase = radix.z.eq(this.ctx.Float.val(10, radix.z.sort));
        this.queries.push({
          source: { kind: 'external', name: spec.name },
          assume: path.and(decimalBase).and(prefix).implies(fp.classify('isNaN', result).not()),
        });
        const decimal = fp.constant(radix.z) === 10;
        if (decimal && this.digits.allowed) {
          result.digits = digitsOf(text.z);
          this.hosted.push({
            input: text.z,
            result: result.z,
            value: (input) => (numberOf(String(input)) === undefined ? undefined : Number.parseInt(String(input), 10)),
            inverse: (x) => (Object.is(x, -0) ? '-0' : String(x)),
          });
        }
        this.radixDigits(result, text.z, fp.constant(radix.z));
        // ECMA-262 ParseInt allows approximation after 20 significant digits. Keep only safe integers in either radix.
        for (const [base, literals] of [
          [10, this.decimalLiterals],
          [16, this.hexLiterals],
        ] as const)
          for (const digits of literals) {
            const when = path
              .and(radix.z.eq(this.ctx.Float.val(base, radix.z.sort)))
              .and(text.z.eq(stringLiteral(this.ctx, digits)));
            const value = this.ctx.Float.val(Number.parseInt(digits, base), result.z.sort);
            this.queries.push({
              source: { kind: 'external', name: spec.name },
              assume: when.implies(result.z.eq(value)),
            });
          }
      }
    }
    if (invalid) {
      const same = fp.classify('isNaN', result as fp.FloatTerm).eq(invalid);
      this.queries.push({ source: { kind: 'external', name: spec.name }, assume: path.implies(same) });
    }
    env.set('result', result);
    for (const post of spec.ensures) {
      const test = predicate(this.clause(post, env, path), post.loc);
      this.queries.push({ source: { kind: 'external', name: spec.name }, assume: path.implies(test) });
    }
    return result;
  }

  /**
   * Change `env` as a call can that uses a trusted method or override contract: the fields that the contract lets them write
   * get an unknown value. Each keeps the invariants of every object, if they hold where it starts.
   */
  private applyMethodEffects(fn: Fn, env: Env, path: Bool, loc: Location) {
    const name = declaredName(fn.name);
    const reason = fn.trusted ? 'which has @trusted' : 'which a subclass overrides';
    // The proof of an override relies on fields that the constructor of the subclass has not set yet.
    if (this.unfinished.length) throw new Unsupported(loc, `A constructor cannot call ${name}, ${reason}`);
    // ponytail: at the start of an iteration nothing would say which invariants an object of an earlier one has.
    if (fn.someObject && this.loops && this.others.size)
      throw new Unsupported(
        loc,
        `A loop cannot call ${name}, which can return a new object, in a method that can break the invariant of an object that it does not know`,
      );
    // The proof of an override takes each object that it gets for one that is not private to the module.
    for (const { name: param, sort } of fn.params)
      if (sort === 'object')
        this.refuse(
          this.heap!.isGlobal(env.get(param) as ObjectTerm),
          `Cannot pass a @scratch or @fixed object to ${name}, ${reason}`,
          loc,
          path,
        );
    this.maintainAll(env, path, loc, 'call');
    this.before = new Map(env);
    const exits: Exit[] = [];
    if (fn.recursive) {
      const changed = new Set([...this.running(fn.body)].flatMap((s) => (s.kind === 'write' ? [s.field] : [])));
      // Typed arrays of two kinds can share a buffer.
      const cells = [...changed].some(isViewCells);
      this.approximate();
      for (const field of this.heap!.fields)
        if (changed.has(field.name) || (cells && isViewCells(field.name))) {
          const key = '.' + field.name;
          env.set(key, this.heap!.arbitrary(field, [], env.get(key) as FieldMap));
        }
    } else this.block(fn.body, env, path, exits);
    // A block that returns leaves its fields in the exit.
    for (const { name: field } of exits.length ? this.heap!.fields : [])
      env.set('.' + field, exits[0]!.env.get('.' + field)!);
    this.assumeInvariants(env, path, !!fn.someObject);
    const fields = new Map(this.heap!.fields.map((field) => [field.name, env.get('.' + field.name) as FieldMap]));
    const made =
      fn.someObject && this.heap!.some({ ...fn.someObject, nullable: fn.nullable }, [{ holds: path, fields }], true);
    return { result: made ?? exits[0]?.result };
  }

  private maintainAll(env: Env, path: Bool, loc: Location, at: 'call' | 'await') {
    let held = path;
    for (const live of this.live) held = this.maintain(live, env, held, loc, at);
  }

  /** Other code runs. It finds every object as a caller of a method would, and leaves them so, with any other values. */
  private yields(env: Env, path: Bool, loc: Location) {
    if (this.unfinished.length) throw new Unsupported(loc, 'A constructor cannot call an async method');
    // ponytail: as in `applyMethodEffects`. Other code can make an object at each `await`.
    if (this.heap!.foreign && this.loops && this.others.size)
      throw new Unsupported(
        loc,
        'An await in a loop is unsupported in a method that can break the invariant of an object that it does not know',
      );
    this.maintainAll(env, path, loc, 'await');
    this.approximate();
    for (const field of this.heap!.fields) {
      const key = '.' + field.name;
      env.set(key, this.heap!.arbitrary(field, [], env.get(key) as FieldMap));
    }
    this.assumeInvariants(env, path, true);
  }

  /** Other code has run, and left each object with its invariants. It can also have `made` new ones. */
  private assumeInvariants(env: Env, path: Bool, made: boolean) {
    const fields = new Map(this.heap!.fields.map((field) => [field.name, env.get('.' + field.name) as FieldMap]));
    // Such an object can lead to those that the method knows, which does not know it.
    if (made)
      for (const { since } of this.others.values())
        since?.push({ holds: path.and(this.ctx.Bool.const('made' + this.nextSymbol())), fields });
    for (const live of this.live) this.trust(live, fields, this.exists(live, path));
  }

  /** No proof stands behind the facts of a trusted function. Facts that no result satisfies would prove anything. */
  private satisfiable(fn: Pick<Fn, 'name'>, facts: Bool[], path: Bool, loc: Location) {
    if (!facts.length) return;
    this.queries.push({
      loc,
      message: 'No result can satisfy the contract of ' + declaredName(fn.name) + ' for this call',
      formula: this.ctx.And(path, ...facts),
      expectSat: true,
      library: path,
    });
  }

  private invoke(
    fn: Fn,
    args: (AnyTerm | Coll)[],
    path: Bool,
    call?: Location,
    caller?: Env,
  ): { result: AnyTerm; output: AnyTerm[]; arrays: ArrayValue[]; path: Bool } {
    const output: AnyTerm[] = [];
    let arrays: ArrayValue[] = [];
    const { starting } = this;
    this.starting = undefined;
    const parts = resultArrays(fn);
    const loc = call ?? fn.loc;
    const entry = path;
    const { abstractions } = this;
    const postScope = (name: string, value: AnyTerm) => {
      const scope = new Map(env).set(name, value);
      arrays.forEach((array, i) => this.arrays.set(name + parts[i]!.name, array));
      fn.fields?.forEach((field, i) => scope.set(resultField(name, field.name), output[i]));
      return scope;
    };
    // Even when a summary is available, each internal edge must descend
    // from the caller's entry rank before using the induction hypothesis.
    const group = this.groups.get(fn.name)!;
    // A call that never runs cannot throw, so it would say that no argument makes a string too long.
    if (call && (this.inClause || this.imagined) && this.limited?.has(fn.name))
      throw new Unsupported(
        loc,
        `Only code that runs can call ${declaredName(fn.name)}, which throws if a string or an array gets too long. An assertion can use a const with the result`,
      );
    const previous = this.measures.get(group);
    if (args.length !== fn.params.length) throw new Unsupported(loc, 'Incorrect argument count');
    const env: Env = new Map();
    for (const name of fn.presenceChoices ?? []) env.set(name, this.symbol('boolean', '#has' + this.nextSymbol()));
    fn.params.forEach(({ name, sort }, i) => {
      const arg = args[i]!;
      if (isArray(sort)) return;
      if (!isCollection(sort) && !this.fits(arg, sort))
        throw new Unsupported(loc, 'Incorrect argument type for ' + name);
      env.set(name, arg);
    });
    for (const { name, value } of this.heap?.globals ?? []) env.set(name, value);
    for (const field of this.heap?.fields ?? []) {
      const key = '.' + field.name;
      env.set(key, caller?.get(key) ?? this.heap!.entry.get(field.name)!);
    }
    const reached = new Map<Expr, Bool>();
    path = this.preconditions(fn, env, path, call, reached);
    // A candidate must admit the alias's entire domain, even when a particular caller uses only part of it.
    const owed = call
      ? undefined
      : fn.callbackObligations?.map(({ contract, loc: at }) => {
          const input = args[0];
          if (input.sort !== 'bigint') throw new Unsupported(at, 'Expected bigint callback');
          const scope: Env = new Map([[contract.input, input]]);
          const domain = this.preconditions(contract, scope, entry);
          if (contract.requires.length)
            this.queries.push({
              loc: at,
              message: 'Unsatisfiable callback preconditions: ' + contract.name,
              formula: domain,
              expectSat: true,
            });
          if (fn.requires.length)
            this.queries.push({
              loc: at,
              message: 'Callback obligation failed: ' + fn.name + ' requires more than ' + contract.name,
              formula: domain.and(path.not()),
            });
          return { domain, scope, contract, at };
        });
    const feasible = path;
    const assumed = this.live.length;
    const satisfiable = () =>
      this.queries.push({
        loc,
        kind: 'infeasible-inputs',
        message: 'Unsatisfiable preconditions',
        formula: feasible,
        expectSat: true,
      });
    if (!call && (fn.requires.length || assumed)) satisfiable();
    // The receiver and the arguments of a method that is called, and the object of a constructor.
    const passed = fn.params.flatMap(({ class: type }, i) =>
      type && (fn.expanded || (fn.constructs && !i)) ? [{ object: args[i] as ObjectTerm, type }] : [],
    );
    const made = fn.constructs ? (args[0] as ObjectTerm) : undefined;
    if (made) this.unfinished.push(made);
    for (const object of passed) path = this.maintain(object, env, path, loc, 'call');
    // Nothing is proved about an expanded function on its own, so each call must run its body.
    if (fn.expanded && previous && !fn.recursive)
      throw new Unsupported(
        loc,
        'Recursion through ' +
          declaredName(fn.name) +
          ' is unsupported' +
          (fn.name.endsWith(' (body)')
            ? '. Use a loop, or compute the new value in a helper that takes only the field value'
            : ''),
      );
    // What the clause says about the inputs at a return would be wrong for the arguments.
    const promises = fn.ensures.filter((post) => !post.exit);
    // A result type alone, such as `-1 | 0 | 1`, says too little about the result, so callers use the body too.
    // A literal true clause on a single record also gives no information about its fields.
    const record = fn.recordResult && !fn.recordResult.array && !fn.recordResult.optional;
    const refined =
      fn.ensures.length > 0 &&
      fn.ensures.every(
        (post) => post.refinement || (record && post.expr.kind === 'literal' && post.expr.value === true),
      );
    // Measured functions keep their induction boundary.
    const inline =
      call &&
      !fn.expanded &&
      !fn.generator &&
      (fn.inline || refined || (this.options.inlineCalls && this.callDepth === 1)) &&
      !fn.decreases &&
      !fn.lemma &&
      !fn.trusted;
    // An expanded trusted method has the same field effects as a call through an override contract.
    const methodContract = fn.relies ?? (fn.expanded && fn.trusted);
    const summary =
      call &&
      (methodContract ||
        fn.generator ||
        (!fn.expanded && !fn.spec && (fn.trusted || fn.ensures.length > 0) && !inline));
    if (fn.decreases && (previous || !summary)) {
      const rank = this.clause(fn.decreases, env, path);
      if (rank.sort !== 'number' && rank.sort !== 'bigint')
        throw new Unsupported(fn.decreases.loc, 'Expected integer recursion measure');
      this.queries.push({
        loc: fn.decreases.loc,
        coverage: this.coverage('decreases', fn.decreases.loc, path),
        message: 'Function measure may be negative',
        formula: path.and(rank.z.lt(0)),
      });
      if (previous) {
        this.queries.push({
          loc,
          coverage: this.coverage('decreases', fn.decreases.loc, path),
          message: 'Recursive call did not strictly decrease',
          formula: path.and(rank.z.ge(previous)),
        });
      } else if (!starting) this.measures.set(group, rank.z);
    }
    if (starting) {
      const index = this.bounds.at(-1);
      if (!index) return { result: bool(this.ctx.Bool.val(true)), output, arrays, path };
      const made = freshArray(this.ctx, arrayOf(fn.sort as Scalar), 'result' + this.nextSymbol(), this.ctx.Int.val(0));
      Object.assign(starting, { name: fn.name, made });
      const result = made.read(index);
      if (previous || summary || refined)
        for (const post of promises)
          starting.facts.push(
            predicate(this.clause(post.expr, postScope(post.result, result), this.ctx.Bool.val(false)), post.expr.loc),
          );
      if (fn.trusted) this.satisfiable(fn, starting.facts, path, loc);
      return { result, output, arrays, path };
    }
    // A proven callee, or a smaller legal recursive call by induction,
    // supplies exactly its declared guarantees. Assumptions enter the solver
    // only after the precondition and termination obligations above.
    if (previous || summary) {
      const outer = this.before;
      const given = methodContract ? this.applyMethodEffects(fn, env, path, loc) : undefined;
      // The first proof that a call to any override relies on is the one of the method itself.
      const source = { kind: 'callee', name: fn.relies?.[0] ?? fn.name } as const;
      const holds = this.proved(fn, args, path);
      for (const field of fn.fields ?? []) {
        const { term, domain } = this.arbitrary(field.sort, 'field' + this.nextSymbol());
        if (domain) this.queries.push({ assume: holds.implies(domain) });
        output.push(term);
      }
      const symbol = 'result' + this.nextSymbol();
      let result: AnyTerm;
      if (isMixed(fn.sort)) {
        const { term, domain } = this.arbitrary(fn.sort, symbol);
        result = term;
        this.queries.push({ source, assume: holds.implies(domain) });
      } else result = given?.result ?? this.symbol(this.termSort(fn.sort), symbol);
      if (result.sort === 'float64' && !this.inClause)
        for (const post of promises)
          result = this.sameInteger(fn, post.expr, post.result, result, env, symbol) ?? result;
      // Otherwise one that holds only under a condition, such as `implies(low <= x && x <= high, result === x)`.
      if (result.sort === 'float64' && !this.inClause && !result.integer && narrowsNumbers(this.checking)) {
        const free = result;
        for (const post of promises)
          if (result === free)
            result = this.sameInteger(fn, post.expr, post.result, free, env, symbol, holds) ?? result;
      }
      // Evidence keeps a variable so that support can name the callee.
      if (this.evidence && result.sort === 'float64' && result.integer) {
        const { z, negativeZero } = result.integer;
        const integer: IntegerTerm = { sort: 'number', z: this.ctx.Int.const(symbol + 'Integer'), negativeZero };
        this.queries.push({ source, assume: path.implies(integer.z.eq(z)) });
        result = { ...fp.floating(fp.promote(integer.z, negativeZero)), integer };
      }
      if (fn.object) {
        // The arrays of one field have one length.
        const lengths = new Map<string, Arith>();
        arrays = parts.map(({ name, sort }) => {
          const field = arrayName(name);
          const z = lengths.get(field) ?? this.ctx.Int.const(`${symbol}${field} length`);
          if (!lengths.has(field)) this.queries.push({ assume: z.ge(0).and(holds.implies(z.le(maxLength))) });
          lengths.set(field, z);
          return freshArray(this.ctx, sort, symbol + name, z);
        });
      } else if (parts.length && result.sort === 'number') {
        const { z } = result;
        arrays = parts.map(({ name, sort }) => freshArray(this.ctx, sort, symbol + name, z));
        const one = fn.recordResult && !fn.recordResult.array;
        const least = one && !fn.recordResult!.optional ? 1 : 0;
        this.queries.push({ assume: z.ge(least).and(holds.implies(z.le(one ? 1 : 0xffffffff))) });
      }
      // Refine the final term after integer substitution, keeping the assumptions in query order.
      const domain = this.scalarDomain(fn.sort, result);
      if (domain) this.queries.push({ source, assume: result.sort === 'string' ? domain : holds.implies(domain) });
      const facts = promises.map((post) => {
        const scope = postScope(post.result, result);
        return predicate(this.clause(post.expr, scope, this.ctx.Bool.val(false)), post.expr.loc);
      });
      if (fn.trusted) this.satisfiable(fn, facts, path, loc);
      for (const test of facts) {
        const assume = holds.implies(test);
        // A proved lemma has no result or effects. Its guarantee follows for every
        // index where the call is reached and the preconditions hold. Bind all
        // enclosing indices so that no free callback index escapes into a later query.
        if (fn.lemma && this.quantifierDepth) {
          const { bounds } = this;
          this.queries.push({
            source,
            assume: bounds.length ? (this.ctx.ForAll(bounds as [Arith], assume) as Bool) : assume,
            total: true,
          });
        } else this.queries.push({ source, assume });
      }
      this.before = outer;
      if (given) for (const { name } of this.heap!.fields) caller!.set('.' + name, env.get('.' + name)!);
      return { result, output, arrays, path };
    }
    const exits: Exit[] = [];
    // The fields that a throw leaves matter to the callers of the method.
    if (!call && this.heap) this.handler = { thrown: [], guarded: false };
    const { handler } = this;
    const [thrownBefore, leaksBefore] = [handler?.thrown.length, this.leaks.length];
    const outer = this.preserved;
    const kept = fn.preserves?.map((slot) => ({ ...slot, object: this.object(slot.object, env, path) }));
    if (kept) this.preserved = [...outer, ...kept];
    // The postconditions read the parameters at entry, so only the body sees what other code changes.
    const inner = new Map(env);
    for (const s of statements(fn.body))
      for (const name of s.kind === 'wait' ? s.names : []) {
        const array = this.arrays.get(name);
        if (array) inner.set(name, { sort: 'shared', array });
      }
    // A call has proved every requirement for the values that it passes. Only the check of the function on its own
    // has to hold for a value that a later requirement would exclude.
    const { early } = this;
    this.early = call
      ? undefined
      : new Map(fn.body.flatMap((s) => (s.early ? [[s, reached.get(s.early.after!) ?? entry]] : [])));
    const fallthrough = this.executingIn(fn, () => this.block(fn.body, inner, path, exits));
    // The contract of a generator says nothing about its end. A call never runs its body.
    if (fn.generator) exits.splice(0, exits.length, ...this.yielded.splice(0));
    this.early = early;
    this.preserved = outer;
    const throws = this.throws.has(fn.name);
    const thrown = handler?.thrown.slice(thrownBefore) ?? [];
    // Nothing would check its invariants, or that it has its fields.
    if (made && thrown.length)
      for (const leak of this.leaks.slice(leaksBefore))
        this.refuse(
          this.ctx.Or(...thrown.map((leave) => leave.path)),
          'The constructor can throw after this gives another object a reference to the new one',
          leak.loc,
          leak.path,
        );
    // For a literal boolean contract on a never helper, prove that there is no normal return.
    // Keep every check in the throw expression and check the fallthrough path as usual.
    const guarantee = fn.ensures.length === 1 && fn.ensures[0]!.expr;
    const noReturn =
      fn.noReturn &&
      fn.void &&
      !exits.length &&
      throws &&
      guarantee &&
      guarantee.kind === 'literal' &&
      typeof guarantee.value === 'boolean';
    if (noReturn)
      exits.push({ loc, env: inner, path: fallthrough, result: { sort: 'boolean', z: this.ctx.Bool.val(true) } });
    if (!exits.length)
      throw new Unsupported(loc, throws ? 'Every path throws, so there is no result to check' : 'Missing return');
    this.queries.push({ loc, message: 'Missing return', formula: fallthrough });
    let result = exits[0]!.result;
    // Carry each projection through the same branch and call boundary.
    fn.fields?.forEach(({ sort }, i) => {
      if (exits.some((exit) => !this.fits(exit.fields![i], sort))) throw new Unsupported(loc, 'Incorrect return type');
      let term = exits[0].fields![i];
      for (const exit of exits.slice(1)) term = select(this.ctx, exit.path, exit.fields![i], term, loc);
      output.push(term);
    });
    arrays = exits[0].arrays ?? [];
    for (const exit of exits) {
      if (!this.fits(exit.result, fn.sort)) throw new Unsupported(loc, 'Incorrect return type');
      if ((exit.arrays?.length ?? 0) !== parts.length) throw new Unsupported(loc, 'Incorrect return type');
      if (exit === exits[0]) continue;
      result = select(this.ctx, exit.path, exit.result, result, loc);
      const { z } = result as IntegerTerm;
      arrays = arrays.map((no, i) => {
        const yes = exit.arrays![i]!;
        const length = fn.object ? this.ctx.If(exit.path, yes.length, no.length) : z;
        if (yes.sort !== no.sort) throw new Unsupported(loc, 'Incorrect return type');
        const read: ArrayValue['read'] = (index) => select(this.ctx, exit.path, yes.read(index), no.read(index), loc);
        const array = { length, sort: yes.sort, read };
        this.choices.set(array, { test: exit.path, yes, no });
        return array;
      });
    }
    // A caller goes on with the fields that the taken return left.
    if (caller)
      for (const { name } of this.heap?.fields ?? []) {
        const [first, ...rest] = exits.map((exit) => [exit, exit.env.get('.' + name) as FieldMap] as const);
        let map = first![1];
        for (const [{ path: taken, apart: yes }, other] of rest)
          if (other !== map) map = this.heap!.merge(taken, other, map, { yes });
        caller.set('.' + name, map);
      }
    for (const exit of exits) for (const term of [exit.result, ...(exit.fields ?? [])]) this.stored(term, exit.path);
    path = this.ctx.Or(...exits.map((exit) => exit.path));
    // A conversion can always return as well, and the solver can be slow with the text of a value of any type.
    if (!call && !noReturn && this.throwing.has(fn.name) && !this.limited && fn.ensures.length)
      this.queries.push({
        loc,
        message: fn.generator
          ? 'No permitted input yields a value, so the postconditions say nothing'
          : 'Every permitted input throws, so the postconditions say nothing',
        formula: path,
        expectSat: true,
        optional: true,
        // Finding a valid date can require a costly integer-to-float conversion.
        // This optional diagnostic is separate from mandatory feasibility.
        brief: this.usesDates,
      });
    for (const post of inline ? promises : fn.ensures) {
      const common = postScope(post.result, result);
      // Dependencies were proved separately, with their own inlining depth.
      // Keep those guarantees when nested calls revert to weaker summaries.
      if (inline) {
        const test = predicate(this.clause(post.expr, common, this.ctx.Bool.val(false)), post.expr.loc);
        const holds = this.proved(fn, args, path);
        this.queries.push({ source: { kind: 'callee', name: fn.name }, assume: holds.implies(test) });
        continue;
      }
      // Keep expensive floating-point arithmetic on its own return path.
      // A guard proving an endpoint result should not need to solve a division
      // on another path. Calls still receive the merged result above.
      // The same holds for the fields that each return path leaves.
      const cases: Exit[] =
        ['float64', 'nullable', 'unknown'].includes(result.sort) || this.heap || post.exit
          ? exits
          : [{ ...exits[0]!, path, result }];
      for (const exit of cases) {
        const scope = new Map(common);
        // The fields that this return leaves, and the snapshots at the start of the body.
        // An array parameter is not in the scope, but its name is taken too.
        for (const [name, value] of this.heap ? exit.env : [])
          if (name.startsWith('.') || !(scope.has(name) || fn.params.some((p) => p.name === name)))
            scope.set(name, value);
        for (const name of post.exit ?? []) scope.set(name, exit.env.get(name)!);
        scope.set(post.result, exit.result);
        const known = this.equalities.length;
        const value = this.within(exit.apart, () => this.clause(post.expr, scope, exit.path));
        let test = predicate(value, post.expr.loc);
        if (
          exit.result.sort === 'float64' &&
          !this.usesExp &&
          !this.quantifierDepth &&
          fn.requires.length &&
          !post.refinement
        ) {
          const z = exit.result.z;
          if (this.ctx.isApp(z) && z.decl().kind() === Op.Z3_OP_FPA_ADD) test = fp.specializeZero(exit.path, test);
          const facts = fp.rangeFacts(z, this.comparisonBounds);
          if (facts.length) {
            this.relaxed.push([z, this.ctx.Float.const('#range' + z.id(), this.ctx.Float.sort64())]);
            this.relaxFacts.push(...facts);
          }
        }
        const forgotten =
          this.loopFields.size &&
          !fn.params.some((p) => p.name === 'this') &&
          fieldsRead(post.expr).find((field) => this.loopFields.has(field));
        this.queries.push({
          loc: post.expr.loc,
          ...(exit.result.sort === 'string' &&
            this.approximateReplacements.has(exit.result.z) && {
              hint: 'The model approximates the replacement text. On trusted code, run vsc replay to compare the actual return value with the model',
            }),
          ...(forgotten && {
            hint: `A loop can change ${forgotten} through another reference. State what stays unchanged in a loop invariant, or compute the new value in a helper and assign it after the loop`,
          }),
          coverage: post.refinement ? undefined : this.coverage('ensures', post.expr.loc, exit.path, cases.length),
          kind: post.refinement || post.message ? undefined : 'postcondition',
          message:
            post.message ??
            (post.refinement ? 'Return type invariant failed: ' + post.refinement : failed.postcondition),
          formula: exit.path.and((this.heap ? given(exit.path, test) : test).not()),
          clause: { test, equalities: this.equalities.slice(known) },
          result: (fn.fields && !fn.object) || fn.recordResult || fn.void ? undefined : exit.result,
          fields: fn.fields && output,
        });
      }
    }
    if (!call) {
      for (const { result, path, loc: at } of exits)
        if (result.sort === 'object') {
          this.refuse(this.heap!.isGlobal(result), 'Cannot return a scratch object', loc, path);
          if (!fn.nullable) this.notNull(result, 'The result can be null', at, path);
        }
      // An invariant can lead to more objects.
      for (const object of this.live)
        for (const leave of [...exits, ...thrown]) {
          const throwing = thrown.includes(leave);
          this.within(leave.apart, () =>
            this.maintain(
              object,
              leave.env,
              leave.path,
              throwing ? leave.loc : (fn.ensures.at(-1)?.expr.loc ?? loc),
              throwing ? 'throw' : 'exit',
            ),
          );
        }
      // The invariants of an object that the body reaches are preconditions too.
      if (this.live.length > assumed) satisfiable();
      // Without an input that returns, the limit would prove anything, here and in the callers.
      if (this.limited && fn.ensures.length)
        this.queries.push({
          loc,
          message: 'Every permitted input throws, so the postconditions say nothing',
          formula: path,
          expectSat: true,
          short: true,
        });
    }
    if (made) this.unfinished.pop();
    for (const live of passed) {
      path = this.maintain(live, caller!, path, loc, live.object === made ? 'created' : 'exit');
      if (live.object === made) this.live.push({ ...live, since: [{ holds: path }] });
    }
    for (const { domain, scope, contract, at } of owed ?? []) {
      scope.set('result', result);
      const permitted = path.and(domain);
      for (const condition of contract.ensures) {
        const holds = predicate(this.clause(condition, scope, permitted), at);
        this.queries.push({
          loc: at,
          coverage: this.coverage('ensures', condition.loc, permitted),
          message: 'Callback obligation failed: ' + fn.name + ' must satisfy ' + contract.name,
          formula: permitted.and(holds.not()),
          result,
        });
      }
    }
    if (!call && fn.growthObligation) {
      const input = args[0];
      if (input?.sort !== 'bigint' || result.sort !== 'bigint')
        throw new Unsupported(fn.growthObligation, 'Expected bigint callback');
      this.queries.push({
        loc: fn.growthObligation,
        message: 'Callback obligation failed: ' + fn.name + ' must return more than its input',
        formula: path.and(result.z.le(input.z)),
        result,
      });
    }
    // At call sites the symbolic values at loop exits are fresh symbols.
    // Restrict their use to actual return paths, only if this call ran. Without
    // such symbols this says nothing new, and Z3 would bit-blast all of it.
    // A throw also ends the path of the caller, so what follows the call runs only on a return path.
    // A handler sees the other paths too, so the statement of the call goes on with the path instead.
    if (call && !thrown.length && (throws || this.abstractions > abstractions))
      this.queries.push({ assume: entry.implies(path) });
    // The paths of a caller repeat the comparisons of this body.
    if (call && this.heap) this.hasExpensiveMath = true;
    this.measures.delete(group);
    return { result, output, arrays, path };
  }

  /**
   * Leave out what the type says about a float32 input where a query uses the input in no other way. Every input is
   * equal to its own rounding, so the query means the same, but Z3 can take millions of steps to find such a value.
   *
   * This compares text and changes no other query: a walk through the terms, or another place for the fact, changes how
   * Z3 searches and can end a proof at its limit. Text that Z3 prints in another way only keeps the fact.
   */
  private omitRounding(symbols: string[]) {
    const print = (formula: Bool) => formula.sexpr().replace(/\s+/g, ' ');
    const yes = this.ctx.Bool.val(true);
    let facts = symbols.map((name) => {
      const z = this.ctx.Float.const(name, this.ctx.Float.sort64());
      const fact = z.eq(fp.fround(z));
      return { fact, text: print(fact), symbol: new RegExp(`\\b${name}\\b`) };
    });
    const idle = this.queries.map((q) => {
      const text = print('assume' in q ? q.assume : q.formula);
      const unused = facts.filter((f) => !f.symbol.test(text.replaceAll(f.text, '')));
      // Every later query can depend on an input that an assumption uses.
      if ('assume' in q) facts = unused;
      return unused.filter((f) => text.includes(f.text));
    });
    const omit = (formula: Bool, known: typeof facts) =>
      known.length
        ? (this.ctx.substitute(formula, ...known.map(({ fact }): [Bool, Bool] => [fact, yes])) as Bool)
        : formula;
    // An assumption must hold without the fact for a later goal that leaves it out.
    const omitted = new Set<(typeof facts)[number]>();
    for (const [i, q] of [...this.queries.entries()].toReversed()) {
      if ('assume' in q)
        q.assume = omit(
          q.assume,
          idle[i]!.filter((f) => omitted.has(f)),
        );
      else {
        q.formula = omit(q.formula, idle[i]!);
        for (const f of idle[i]!) omitted.add(f);
      }
    }
  }

  private coverage(kind: ClauseGoal['kind'], loc: Location, path: Bool, expected = 1): Query['coverage'] {
    if (this.options.clauseGoals) return { goal: { ...loc, kind, expected, status: 'unchecked' }, path };
  }

  /** The constants among the arms of a value and of what the function compares it with, followed through both. */
  private constantsOf(value: Numeric): number[] {
    const terms = (x: Numeric): (FP | Arith)[] => (x.sort === 'float64' && x.integer ? [x.z, x.integer.z] : [x.z]);
    const pending = terms(value);
    const seen = new Set<number>();
    const found = new Set<number>();
    for (const z of pending) {
      // ponytail: 8 values for each argument. More leave the text unspecified, and a larger limit costs solver steps.
      if (found.size === 8) break;
      if (seen.has(z.id())) continue;
      seen.add(z.id());
      const known = this.ctx.isFP(z) ? fp.constant(z) : this.ctx.isIntVal(z) ? Number(z.value()) : undefined;
      if (known !== undefined) {
        found.add(known);
        continue;
      }
      if (this.ctx.isApp(z) && z.decl().kind() === Op.Z3_OP_ITE) {
        const arms = z.children().slice(1) as FP[];
        // Every converted integer has an arm for -0, which says nothing about the program.
        const converted = this.ctx.isFP(z) && Object.is(fp.constant(arms[0]!), -0) && !!fp.promoted(arms[1]!);
        pending.push(...(converted ? arms.slice(1) : arms));
      }
      for (const [a, b] of this.compared)
        for (const [x, y] of [
          [a, b],
          [b, a],
        ] as const)
          if (terms(x).some((term) => term.id() === z.id())) pending.push(...terms(y));
    }
    return [...found];
  }

  /**
   * Say what the host prints for the constants that a formatted number and its digits can be. Each fact holds for every
   * input, because it is guarded by the value that it is about, so it does not matter where a constant comes from.
   */
  private formatFacts() {
    const { ctx } = this;
    // `===` does not tell the zeros apart, and neither do the formats.
    const equals = (x: Numeric, value: number): Bool => {
      const whole = x.sort === 'float64' ? x.integer : x;
      if (whole) return Number.isSafeInteger(value) ? whole.z.eq(value) : ctx.Bool.val(false);
      const { z } = x as fp.FloatTerm;
      return value === 0 ? z.isZero() : z.eq(ctx.Float.val(value, ctx.Float.sort64()));
    };
    const unknown = new Set<Query | Assumption>();
    for (const { print, args, text, assumption } of this.formatted) {
      const [x, digits] = args as [Numeric, Numeric?];
      const facts: Bool[] = [];
      for (const value of this.constantsOf(x))
        for (const precision of digits ? this.constantsOf(digits) : [undefined]) {
          let known: string | undefined;
          try {
            known = print(value, precision);
          } catch {
            continue; // A RangeError. The query for the digits fails too.
          }
          if (known === undefined) continue;
          const guard = digits ? equals(x, value).and(equals(digits, precision!)) : equals(x, value);
          facts.push(guard.implies(text.eq(stringLiteral(ctx, known))));
        }
      if (facts.length) assumption.assume = ctx.And(...facts);
      else unknown.add(assumption);
    }
    if (unknown.size) this.queries = this.queries.filter((q) => !unknown.has(q));
  }

  /** Execute the function on arbitrary inputs. For evidence, keep each declared field range as a separate assumption. */
  build(fn: Fn, evidence: boolean, words: boolean): Problem {
    this.evidence = evidence;
    this.words = words;
    this.imagined = !!(fn.lemma || fn.spec);
    this.checking = fn;
    let remainder = false;
    dependencies(fn, (e) => {
      if (e.kind === 'literal' && typeof e.value === 'string' && this.texts.size < 16 && e.value.length <= 40)
        if (numberOf(e.value) !== undefined) this.texts.add(e.value);
      if (e.kind === 'date') this.usesDates = true;
      if (
        e.kind === 'literal' &&
        typeof e.value === 'string' &&
        this.decimalLiterals.size < 8 &&
        /^\d{1,20}$/.test(e.value) &&
        Number.isSafeInteger(Number(e.value))
      )
        this.decimalLiterals.add(e.value);
      if (
        e.kind === 'literal' &&
        typeof e.value === 'string' &&
        this.caseLiterals.size < 16 &&
        e.value.length <= 200 &&
        Array.from(e.value).some((c) => c > '\x7f')
      )
        this.caseLiterals.add(e.value);
      if (
        e.kind === 'literal' &&
        typeof e.value === 'string' &&
        this.hexLiterals.size < 8 &&
        /^[0-9a-fA-F]{1,14}$/.test(e.value) &&
        Number.isSafeInteger(Number.parseInt(e.value, 16))
      )
        this.hexLiterals.add(e.value);
      if (e.kind === 'literal' && typeof e.value === 'string' && this.utcLiterals.size < 4) {
        const time = utcLiteral(e.value);
        if (time !== undefined) this.utcLiterals.set(e.value, time);
      }
      if (e.kind === 'binary' && e.op === '===' && this.unitSamples.size < 8) {
        const value = floatingLiteral(e.left) ?? floatingLiteral(e.right);
        if (value !== undefined && value > 0 && value <= 1) this.unitSamples.add(value);
      }
      if (e.kind === 'binary' && this.comparisonBounds.size < 16 && (e.op === '===' || /^[<>]=?$/.test(e.op))) {
        const k = integerLiteral(e.left) ?? integerLiteral(e.right);
        if (k !== undefined && Math.abs(k) <= maxArgument.other) this.comparisonBounds.add(k);
      }
      if (e.kind === 'external' && e.spec.name === 'Math.exp') this.usesExp = true;
      if (e.kind === 'date' && (e.of === 'own' || e.of === 'get')) this.wholeTimes = true;
      if (e.kind === 'binary' && e.left.kind === 'date' && e.right.kind === 'date') {
        if (e.op === '-') this.wholeTimes = true;
        // A Date returned by a call can be related to its argument through
        // the integer time in its contract. Direct reads need no such link.
        if (
          ['-', '===', '!==', '<', '>', '<=', '>='].includes(e.op) &&
          (e.left.operand.kind === 'call' || e.right.operand.kind === 'call')
        ) {
          this.comparesDateCalls = true;
          this.wholeTimes = true;
        }
      }
      if (e.kind === 'convert' && e.target === 'float64' && e.operand.kind === 'binary' && e.operand.op === '%')
        remainder = true;
    });
    const converts = (e: Expr): boolean => (e.kind === 'math' && e.method === 'BigInt') || children(e).some(converts);
    forEachLoop(fn.body, ({ decreases }) => (this.wholeMeasure ||= converts(decreases)));
    let path = this.ctx.Bool.val(true);
    // What the type alone says about each parameter.
    const domains: Bool[] = [];
    const narrow = (domain: Bool) => {
      domains.push(domain);
      path = path.and(domain);
    };
    if (fn.heap) this.heap = this.createHeap(fn.heap, fn.params.length);
    for (const { name, fields } of fn.globals ?? [])
      this.heap!.global(
        name,
        fields.map(([field, value]) => [field, this.expr(value, new Map(), path)]),
      );
    this.invariants = fn.invariants ?? [];
    this.others = new Map(
      (fn.others ?? []).map((other) => {
        // A call can also make such an object, around one that the method made.
        const { foreign, entry } = this.heap!;
        if (!foreign) return [this.heap!.object('another ' + other.class, other.class), other];
        const since: Moment[] = [{ holds: this.ctx.Bool.const('there' + this.nextSymbol()), fields: entry }];
        return [this.heap!.some(other, since), { ...other, since }];
      }),
    );
    // Z3 can take millions of steps to find a value that is equal to its own binary32 rounding. There always is
    // one, so nothing says so about a float32 input that the function does not read. Look for reads here and not in
    // the terms: any more work in this context changes how Z3 searches, and can end a proof at its limit.
    const read = new Set<string>();
    dependencies(fn, (e) => {
      if (e.kind === 'var') read.add(e.name);
      if (e.kind === 'apply')
        e.args.forEach((arg, i) => {
          const whole =
            arg.kind === 'convert' ||
            (arg.kind === 'literal' && Number.isSafeInteger(arg.value) && !Object.is(arg.value, -0));
          if (!whole) this.fractional.add(`${i} ${e.name}`);
        });
      if (e.kind === 'external') for (const field of e.spec.fields) read.add(e.receiver + '.' + field);
    });
    const rounding: string[] = [];
    const lengths = new Map<string, Arith>();
    const arrayInputs: Record<'ordinary' | 'view', ObjectTerm[]> = { ordinary: [], view: [] };
    const args = fn.params.map(({ name, sort, range, class: type, set, typed, nullable }, i): AnyTerm | Coll => {
      const symbol = 'p' + i;
      if (isMixed(sort)) {
        const { term, domain } = this.arbitrary(sort, symbol, { given: true });
        if (sortParts(sort).base === 'float32') rounding.push(symbol);
        if (read.has(name) || sortParts(sort).base !== 'float32') narrow(domain);
        return term;
      }
      if (sort === 'object' && this.heap) {
        const object = fn.constructs && !i ? this.heap.make() : this.heap.object(name, type, !!nullable);
        // Views may share storage with each other. No ordinary array is a view.
        const { arrayKind } = fn.params[i]!;
        if (arrayKind && !nullable) {
          for (const other of arrayInputs[arrayKind === 'view' ? 'ordinary' : 'view']) narrow(object.z.neq(other.z));
          arrayInputs[arrayKind].push(object);
        }
        return object;
      }
      if (isCollection(sort)) {
        const { coll, facts } = freshCollection(this.ctx, sort, symbol, 'key' + this.nextSymbol());
        path = path.and(facts);
        return coll;
      }
      // Keep explicitly guarded integers exact when reasoning about dates or integer remainders.
      const exact = this.wholeTimes || remainder || narrowsNumbers(fn);
      const isInt = (other: string) => fn.params.some((x) => x.name === other && x.sort === 'number');
      const says = (words: boolean) => isWhole(fn.requires, name, words, this.heap?.fields, isInt);
      const whole = (exact && says(false)) || (this.wholeMeasure && says(true));
      if (sort === 'float64' && whole && this.integers.allowed) {
        this.integers.used = true;
        const integer = this.symbol('number', symbol) as IntegerTerm;
        narrow(safe(integer.z));
        return { ...fp.floating(fp.promote(integer.z, integer.negativeZero)), integer };
      }
      if (sort === 'float64' || sort === 'float32') {
        const { term, domain } = this.arbitrary(sort, symbol, { skipRounding: !read.has(name) });
        if (domain) {
          rounding.push(symbol);
          narrow(domain);
        }
        return { ...(term as fp.FloatTerm), binary32: sort === 'float32' };
      }
      if (sort === 'boolean') return bool(this.ctx.Bool.const(symbol));
      // A field with one possible value, such as gl.TRIANGLES, is a constant.
      // Evidence keeps the variable so that support can name the trusted field.
      if (!evidence && range && range.min === range.max) return { sort: 'number', z: this.ctx.Int.val(range.min) };
      const z = this.ctx.Int.const(symbol);
      // Keep the input bounds ahead of the optional minus-zero symbol in the solver context.
      if (sort === 'number') narrow(this.scalarDomain(sort, { sort, z })!);
      if (range) {
        const bounds = z.ge(range.min).and(z.le(range.max));
        if (evidence) {
          this.queries.push({ source: { kind: 'field', name }, assume: bounds });
          domains.push(bounds);
        } else narrow(bounds);
      }
      if (isArray(sort)) {
        // The arrays of an array of records have one length.
        const length = lengths.get(arrayName(name)) ?? z;
        lengths.set(arrayName(name), length);
        this.free.push([String(i), sort]);
        const { read, ...rest } = freshArray(this.ctx, sort, String(i), length);
        const array: ArrayValue = {
          ...rest,
          read: (index) => {
            this.touched.add(name);
            return read(index);
          },
        };
        this.arrays.set(name, array);
        this.inputs.set(array, name);
        path = path.and(length.ge(0)).and(length.le(set || typed ? Number.MAX_SAFE_INTEGER : 0xffffffff));
        return { sort: 'number', z: length };
      }
      if (sort === 'number') return this.symbol(sort, symbol);
      const { term, domain } = this.arbitrary(sort, symbol, { given: true });
      if (domain) narrow(domain);
      return term;
    });
    const keys = fn.records?.flatMap(({ name, map }) => (map ? [name + '[].key'] : [])) ?? [];
    const sets = [...fn.params.flatMap(({ name, set }) => (set ? [name] : [])), ...keys].map((name) =>
      distinct(this.ctx, this.arrays.get(name)!, name),
    );
    // The function has read nothing yet.
    this.touched.clear();
    // The new object is proved against the fields that the constructor leaves, as at a call.
    this.invoke(fn, args, path, undefined, fn.constructs ? new Map() : undefined);
    this.formatFacts();
    if (rounding.length) this.omitRounding(rounding);
    const {
      heap,
      queries,
      refuted,
      arrays,
      inputs,
      reads,
      folds,
      hasExpensiveMath,
      touched,
      relaxed,
      ratios,
      rounded,
      zeroTests,
      universals,
      free,
      parsed,
    } = this;
    // A weighted sum of code units is hard together with the theory of texts, and does not need it.
    if (this.multiplies)
      for (const { code, text, index } of this.units) {
        // A free value that depends only on the text and the index. Another term that no formula uses changes the order in
        // which Z3 searches, so it is made only here.
        const unit = this.ctx.Function.declare('#unit', text.sort, index.sort, index.sort).call(text, index);
        relaxed.push([code, unit]);
        const known = this.alphabets.filter((each) => each.text.eqIdentity(text));
        for (const { test, min, max } of [{ test: this.ctx.Bool.val(true), min: 0, max: 0xffff }, ...known]) {
          const inside = test.and(index.ge(0)).and(index.lt(text.length()));
          this.relaxFacts.push(inside.implies(code.ge(min).and(code.le(max))));
        }
      }
    const limits = this.loopLimits.used();
    return {
      fn,
      functions: this.functions,
      args,
      heap,
      domains,
      queries,
      refuted,
      arrays,
      inputs,
      reads,
      folds,
      hasExpensiveMath,
      touched,
      relaxed,
      ratios,
      rounded,
      zeroTests,
      relaxFacts: this.relaxFacts,
      vague: this.vague,
      limits,
      eager: this.eager && limits.length > 0,
      universals,
      free,
      parsed,
      ...(sets.length && { sets: this.ctx.And(...sets) }),
      hasGuardedIntegers: this.checkedIntegers.size > 0 || this.integerTests.size > 0,
      guardedCalls: this.guardedCalls,
      hosted: this.hosted,
      radixSamples: this.radixSamples(),
      mayBeAbstract: this.abstractions > 0 || this.cells.size > 0,
    };
  }
}

const maxRounds = 40;

function forEachLoop(body: Stmt[], visit: (loop: Loop) => void) {
  for (const s of statements(body)) if (s.kind === 'while') visit(s);
}

/**
 * Whether some conditions say in so many words that a value is a safe integer, or -0. With `words`, a comparison with
 * its 32-bit form says so too, as in `(x | 0) === x`. The length of an array or a string is a safe limit, and so is
 * `xs.length - 1`. `isSmall` tells whether another variable is one: its absolute value is at most 2 ** 53 - 1.
 */
function isWhole(
  requires: Expr[],
  name: string,
  words: boolean,
  fields: HeapField[] | undefined,
  isSmall: (name: string) => boolean,
): boolean {
  const split = (e: Expr): Expr[] =>
    e.kind === 'binary' && e.op === '&&' ? [...split(e.left), ...split(e.right)] : [e];
  const facts = requires.flatMap(split);
  const isName = (e: Expr) => e.kind === 'var' && e.name === name;
  const isTest = (e: Expr, method: string) => e.kind === 'math' && e.method === method && isName(e.args[0]!);
  // An array has at most 2 ** 32 - 1 elements, and a string at most 2 ** 53 - 1 code units. An array that the code can
  // change is an object with a length. An object of another class can have any `length`.
  const isLength = (e: Expr): boolean =>
    e.kind === 'convert'
      ? isLength(e.operand)
      : e.kind === 'length' ||
        (e.kind === 'string' && e.method === 'length') ||
        (e.kind === 'field' && !!fields?.some((x) => x.name === e.field && x.arrayLength));
  const isSafe = (e: Expr): boolean => {
    if (e.kind === 'convert' || (e.kind === 'unary' && e.op === '-')) return isSafe(e.operand);
    if (e.kind === 'binary' && e.op === '-')
      return isLength(e.left) && e.right.kind === 'literal' && Number(e.right.value) >= 0 && isSafe(e.right);
    if (isLength(e)) return true;
    if (e.kind === 'var') return isSmall(e.name);
    return e.kind === 'literal' && typeof e.value === 'number' && Math.abs(e.value) <= Number.MAX_SAFE_INTEGER;
  };
  const isSize = (e: Expr) => isTest(e, 'abs');
  /** Whether one of the comparisons has these sides, the smaller one first. */
  const ordered = (small: (e: Expr) => boolean, large: (e: Expr) => boolean) =>
    facts.some(
      (e) =>
        e.kind === 'binary' &&
        ((/^<=?$/.test(e.op) && small(e.left) && large(e.right)) ||
          (/^>=?$/.test(e.op) && small(e.right) && large(e.left))),
    );
  const isWord = (e: Expr): boolean =>
    e.kind === 'convert'
      ? isWord(e.operand)
      : e.kind === 'binary' &&
        (e.op === '|' || e.op === '>>>') &&
        isName(e.left) &&
        e.right.kind === 'literal' &&
        e.right.value === 0;
  const isOwnWord = (e: Expr) =>
    e.kind === 'binary' &&
    e.op === '===' &&
    ((isWord(e.left) && isName(e.right)) || (isWord(e.right) && isName(e.left)));
  return (
    (words && facts.some(isOwnWord)) ||
    facts.some((e) => isTest(e, 'isSafeInteger')) ||
    (facts.some((e) => isTest(e, 'isInteger')) &&
      (ordered(isSize, isSafe) || (ordered(isSafe, isName) && ordered(isName, isSafe))))
  );
}

// Specification functions can be referenced from any contract.
export function dependencies(
  fn: Partial<Fn> & Pick<Fn, 'requires' | 'ensures' | 'body'>,
  visit?: (expr: Expr) => void,
) {
  const calls = new Map<string, Location>();
  function expr(e: Expr) {
    visit?.(e);
    if (e.kind === 'call') {
      calls.set(e.name, e.loc);
      if (e.callback) calls.set(e.callback.name, e.callback.loc);
    }
    for (const child of children(e)) expr(child);
  }
  fn.requires.forEach(expr);
  fn.invariants?.forEach((invariant) => expr(invariant.expr));
  fn.ensures.forEach((post) => expr(post.expr));
  if (fn.decreases) expr(fn.decreases);
  for (const s of statements(fn.body)) expressions(s).forEach(expr);
  for (const name of fn.relies ?? []) calls.set(name, fn.loc!);
  return calls;
}

// A literal mask or right shift alone is integer arithmetic. External specifications
// are part of the expression for this decision, but do not add dependency edges.
function wordInputs(fn: Fn) {
  let found = false;
  const visit = (e: Expr) => {
    if (e.kind === 'external') [...e.spec.requires, ...e.spec.ensures].forEach(walk);
    if (e.kind === 'unary') found ||= e.op === '~';
    if (e.kind === 'binary')
      found ||= ['|', '^', '<<'].includes(e.op) || (['&', '>>', '>>>'].includes(e.op) && e.right.kind !== 'literal');
  };
  const walk = (e: Expr) => {
    visit(e);
    children(e).forEach(walk);
  };
  const calls = dependencies(fn, visit);
  return { calls, found };
}

/** Propagate the choice of integer encoding to callers, including recursive groups. */
export function wordRequirements(functions: Fn[]) {
  const inputs = new Map(functions.map((fn) => [fn, wordInputs(fn)]));
  const propagate = () => {
    const callers = new Map<string, string[]>();
    const words = new Set<string>();
    for (const [fn, { calls, found }] of inputs) {
      if (found) words.add(fn.name);
      for (const name of calls.keys()) {
        if (!callers.has(name)) callers.set(name, []);
        callers.get(name)!.push(fn.name);
      }
    }
    // Set iteration includes names added during the walk, each once.
    for (const name of words) for (const caller of callers.get(name) ?? []) words.add(caller);
    return words;
  };
  let words = propagate();
  // Proof ordering also depends on passed functions. Keep those edges out of the encoding decision.
  const calls = new Map<Fn, Map<string, Location>>();
  for (const [fn, input] of inputs) {
    const names = fn.passes ? new Map(input.calls) : input.calls;
    for (const { name, loc, called } of fn.passes ?? []) if (called) names.set(name, loc);
    calls.set(fn, names);
  }
  const usesWords = (fn: Fn) => {
    if (inputs.has(fn)) return words.has(fn.name);
    // A review replacement calls the original functions but can have a different body or contract.
    const variant = wordInputs(fn);
    return variant.found || [...variant.calls.keys()].some((name) => words.has(name));
  };
  const widen = (versions: Wider) => {
    let changed = false;
    for (const [fn, version] of versions) {
      Object.assign(fn, version);
      const before = inputs.get(fn)!;
      const after = wordInputs(fn);
      inputs.set(fn, after);
      changed ||=
        before.found !== after.found ||
        before.calls.size !== after.calls.size ||
        [...after.calls.keys()].some((name) => !before.calls.has(name));
    }
    if (changed) words = propagate();
  };
  return { calls, usesWords, widen };
}

// ASCII uppercasing distributes over concatenation and choices. Use uppercase digits directly,
// keeping a padded radix conversion out of the Unicode case model.
function upperDigits(e: Expr): Expr | undefined {
  if (e.kind === 'string' && e.method === 'radixText')
    return { ...e, args: [...e.args, { kind: 'literal', value: 1, loc: e.loc }] };
  if (e.kind === 'literal' && typeof e.value === 'string' && !/[\x80-\uffff]/.test(e.value))
    return { ...e, value: e.value.toUpperCase() };
  if (e.kind === 'conditional') {
    const yes = upperDigits(e.yes),
      other = upperDigits(e.else);
    if (yes && other) return { ...e, yes, else: other };
  }
  if (e.kind === 'binary' && e.op === '+') {
    const left = upperDigits(e.left),
      right = upperDigits(e.right);
    if (left && right) return { ...e, left, right };
  }
}

const calledIn = (body: Stmt[]) => dependencies({ requires: [], ensures: [], body });

/** Whether a statement leaves an integer alone or adds a literal other than 0 to it, or subtracts one. */
function steps(s: Stmt, name: string): boolean {
  if (s.kind === 'wait') return !s.names.includes(name);
  if (s.kind !== 'assign' || s.name !== name) return true;
  const { expr } = s;
  if (expr.kind !== 'binary' || (expr.op !== '+' && expr.op !== '-')) return false;
  return expr.right.kind === 'literal' && !!expr.right.value;
}

/** The statements that no `catch` guards, and what those inside them evaluate. */
function escaping(body: Stmt[]): Stmt[] {
  return body.flatMap((s): Stmt[] => {
    if (s.kind === 'try') return escaping([...(s.catch ?? s.body), ...(s.finally ?? [])]);
    if (s.kind === 'while' || s.kind === 'switch') return [{ ...s, body: escaping(s.body) }];
    return s.kind === 'if' ? [{ ...s, yes: escaping(s.yes), else: escaping(s.else) }] : [s];
  });
}

// An unmatched surrogate or malformed escape can cause URIError. A flatMap with many large chunks can
// reach the safe integer limit of FlattenIntoArray, even after array length stops growing.
const intrinsicCanThrow = (e: Expr): boolean =>
  // JavaScript engines may throw RangeError for a long argument list, even for a valid array.
  (e.kind === 'join' && !!e.spreadArgs) ||
  ((e.kind === 'math' || e.kind === 'string') && !!e.spread && e.spread.kind !== 'elements') ||
  (e.kind === 'string' && (e.method === 'encodeURIComponent' || e.method === 'decodeURIComponent')) ||
  (e.kind === 'iterate' && e.method === 'flatMap' && (e.body.kind === 'parts' || !!e.chunkLength));

// Projecting a float into integer arithmetic helps an upcoming conversion but can make
// unrelated floating-point proofs (for instance, division by a schema field) much harder.
const narrowing = new WeakMap<Fn, boolean>();
function narrowsNumbers(fn: Fn) {
  const known = narrowing.get(fn);
  if (known !== undefined) return known;
  const narrows = (e: Expr): boolean =>
    (e.kind === 'convert' && e.target === 'number') ||
    (e.kind === 'string' && (e.method === 'radixText' || e.method === 'String')) ||
    children(e).some(narrows);
  const found = [...statements(fn.body)].some((s) => expressions(s).some(narrows));
  narrowing.set(fn, found);
  return found;
}

const intrinsicRaises = (e: Expr): boolean => intrinsicCanThrow(e) || children(e).some(intrinsicRaises);

/** Whether an expression calls a method of a package that can throw. */
const throwing = (e: Expr): boolean => (e.kind === 'external' && !!e.spec.throws) || children(e).some(throwing);

/**
 * The functions with a throw statement, or with a call of such a function, where no `catch` guards it. A package
 * function is one of them, because its contract does not say that it returns. With `conversions`, one that can run the
 * code of an object or of a schema is too.
 */
export function mayThrow(functions: Fn[], conversions = true): Set<string> {
  const throws = new Set<string>();
  for (const { name, body, trusted, functions: called = {} } of functions) {
    // A promise can be rejected. Nothing but the function that takes it reads it.
    const waits = Object.values(called).some(({ promise }) => promise);
    if (
      trusted ||
      waits ||
      [...statements(escaping(body))].some(
        (s) =>
          s.kind === 'throw' ||
          expressions(s).some(intrinsicRaises) ||
          (conversions && (converts(s) || expressions(s).some(throwing))),
      )
    )
      throws.add(name);
  }
  if (!throws.size) return throws;
  const calls = functions.map(({ name, body }) => [name, [...calledIn(escaping(body)).keys()]] as const);
  for (let size = 0; size !== throws.size;) {
    ({ size } = throws);
    for (const [name, callees] of calls) if (callees.some((callee) => throws.has(callee))) throws.add(name);
  }
  return throws;
}

// Every run shares one Z3 module, which is not thread safe: while a check
// runs on its worker thread, terms built by another run corrupt its memory. Run
// one at a time. An unexpected error can leave that memory in any state, so
// later checks start with a fresh module.
let last: Promise<unknown> = Promise.resolve();
export function solve(...args: Parameters<typeof solveAlone>): Promise<ProofReport> {
  const run = last.then(() => solveAlone(...args));
  last = run.catch(discardContext);
  return run;
}

async function solveAlone(
  functions: Fn[],
  options: Partial<EngineSettings> = {},
  {
    pass,
    review,
    evidence,
    policy,
    tape,
    unsupported,
    wider,
    onProgress,
  }: {
    onProgress?: (name: string, status: 'checking' | 'failed' | 'verified') => void;
    policy?: (fn: Fn) => string | undefined;
    tape?: ProofTape;
    pass?: ProofPass;
    review?: Review & { staticMethods?: ReadonlySet<Fn>; summarize: (fn: Fn) => ContractSummary };
    evidence?: Map<string, ProofGoal[]>;
    unsupported?: Set<string>;
    /** The same functions with fewer integers. */
    wider?: Map<Fn, () => Wider | undefined>;
  } = {},
): Promise<ProofReport> {
  const report: ProofReport = { verified: [], diagnostics: [] };
  const malformed = validate(functions);
  if (malformed.size) {
    report.diagnostics.push(...malformed.values());
    // Their callers have no proof either.
    unsupported = new Set([...(unsupported ?? []), ...[...malformed.keys()].map((fn) => fn.name)]);
    functions = functions.filter((fn) => !malformed.has(fn));
  }
  const { calls, usesWords, widen } = wordRequirements(functions);
  const ordered = callGroups(functions, calls);
  const groups = new Map<string, Fn[]>();
  for (const members of ordered) for (const fn of members) groups.set(fn.name, members);
  const throws = mayThrow(functions);
  const throwing = mayThrow(functions, false);
  const converting = conversions(functions);
  // The functions that are proved only because a string cannot be too long, and those that call one of them.
  const limited = new Set<string>();
  // These and the functions that are checked, if they may use that.
  let limits: Set<string> | undefined;
  let readsLength = false;
  const dropped = new WeakSet<Expr>();
  const certify = !!tape || !!options.requireCertificates;
  // Running out of memory or stack space, or a crash, leaves this function without an answer. Nothing from
  // that context is used again, so the others are checked in a new one.
  let simplify: (() => Promise<Simpler>) | undefined;
  // Integers make most proofs about dates fast, but some arithmetic on them slow. See `eitherNumber`.
  let integers = true;
  let used = false;
  let exact = true;
  // What the digits of a text say needs strings, integers and binary64 values in one proof. See `either`.
  let digits = false;
  let parses = false;
  // The text of a number has its right digits in every counterexample, so more facts about it only help a proof.
  let prints = false;
  const execute = async (
    fn: Fn,
    settings: Partial<EngineSettings>,
    houdini?: boolean,
    items?: ProofGoal[],
    proof?: ProofTape,
    /** Assume that each clause has a value, and prove only the postcondition. */
    defined = false,
  ) => {
    let execution: Execution | undefined;
    let answering: Answering | undefined;
    try {
      const ctx = await contexts.create();
      execution = new Execution(
        ctx,
        functions,
        settings,
        groups,
        throws,
        throwing,
        converting,
        limits,
        dropped,
        houdini,
      );
      execution.integers.allowed = integers;
      execution.digits.allowed = digits;
      execution.unitIndexes.exact = exact;
      settings.clauseGoals?.delete(fn);
      const problem = execution.build(fn, !!items, usesWords(fn));
      if (defined)
        problem.queries = problem.queries.flatMap((q) => {
          if (!('formula' in q) || q.kind === 'postcondition') return q;
          return q.expectSat ? [] : { assume: q.formula.not() };
        });
      settings.clauseGoals?.set(
        fn,
        problem.queries.flatMap((q) => ('coverage' in q && q.coverage ? [q.coverage.goal] : [])),
      );
      ({ used } = execution.integers);
      ({ used: parses, printed: prints } = execution.digits);
      readsLength ||= execution.readsLength;
      // Such a goal can be false only for a string that is too long for Z3 to make one, and the proof that knows the
      // limit of a length follows anyway.
      if (execution.readsLength && !limits && !certify)
        for (const q of problem.queries) if ('formula' in q && q.kind === 'overflow') q.brief = true;
      answering = new Answering(ctx, problem, settings, contexts.aside, houdini);
      const diagnostic = await answering.check(items, proof);
      if (diagnostic && answering.current?.coverage)
        answering.current.coverage.goal.status = diagnostic.counterexample ? 'refuted' : 'inconclusive';
      simplify = answering.simplify;
      return { diagnostic, refuted: execution.refuted };
    } catch (error) {
      const reason = breakdown(error);
      if (!reason) throw error;
      await discardContext();
      const goal = answering?.current;
      if (goal?.coverage) goal.coverage.goal.status = 'inconclusive';
      const message =
        inconclusive(goal) +
        `. The solver ${reason} while checking ${displayName(fn.name, options)}. A smaller function may help`;
      const diagnostic = goal
        ? failure(goal, message, 'inconclusive')
        : { ...fn.loc, message, kind: 'inconclusive' as const };
      return { diagnostic, refuted: execution?.refuted };
    }
  };
  // Most code reads code units inside a text. Elsewhere, ask again about any number as an index.
  const eitherIndex = async (run: () => Promise<ProofDiagnostic | undefined>, guesses: Expr[]) => {
    const first = await run();
    const obligation = first?.obligation ?? first?.kind;
    if ((obligation !== 'code-unit' && obligation !== 'code-unit-conversion') || certify) return first;
    for (const guess of guesses) dropped.delete(guess);
    exact = false;
    try {
      const second = await run();
      return second?.kind === 'inconclusive' ? first : second;
    } finally {
      exact = true;
    }
  };
  // Without an answer about integers, or with a guess about a loop that they lost, ask again about binary64 values.
  // Only a run that looks for loop invariants can find the guesses again.
  const eitherNumber = async (run: () => Promise<ProofDiagnostic | undefined>, body: Stmt[] = []) => {
    const guesses: Expr[] = [];
    forEachLoop(body, (loop) => guesses.push(...(loop.candidates ?? [])));
    const first = await eitherIndex(run, guesses);
    if (!first || !used || certify || (first.counterexample && !guesses.some((c) => dropped.has(c)))) return first;
    for (const guess of guesses) dropped.delete(guess);
    integers = false;
    try {
      return await eitherIndex(run, guesses);
    } finally {
      integers = true;
    }
  };
  // Most proofs about the number of a text do not need its digits, and some have no answer with them. Add them only
  // where the proof fails otherwise.
  const either: typeof eitherNumber = async (run, body) => {
    const first = await eitherNumber(run, body);
    if (!first || certify || !(first.counterexample ? first.abstract && parses : parses || prints)) return first;
    digits = true;
    try {
      const second = await eitherNumber(run, body);
      if (second?.kind !== 'inconclusive') return second;
    } finally {
      digits = false;
    }
    // The context of the first answer is gone.
    simplify = undefined;
    return first;
  };
  // Look for simpler values in the failure of the last check.
  const simplest = async (diagnostic: ProofDiagnostic) => {
    if (!diagnostic.counterexample || !simplify) return diagnostic;
    const { abstract: _, ...shown } = diagnostic;
    try {
      return { ...shown, ...(await simplify()) };
    } catch (error) {
      if (!breakdown(error)) throw error;
      // The violation found first still stands.
      await discardContext();
      return diagnostic;
    }
  };
  // Houdini: each round drops the loop candidates it could not prove
  // inductive, until a round refutes none. Dropping is always sound, and the
  // last round checks every survivor exactly like an explicit invariant.
  // Certified runs prune without certificates, then check the survivors once.
  const prove = async (fn: Fn, items?: ProofGoal[]): Promise<ProofDiagnostic | undefined> => {
    let guessing = false;
    forEachLoop(fn.body, (loop) => (guessing ||= !!loop.candidates?.length));
    if (certify && !guessing) return (await execute(fn, options, false, items, tape)).diagnostic;
    const plain = certify ? { ...options, requireCertificates: false } : options;
    // Loops that lost a guess, named when the proof still fails.
    const lines = new Map<number, Location>();
    let clean = false;
    for (let round = 0; round < maxRounds; round++) {
      const goals = certify ? undefined : items && [];
      const { diagnostic, refuted } = await execute(fn, plain, true, goals, certify ? undefined : tape);
      if (refuted?.size) {
        for (const [inv, loop] of refuted) {
          dropped.add(inv);
          // A loop with invariants of its own needs a better one, and the diagnostic is about that one.
          if (loop.inferred.invariant) lines.set(loop.loc.line, loop.loc);
        }
        continue;
      }
      clean = true;
      if (certify) break;
      if (goals) items!.push(...goals);
      // Without a bound of the limit, no invariant helps.
      const obligation = diagnostic?.obligation ?? diagnostic?.kind;
      const unbounded = obligation === 'overflow' && diagnostic?.hint;
      if (!diagnostic || !lines.size || unbounded || obligation === 'needed-integer') return diagnostic;
      return withLoopLines(diagnostic, [...lines.values()]);
    }
    // Over budget: give up on the remaining guesses.
    if (!clean) forEachLoop(fn.body, (loop) => loop.candidates?.forEach((c) => dropped.add(c)));
    return (await execute(fn, options, false, items, tape)).diagnostic;
  };
  const proofs = new Map<Fn[], Proof>();
  const verified = new Set<Fn[]>();
  const holds = (name: string) => verified.has(groups.get(name)!);
  const shown = (name: string) => declaredName(displayName(name, options));
  // A method can lose its proof when an additional override contract fails.
  const deferred = onProgress && new Set(functions.flatMap((fn) => (fn.overrides ? [fn.overrides] : [])));
  groups: for (const members of ordered) {
    const visible = onProgress && members.filter((fn) => !fn.trusted && !fn.expanded && !fn.linked && !fn.overrides);
    visible?.forEach((fn) => onProgress!(fn.name, 'checking'));
    const inputs: Proof[] = [];
    try {
      for (const fn of members) {
        const issue = fn.refused ?? (!fn.trusted && !fn.expanded && !fn.overrides && policy?.(fn));
        if (issue) throw new Unsupported(fn.loc, issue);
        if (members.length > 1) {
          if (fn.spec || fn.callback)
            throw new Unsupported(fn.loc, 'Mutual recursion requires first-order functions or lemmas');
          // Contracts and ranks must have a meaning independent of the
          // hypothesis currently being established.
          for (const [name, loc] of dependencies({ ...fn, body: [], ...(fn.recursive && { relies: [] }) })) {
            if (groups.get(name) === members) throw new Unsupported(loc, 'Circular induction contract or measure');
          }
        }
        // A build erases assertions, so the code after one runs even where the call would throw.
        if (throws.size)
          for (const [name, loc] of calledIn([...statements(fn.body)].filter((s) => s.kind === 'assert')))
            if (throws.has(name)) throw new Unsupported(loc, `An assertion cannot call ${name}, which may throw`);
        for (const { name, loc, called } of fn.passes ?? []) {
          const target = groups.get(name)?.find((other) => other.name === name);
          if (!target) throw new Unsupported(loc, 'Unverified callee ' + declaredName(name));
          if (target.standaloneEffect)
            throw new Unsupported(loc, `A function that ${target.standaloneEffect} cannot be a callback`);
          if (called && target.requires.length) throw new Unsupported(loc, needsProof(declaredName(name)));
        }
        for (const [name, loc] of calls.get(fn)!) {
          const target = groups.get(name);
          // The method that is not verified has a message, and so do the callers of `fn`.
          if (fn.relies?.includes(name) && target !== members && !(target && verified.has(target))) continue groups;
          if (!target)
            throw new Unsupported(loc, (unsupported?.has(name) ? 'Unverified callee ' : 'Unknown function ') + name);
          const effect = target.find((callee) => callee.name === name)?.standaloneEffect;
          if (effect) throw new Unsupported(loc, `A function that ${effect} must be checked on its own`);
          if (target === members) {
            if (members.some(({ relies, recursive }) => relies && !recursive))
              throw new Unsupported(
                loc,
                `Recursion through a method that a subclass overrides is unsupported, and a call in ${shown(fn.name)} can lead back to it`,
              );
            if (fn.expanded && !fn.recursive)
              throw new Unsupported(loc, 'Recursion through ' + declaredName(fn.name) + ' is unsupported');
            const own = fn.recursive ? declaredName(fn.name) : fn.name;
            if (!fn.decreases) throw new Unsupported(loc, 'Recursive call to ' + own + ' requires decreases');
            // A call only relies on the contract, which says nothing about the fields that a throw leaves.
            if (fn.recursive && throws.has(fn.name))
              throw new Unsupported(
                loc,
                `${own} calls itself and can throw, which is unsupported if it changes an object`,
              );
            continue;
          }
          if (!verified.has(target)) {
            const [base, ...overrides] = target.find((callee) => callee.name === name)!.relies ?? [];
            const failed = base && holds(base) && overrides.find((other) => !holds(other));
            throw new Unsupported(
              loc,
              'Unverified callee ' +
                declaredName(name) +
                (failed ? `, because its override ${shown(failed)} is not verified` : ''),
            );
          }
          if (pass) inputs.push(proofs.get(target)!);
        }
        for (const name of fn.relies ?? []) {
          const target = functions.find((other) => other.name === name);
          if (!target) throw new Unsupported(fn.loc, 'Unverified callee ' + shown(name));
          if (fn.callFrame) {
            const frame = fn.callFrame;
            const observed = target.fieldEffects;
            if (
              fn.relies?.length !== 1 ||
              !observed ||
              !observed.reads.every((path) => frame.reads.includes(path)) ||
              !observed.writes.every((path) => frame.writes.includes(path))
            )
              throw new Unsupported(fn.loc, 'Cannot confirm the field effects of ' + shown(name));
          } else if (!fn.recursive && target.unlisted) throw new Unsupported(fn.loc, target.unlisted);
          if (throws.has(name))
            throw new Unsupported(
              fn.loc,
              `${shown(name)} can throw, so no call can rely on the contract of ${declaredName(fn.name)}, which a subclass overrides`,
            );
        }
      }
      const goals = new Map<string, ProofGoal[]>();
      const versions = (name: string) => {
        const other = wider?.get(members.find((fn) => fn.name === name)!)?.();
        return other?.map(([, version]) => version);
      };
      const first = new Map<Fn, ProofDiagnostic>();
      const limitable = !members.some((fn) => fn.lemma || fn.spec);
      const each = async (widened: Proof['widened']): Promise<ProofDiagnostic | undefined> => {
        for (const fn of members) {
          // The callers of an expanded function run its body, but a callback is never run there.
          if (fn.trusted || (fn.expanded && !fn.growthObligation && !fn.callbackObligations)) continue;
          let items: ProofGoal[] | undefined;
          const diagnostic = await either(() => prove(fn, (items = evidence && [])), fn.body);
          // An integer that can leave the safe range is a float64. Its callers use that version too. A recorded
          // proof must keep the original lowering. The limit of a length comes first, because it can keep the integer.
          const wide =
            diagnostic &&
            (diagnostic.obligation ?? diagnostic.kind) === 'overflow' &&
            !tape &&
            !certify &&
            !widened.has(fn.name) &&
            !(limitable && !limits && readsLength) &&
            wider?.get(fn)?.();
          if (wide) {
            first.set(fn, diagnostic);
            widened.set(
              fn.name,
              wide.map(([, version]) => version),
            );
            widen(wide);
            const [problem] = [
              ...validate(
                wide.map(([version]) => version),
                functions,
              ).values(),
            ];
            if (problem) return { ...problem, kind: 'other' };
            goals.clear();
            return each(widened);
          }
          if (first.has(fn) && diagnostic?.kind === 'inconclusive') {
            // The answer about integers says more, but its context is gone.
            simplify = undefined;
            return first.get(fn);
          }
          if (diagnostic) return diagnostic;
          if (items) goals.set(fn.name, items);
        }
      };
      // The first check knows no limit of a length, so the limit can only add proofs. The callers of a function that
      // needs it need it too.
      const names = members.map((fn) => fn.name);
      const needs = members.some((fn) => [...calls.get(fn)!.keys()].some((name) => limited.has(name)));
      const check = async (widened: Proof['widened'] = new Map()) => {
        const start = tape?.recording.steps.length ?? 0;
        limits = needs || (limitable && tape?.nextLimited) ? new Set([...limited, ...names]) : undefined;
        if (tape) tape.limited = !!limits;
        readsLength = false;
        const answer = await each(widened);
        if (tape?.replay || needs || !answer || !readsLength || !limitable) return answer;
        const guesses = () => {
          const all: Expr[] = [];
          for (const fn of members) forEachLoop(fn.body, (loop) => all.push(...(loop.candidates ?? [])));
          return all;
        };
        const again = async (known?: Set<string>) => {
          for (const guess of guesses()) dropped.delete(guess);
          limits = known;
          try {
            return await each(widened);
          } catch (error) {
            if (!(error instanceof Unsupported)) throw error;
            return { ...error.loc, message: inconclusive(), kind: 'inconclusive' as const };
          }
        };
        const known = new Set([...limited, ...names]);
        const { size } = widened;
        // Discard the failed attempt. Replay reconstructs only the successful proof.
        if (tape) {
          tape.recording.steps.length = start;
          tape.limited = true;
        }
        const second = await again(known);
        // The float64 form alone can be enough. Then an assertion can still call the function.
        if (!second && widened.size > size) {
          const kept = guesses().filter((guess) => !dropped.has(guess));
          const proved = [...goals];
          if (!(await again())) return;
          limits = known;
          for (const guess of guesses()) dropped.add(guess);
          for (const guess of kept) dropped.delete(guess);
          for (const [name, items] of proved) goals.set(name, items);
          return;
        }
        if ((answer.obligation ?? answer.kind) === 'too-long' || second?.kind !== 'inconclusive') return second;
        // The context of the first answer is gone.
        simplify = undefined;
        return answer;
      };
      simplify = undefined;
      // An unsupported guard has no proof to cache or replay. Check its own
      // clauses in isolation, without ever admitting it as a dependency.
      const guard = members.find((fn) => fn.unprovedPredicate);
      if (guard?.unprovedPredicate) {
        const { loc, message } = guard.unprovedPredicate;
        if (
          members.length !== 1 ||
          guard.expanded ||
          tape ||
          !guard.ensures.some((post) => !post.refinement && !post.message)
        )
          throw new Unsupported(loc, message);
        const problem = await check();
        if (problem) report.diagnostics.push(await simplest(problem));
        else report.diagnostics.push({ ...loc, message: 'The written postconditions hold. ' + message });
        continue;
      }
      const { diagnostic, proof } = pass
        ? await pass.prove(members, inputs, check, versions)
        : { diagnostic: await check(), proof: undefined };
      const needed = proof ? (proof.limited ??= !!limits) : !!limits;
      // A reused proof can be one of another version.
      for (const fn of members) if (proof?.widened.has(fn.name)) widen(wider?.get(fn)?.() ?? []);
      if (diagnostic) {
        report.diagnostics.push(await simplest(diagnostic));
        continue;
      }
      // Publish nothing from a failed group, even if earlier members passed.
      if (proof) proofs.set(members, proof);
      verified.add(members);
      if (needed) for (const name of names) limited.add(name);
      for (const [name, items] of goals) evidence!.set(name, items);
      report.verified.push(...members.filter((fn) => !fn.trusted && !fn.expanded && !fn.linked).map((fn) => fn.name));
    } catch (error) {
      if (!(error instanceof Unsupported)) throw error;
      report.diagnostics.push({ ...error.loc, message: error.message });
    } finally {
      visible?.forEach(({ name }) => {
        if (!deferred!.has(name)) onProgress!(name, verified.has(members) ? 'verified' : 'failed');
      });
    }
  }
  // The report has the method, and not each contract that it keeps.
  const broken = functions.flatMap(({ name, overrides }) =>
    overrides && !report.verified.includes(name) ? overrides : [],
  );
  const kept = new Set(functions.flatMap(({ name, overrides }) => (overrides ? name : [])));
  report.verified = report.verified.filter((name) => !kept.has(name) && !broken.includes(name));
  deferred?.forEach((name) => onProgress!(name, report.verified.includes(name) ? 'verified' : 'failed'));
  if (review) {
    const raises = mayThrow(functions.filter((fn) => !fn.trusted));
    const reported = new Set(report.verified);
    for (const fn of functions) {
      if (fn.trusted || fn.linked) continue;
      // Projected methods can encode writes as synthetic return values.
      // An alternative body would have to throw on the same inputs.
      const covered =
        !fn.relies &&
        !fn.overrides &&
        (!options.methodNames || !declaredName(fn.name).includes('$') || !!review.staticMethods?.has(fn));
      limits = limited.has(fn.name) ? limited : undefined;
      const check = async (variant: Fn, uniqueness = false) => {
        try {
          simplify = undefined;
          const failure = await either(
            async () => (await execute(variant, options, false, undefined, undefined, uniqueness)).diagnostic,
          );
          return failure && uniqueness ? await simplest(failure) : failure;
        } catch (error) {
          if (!(error instanceof Unsupported)) throw error;
          return { ...error.loc, message: error.message };
        }
      };
      const replacements = covered && !raises.has(fn.name) && !report.diagnostics.length;
      if (!replacements && !reported.has(fn.name)) continue;
      review.onProgress?.(fn.name, 'reviewing');
      if (replacements) review.cases.push(...(await reviewFunction(fn, check)));
      if (reported.has(fn.name)) {
        const { strength, cases } = await contractStrength(
          fn,
          review.summarize(fn),
          covered,
          check,
          review.changes,
          raises.has(fn.name),
        );
        review.strength.push(strength);
        review.cases.push(...cases);
      }
      review.onProgress?.(fn.name, 'reviewed');
    }
  }
  return report;
}
