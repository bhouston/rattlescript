import {
  arrayName,
  children,
  elementName,
  isArray,
  isGeneric,
  isNullable,
  mapChildren,
  sortParts,
  sourceNames,
  withIndexes,
  type Expr,
  type Fn,
  type Location,
  type ProofDiagnostic,
  type Scalar,
  type Stmt,
} from './ir.js';

export interface NumericAssumptions {
  /** Effective numeric policy for this function. */
  numericMode: 'mixed' | 'float64' | 'safe-integer';
  /** Interpretation of an unqualified number in this function. */
  defaultNumber: 'float64' | 'safe-integer';
}

/** Source clauses for a successful check. Counts are independent of solver queries and return paths. */
export interface ContractSummary extends Location, NumericAssumptions {
  /** Display name, qualified for isolated methods. */
  name: string;
  /** Explicit requires clauses, excluding parameter refinements. */
  preconditions: number;
  /** Explicit ensures clauses, including literal true. */
  postconditions: number;
  /** How many postconditions consist of literal true. */
  trivialPostconditions: number;
  /** Return type predicates checked separately from explicit clauses. */
  returnRefinements: number;
  /** Applicable built-in obligations passed. */
  safetyChecksPassed: true;
  /** Whether the strict policy applies to this declaration. */
  requiresPostcondition: boolean;
}

/** One candidate replacement considered by {@link reviewContracts}. */
export interface ReviewCase {
  /** Source file containing the reviewed function. */
  file: string;
  /** Function under review. */
  name: string;
  /** Candidate expression used instead of the original return value, or the change of the body if there is a `line`. */
  replacement: string;
  /** Line of the changed expression, if the candidate is the body with one small change. */
  line?: number;
  /** An allowed expression can differ while satisfying the contract. An equivalent one always agrees. A rejected one violates the contract. Inconclusive means the check could not decide. */
  status: 'allowed' | 'rejected' | 'equivalent' | 'inconclusive';
  /** Explanation of a rejected or inconclusive result. */
  reason?: string;
  /** Model showing how an allowed replacement differs from the implementation. */
  counterexample?: Record<string, string>;
  /** True when the difference may depend on an abstract solver state. */
  abstract?: boolean;
}

/** Whether the contract of a verified function determines its result. See {@link reviewContracts}. */
export interface ContractStrength {
  /** Source file containing the function. */
  file: string;
  /** Name of the function, as in `verified`. */
  name: string;
  /**
   * With `exact`, the contract allows at most one result for each permitted input. With `loose`, it allows two for some
   * input. `none` means that no `@ensures` says anything. Inconclusive means that the solver could not decide, and
   * unsupported that the review does not cover the function.
   */
  status: 'none' | 'loose' | 'exact' | 'inconclusive' | 'unsupported';
  /** An `@ensures` clause has the form `result === E`, where `E` matches the returned expression. */
  restated: boolean;
  /** Number of preconditions. An exact contract can still permit very few inputs. */
  preconditions: number;
  /** One input for which the contract allows two results. */
  witness?: {
    /** Value of each input, formatted as a string. */
    input: Record<string, string>;
    /** Two different results that the contract allows for this input. */
    results: [string, string];
    /** True when the values may depend on an abstract solver state. */
    abstract?: boolean;
  };
  /** Explanation of an inconclusive result. */
  reason?: string;
  /** Outcomes of the changes of the body, if any were tried. */
  changes?: Record<ReviewCase['status'], number>;
}

/** What a review adds to a report, and whether to try changes of the bodies. */
export interface Review {
  cases: ReviewCase[];
  strength: ContractStrength[];
  changes?: boolean;
}

/**
 * Proves a variant, or returns the failure. With `uniqueness`, the preconditions are clauses about any result. One for
 * which a clause has no value, such as an integer that overflows in it, could never verify, so the check leaves it out.
 * It also looks for simple values in a counterexample.
 */
type Check = (variant: Fn, uniqueness?: boolean) => Promise<ProofDiagnostic | undefined>;

const hasScalarResult = (fn: Fn) =>
  !fn.fields && !fn.arrayResult && !fn.recordResult && !fn.void && !fn.spec && !fn.lemma && !fn.decreases;

