import {
  arrayName,
  isArray,
  isGeneric,
  isNullable,
  sortParts,
  type Expr,
  type Fn,
  type ProofDiagnostic,
  type Scalar,
} from './ir.js';

/** One candidate replacement considered by {@link reviewContracts}. */
export interface ReviewCase {
  /** Source file containing the reviewed function. */
  file: string;
  /** Function under review. */
  name: string;
  /** Candidate expression used instead of the original return value. */
  replacement: string;
  /** An allowed expression can differ while satisfying the contract. An equivalent one always agrees. A rejected one violates the contract. Inconclusive means the check could not decide. */
  status: 'allowed' | 'rejected' | 'equivalent' | 'inconclusive';
  /** Explanation of a rejected or inconclusive result. */
  reason?: string;
  /** Model showing how an allowed replacement differs from the implementation. */
  counterexample?: Record<string, string>;
  /** True when the difference may depend on an abstract solver state. */
  abstract?: boolean;
}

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
  check: (variant: Fn) => Promise<ProofDiagnostic | undefined>,
): Promise<ReviewCase[]> {
  if (
    fn.fields ||
    fn.arrayResult ||
    fn.recordResult ||
    fn.void ||
    fn.spec ||
    fn.lemma ||
    !fn.ensures.length ||
    fn.decreases
  )
    return [];
  const results: ReviewCase[] = [];
  for (const [replacement, expr] of candidates(fn)) {
    const base = { file: fn.loc.file, name: fn.name, replacement };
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