function* candidates(fn: Fn): Generator<[string, Expr]> {
  const { loc } = fn;
  const { base, ...nil } = sortParts(fn.sort);
  const sort = base as Scalar;
  const any = fn.sort === 'unknown';
  const convert = (operand: Expr): Expr =>
    isNullable(fn.sort) || fn.sort === 'unknown' ? { kind: 'convert', target: fn.sort, operand, loc } : operand;
  if (nil.null || any) yield ['null', convert({ kind: 'literal', loc, value: null })];
  if (nil.undefined || any) yield ['undefined', convert({ kind: 'literal', loc, value: undefined })];
  const floating = sort === 'float64' || sort === 'float32';
  const values =
    isGeneric(sort) || any
      ? []
      : sort === 'boolean'
        ? [false, true]
        : sort === 'bigint'
          ? [0n, 1n]
          : sort === 'string'
            ? ['', 'a']
            : [0, 1];
  for (const value of values) {
    const shown = typeof value === 'string' ? JSON.stringify(value) : String(value) + (sort === 'bigint' ? 'n' : '');
    yield [shown, convert({ kind: 'literal', loc, value, floating })];
  }
  for (const { name, sort: input } of fn.params) {
    if (input === fn.sort) yield [name, { kind: 'var', loc, name }];
    else if (input === sort) yield [name, convert({ kind: 'var', loc, name })];
    // The arrays of an array of records have one length.
    const first = fn.params.find((p) => arrayName(p.name) === arrayName(name))!.name === name;
    if (sort === 'number' && isArray(input) && first)
      yield [arrayName(name) + '.length', convert({ kind: 'length', loc, name })];
  }
}

// Recheck each alternative independently. Never use the changed function as
// a premise for a caller, or a loop's abstract exit state as a concrete input.
export async function reviewFunction(
  fn: Fn,
  check: Check,
  replacements: Iterable<[string, Expr, number?]> = candidates(fn),
): Promise<ReviewCase[]> {
  if (!hasScalarResult(fn) || !fn.ensures.length) return [];
  const results: ReviewCase[] = [];
  for (const [replacement, expr, line] of replacements) {
    const base = { file: fn.loc.file, name: fn.name, replacement, ...(line && { line }) };
    const failure = await check({ ...fn, body: [{ kind: 'return', loc: fn.loc, expr }] });
    if (failure) {
      results.push({ ...base, status: failure.counterexample ? 'rejected' : 'inconclusive', reason: failure.message });
      continue;
    }

    // Exclude replacements already equal to the original result. Use a
    // private binding so it cannot capture any source parameter.
    const result = '#original';
    const loc = fn.loc;
    const { base: sort } = sortParts(fn.sort);
    const op = isGeneric(sort) || sort === 'unknown' || sort?.startsWith('float') ? 'is' : '===';
    const equal: Expr = { kind: 'binary', loc, op, left: { kind: 'var', name: result, loc }, right: expr };
    const difference = await check({ ...fn, ensures: [{ result, expr: equal }] });
    if (!difference) results.push({ ...base, status: 'equivalent' });
    else if (difference.counterexample && difference.kind === 'postcondition') {
      const { counterexample, abstract } = difference;
      results.push({ ...base, status: 'allowed', counterexample, abstract });
    } else results.push({ ...base, status: 'inconclusive', reason: difference.message });
  }
  return results;
}

const maxChanges = 20;

/**
 * Report whether the contract determines the result, whatever the body does. `covered` is false for a function whose
 * outcome is more than the returned value, such as one that can throw.
 */
export async function contractStrength(
  fn: Fn,
  summary: ContractSummary,
  covered: boolean,
  check: Check,
  changes = false,
): Promise<{ strength: ContractStrength; cases: ReviewCase[] }> {
  const { file, name, preconditions } = summary;
  const returned = covered && hasScalarResult(fn) ? returnedValue(fn.body) : undefined;
  const strength: ContractStrength = { file, name, status: 'none', restated: restates(fn, returned), preconditions };
  // The body of a specification is its meaning.
  if (!fn.spec && !fn.lemma && summary.postconditions === summary.trivialPostconditions) return { strength, cases: [] };
  // A contract of a function that writes also describes the state after it, which has no second value here.
  if (!covered || !hasScalarResult(fn) || fn.heap || fn.promise || fn.sort === 'object') {
    strength.status = 'unsupported';
    return { strength, cases: [] };
  }
  const { loc } = fn;
  const names = ['#first', '#second'] as const;
  const [left, right] = names.map((own): Expr => ({ kind: 'var', name: own, loc })) as [Expr, Expr];
  const compare = (op: string): Expr => ({ kind: 'binary', op, left, right, loc });
  const { base } = sortParts(fn.sort);
  // Two NaNs are the same result, and so are both zeros.
  const plain = base !== 'unknown' && !isGeneric(base) && !base?.startsWith('float');
  const equal: Expr = plain
    ? compare('===')
    : { kind: 'binary', op: '||', left: compare('is'), right: compare('==='), loc };
  const failure = await check(
    {
      ...fn,
      params: [...fn.params, ...names.map((own) => ({ name: own, sort: fn.sort }))],
      requires: [
        ...fn.requires,
        ...names.flatMap((own) => fn.ensures.map(({ result, expr }) => rename(expr, result, own))),
      ],
      ensures: [{ result: '#same', expr: equal }],
      sort: 'boolean',
      body: [{ kind: 'return', loc, expr: { kind: 'literal', value: true, loc } }],
    },
    true,
  );
  if (!failure) strength.status = 'exact';
  else if (failure.counterexample && failure.kind === 'postcondition') {
    const { '#first': first, '#second': second, $result: _, ...input } = failure.counterexample;
    strength.status = 'loose';
    strength.witness = { input, results: [first!, second!], ...(failure.abstract && { abstract: true }) };
  } else {
    strength.status = failure.kind ? 'inconclusive' : 'unsupported';
    strength.reason = failure.message;
  }
  const open = strength.status === 'loose' || strength.status === 'inconclusive';
  if (!changes || !open || !returned) return { strength, cases: [] };
  // ponytail: the first 20 changes in source order. Choose a sample if later parts of long bodies matter.
  const cases = await reviewFunction(fn, check, [...changed(returned, fn)].slice(0, maxChanges));
  strength.changes = { rejected: 0, allowed: 0, equivalent: 0, inconclusive: 0 };
  for (const { status } of cases) strength.changes[status]++;
  return { strength, cases };
}

const rename = (e: Expr, from: string, to: string): Expr =>
  e.kind === 'var' && e.name === from ? { ...e, name: to } : mapChildren(e, (child) => rename(child, from, to));

const returns = (body: Stmt[]): boolean =>
  body.some((s) => s.kind === 'return' || (s.kind === 'if' && returns(s.yes) && returns(s.else)));

/** The result of a body as one expression, if it has only constants, branches and returns. */
function returnedValue([s, ...rest]: Stmt[]): Expr | undefined {
  switch (s?.kind) {
    case 'return':
      return s.expr;
    // Nothing that the contract describes depends on an assertion.
    case 'assert':
      return returnedValue(rest);
    case 'const': {
      const body = returnedValue(rest);
      return body && { kind: 'binding', name: s.name, value: s.expr, body, loc: s.loc };
    }
    case 'if': {
      // Without a return in either branch, the rest would be there twice.
      if (!returns(s.yes) && !returns(s.else)) return;
      const yes = returnedValue([...s.yes, ...(returns(s.yes) ? [] : rest)]);
      const other = returnedValue([...s.else, ...(returns(s.else) ? [] : rest)]);
      return yes && other && { kind: 'conditional', test: s.test, yes, else: other, loc: s.loc };
    }
    default:
      return undefined;
  }
}

/** A text that is the same for two expressions that differ only in places, conversions and names of local values. */
function normalized(e: Expr): string {
  const bound = new Map<string, string>();
  const inline = (x: Expr, values: ReadonlyMap<string, Expr>): Expr => {
    if (x.kind === 'convert') return inline(x.operand, values);
    if (x.kind === 'var') return values.get(x.name) ?? x;
    if (x.kind === 'binding') return inline(x.body, new Map([...values, [x.name, inline(x.value, values)]]));
    const own =
      x.kind === 'quantifier'
        ? [x.name]
        : x.kind === 'iterate'
          ? [x.element, x.position]
          : x.kind === 'reduce'
            ? [x.acc, x.element, x.position]
            : [];
    for (const name of own) if (name && !bound.has(name)) bound.set(name, '#' + bound.size);
    return mapChildren(x, (child) => inline(child, values));
  };
  const plain = inline(e, new Map());
  const ignored = new Set(['loc', 'message', 'hint', 'floating', 'intrinsic', 'quotient', 'guard', 'refinement']);
  return JSON.stringify(plain, (key, value: unknown) => {
    if (ignored.has(key)) return;
    if (key === 'value' && (typeof value !== 'object' || value === null))
      return typeof value + ' ' + (Object.is(value, -0) ? '-0' : String(value));
    return typeof value === 'string' ? (bound.get(value) ?? value) : value;
  });
}

/** Whether a postcondition says only that the result is the returned expression. */
function restates(fn: Fn, returned: Expr | undefined): boolean {
  if (!returned) return false;
  const text = normalized(returned);
  const isResult = (e: Expr, name: string): boolean =>
    e.kind === 'convert' ? isResult(e.operand, name) : e.kind === 'var' && e.name === name;
  const says = (e: Expr, name: string): boolean => {
    if (e.kind !== 'binary') return false;
    if (e.op === '&&') return says(e.left, name) || says(e.right, name);
    if (e.op !== '===' && e.op !== 'is') return false;
    return (
      (isResult(e.left, name) && normalized(e.right) === text) ||
      (isResult(e.right, name) && normalized(e.left) === text)
    );
  };
  return fn.ensures.some((post) => !post.refinement && says(post.expr, post.result));
}

const nameOf = (text: string) => withIndexes(sourceNames(text));

/** The source of an expression for a message, where `…` stands for what has no short form. */
function sourceOf(e: Expr, inside = false): string {
  const group = (text: string) => (inside ? `(${text})` : text);
  // oxlint-disable-next-line typescript/switch-exhaustiveness-check -- the other kinds have no short form
  switch (e.kind) {
    case 'convert':
      return sourceOf(e.operand, inside);
    case 'symbol':
      return e.binding;
    case 'literal':
      if (typeof e.value === 'string') return JSON.stringify(e.value);
      return (Object.is(e.value, -0) ? '-0' : String(e.value)) + (typeof e.value === 'bigint' ? 'n' : '');
    case 'var':
      return nameOf(e.name);
    case 'length':
      return nameOf(arrayName(e.name)) + '.length';
    case 'index':
      return elementName(nameOf(e.name), sourceOf(e.index));
    case 'unary':
      return e.op + sourceOf(e.operand, true);
    case 'binary':
      return group(`${sourceOf(e.left, true)} ${e.op} ${sourceOf(e.right, true)}`);
    case 'conditional': {
      const [test, yes, other] = [e.test, e.yes, e.else].map((x) => sourceOf(x, x.kind === 'conditional'));
      return group(`${test} ? ${yes} : ${other}`);
    }
    case 'binding':
      return sourceOf(e.body, inside);
    case 'math':
      return `${isNumberMethod(e.method) ? 'Number' : 'Math'}.${e.method}(${e.args.map((x) => sourceOf(x)).join(', ')})`;
    case 'call':
      return `${e.name.split(' ')[0]}(${e.args.map((x) => sourceOf(x)).join(', ')})`;
    default:
      return '…';
  }
}
const isNumberMethod = (method: string) => method.startsWith('is');

const swaps: Record<string, string> = {
  '<': '<=',
  '<=': '<',
  '>': '>=',
  '>=': '>',
  '===': '!==',
  '!==': '===',
  '+': '-',
  '-': '+',
};

const isText = (e: Expr) => e.kind === 'literal' && typeof e.value === 'string';

/** Other expressions in place of this one. */
function* replaced(e: Expr, text: boolean): Generator<Expr> {
  // Strings have no `-`.
  const joins = (x: Expr): boolean =>
    x.kind === 'binary' && x.op === '+' && (text || [x.left, x.right].some((y) => isText(y) || joins(y)));
  if (e.kind === 'binary' && Object.hasOwn(swaps, e.op) && !joins(e)) yield { ...e, op: swaps[e.op]! };
  if (e.kind === 'literal' && typeof e.value === 'bigint') yield { ...e, value: e.value + 1n };
  if (e.kind === 'literal' && typeof e.value === 'number' && Number.isSafeInteger(e.value + 1))
    yield { ...e, value: e.value + 1 };
  if (e.kind === 'conditional') {
    yield { ...e, yes: e.else, else: e.yes };
    yield e.yes;
    yield e.else;
  }
}

/** The returned expression with one small change in each. */
function* changed(whole: Expr, fn: Fn): Generator<[string, Expr, number]> {
  const text = sortParts(fn.sort).base === 'string';
  function* within(e: Expr): Generator<[Expr, Expr, Expr]> {
    for (const other of replaced(e, text)) yield [other, e, other];
    for (const [i, child] of children(e).entries())
      for (const [version, from, to] of within(child)) {
        let at = 0;
        yield [mapChildren(e, (x) => (at++ === i ? version : x)), from, to];
      }
  }
  for (const [version, from, to] of within(whole))
    yield [`${sourceOf(from)} → ${sourceOf(to)}`, version, from.loc.line];
  const used = new Set<string>();
  const visit = (e: Expr) => {
    if (e.kind === 'var') used.add(e.name);
    children(e).forEach(visit);
  };
  visit(whole);
  const params = fn.params.filter((p) => used.has(p.name) && !isArray(p.sort));
  for (const [i, a] of params.entries())
    for (const b of params.slice(i + 1)) {
      if (a.sort !== b.sort || a.refinement !== b.refinement) continue;
      const other = rename(rename(rename(whole, a.name, '#swap'), b.name, a.name), '#swap', b.name);
      yield [`${nameOf(a.name)} ⇄ ${nameOf(b.name)}`, other, whole.loc.line];
    }
}
