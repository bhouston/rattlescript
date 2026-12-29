import { Z3_decl_kind as Op, type Expr, type Bool } from 'z3-solver';
import {
  fitsCoefficient,
  fitsConjunction,
  pivotMagnitude,
  strictOffset,
  validWitnessTerm,
} from './verified-certificates.js';

// A row denotes sum(coeff_i * x_i) + constant >= 0. Z3 AST IDs
// identify variables within the live input DAG. -1 denotes the constant.
type Row = Map<number, bigint>;
const constant = -1;

// Check a Farkas witness against the original rows, independently of
// elimination. A nonnegative sum of true rows cannot be a negative constant.
export function checkWitness(rows: Row[], weights: bigint[]): boolean {
  if (rows.length !== weights.length) return false;
  // Keep an explicit constant so a missing offset cannot pass vacuously.
  const sum: Row = new Map([[constant, 0n]]);
  for (const [i, row] of rows.entries()) {
    const weight = weights[i];
    if (typeof weight !== 'bigint' || weight < 0n) return false;
    for (const [key, value] of row) sum.set(key, (sum.get(key) ?? 0n) + value * weight);
  }
  for (const [key, value] of sum) if (!validWitnessTerm(value, key)) return false;
  return true;
}

class Uncertified extends Error {}

const coefficientLimit = 1n << 4096n;
function setCoefficient(row: Row, key: number, value: bigint) {
  if (!fitsCoefficient(value, coefficientLimit)) throw new Uncertified();
  if (value) row.set(key, value);
  else row.delete(key);
}

function combine(a: Row, b: Row, scaleA = 1n, scaleB = 1n): Row {
  const result: Row = new Map();
  for (const key of new Set([...a.keys(), ...b.keys()])) {
    const value = (a.get(key) ?? 0n) * scaleA + (b.get(key) ?? 0n) * scaleB;
    setCoefficient(result, key, value);
  }
  return result;
}

// Divide a row by the common divisor of its variables and round the constant
// down. Every key stands for an integer, so the row stays true.
function tighten(row: Row): Row {
  let divisor = 0n;
  for (const [key, value] of row) {
    if (key === constant) continue;
    let rest = value;
    while (rest) [divisor, rest] = [rest, divisor % rest];
  }
  if (divisor < 0n) divisor = -divisor;
  if (divisor < 2n) return row;
  const result: Row = new Map();
  for (const [key, value] of row) {
    if (key !== constant && value % divisor !== 0n) throw new Uncertified();
    // JavaScript rounds a quotient toward zero. Round the constant down.
    setCoefficient(result, key, value / divisor - (key === constant && value % divisor < 0n ? 1n : 0n));
  }
  return result;
}

/** One derived inequality. `rows` index the inequalities of the branch followed by the earlier steps. */
export type DerivationStep =
  | {
      /** Add two inequalities with nonnegative decimal scales, then divide by the common divisor and round down. */
      rule: 'combine';
      /** The two inequalities. */
      rows: [number, number];
      /** The scale of each, as a decimal string. */
      scales: [string, string];
    }
  | {
      /** Multiply two inequalities. A product of two nonnegative integers is nonnegative. */
      rule: 'multiply';
      /** The two inequalities. */
      rows: [number, number];
    };

const natural = (value: unknown) =>
  typeof value === 'string' && value.length <= 1234 && /^(0|[1-9]\d*)$/.test(value) ? BigInt(value) : undefined;

// Replay a derivation and accept it only if its last inequality is a negative
// constant. Each step reads true inequalities and adds one that follows from them.
export function checkDerivation(rows: Row[], steps: unknown, multiply: (a: Row, b: Row) => Row): boolean {
  if (!Array.isArray(steps) || !steps.length || steps.length > 10000) return false;
  const all = [...rows];
  try {
    for (const step of steps as unknown[]) {
      if (!step || typeof step !== 'object' || !('rule' in step) || !('rows' in step)) return false;
      if (!Array.isArray(step.rows) || step.rows.length !== 2) return false;
      const [a, b] = step.rows.map((i: unknown) =>
        typeof i === 'number' && Number.isInteger(i) && i >= 0 && i < all.length ? all[i] : undefined,
      );
      if (!a || !b) return false;
      if (step.rule === 'multiply') all.push(multiply(a, b));
      else if (step.rule === 'combine' && 'scales' in step && Array.isArray(step.scales) && step.scales.length === 2) {
        const [scaleA, scaleB] = step.scales.map(natural);
        if (scaleA === undefined || scaleB === undefined) return false;
        all.push(tighten(combine(a, b, scaleA, scaleB)));
      } else return false;
    }
  } catch (error) {
    if (error instanceof Uncertified) return false;
    throw error;
  }
  const last = all[all.length - 1];
  return last.size === 1 && (last.get(constant) ?? 0n) < 0n;
}

// Elimination as in `refute`, with each sum tightened, over the rows and those
// of their products that add no new key. Finds a derivation or gives up.
function derive(rows: Row[], spend: () => void, multiply: (a: Row, b: Row) => Row): DerivationStep[] | undefined {
  const all = [...rows];
  const steps: DerivationStep[] = [];
  const add = (step: DerivationStep, row: Row) => {
    steps.push(step);
    return { row, index: all.push(row) - 1 };
  };
  let pool = rows.map((row, index) => {
    const tight = tighten(row);
    return tight === row ? { row, index } : add({ rule: 'combine', rows: [index, index], scales: ['1', '0'] }, tight);
  });
  const known = new Set(rows.flatMap((row) => [...row.keys()]));
  for (let i = 0; i < rows.length && rows.length <= 32; i++)
    for (let j = i; j < rows.length; j++) {
      let row: Row;
      try {
        row = multiply(rows[i], rows[j]);
      } catch (error) {
        if (error instanceof Uncertified) continue;
        throw error;
      }
      if ([...row.keys()].every((key) => key === constant || known.has(key)))
        pool.push(add({ rule: 'multiply', rows: [i, j] }, row));
    }
  while (pool.length) {
    const pivot = pool[0].row;
    const variable = [...pivot.keys()].find((key) => key !== constant);
    if (variable === undefined) {
      const { index } = pool.shift()!;
      if ((pivot.get(constant) ?? 0n) >= 0n) continue;
      // Keep the steps that the contradiction uses, and put it last.
      const used = new Set([index]);
      for (let i = steps.length; i-- > 0;)
        if (used.has(rows.length + i)) for (const row of steps[i].rows) used.add(row);
      const order = [...used].filter((i) => i >= rows.length).toSorted((a, b) => a - b);
      const place = new Map(order.map((from, to) => [from, rows.length + to]));
      const result = order.map((i): DerivationStep => {
        const step = steps[i - rows.length];
        const [a, b] = step.rows.map((row) => place.get(row) ?? row);
        return { ...step, rows: [a, b] };
      });
      if (!result.length) result.push({ rule: 'combine', rows: [index, index], scales: ['1', '0'] });
      if (checkDerivation(rows, result, multiply)) return result;
      throw new Uncertified();
    }
    const coefficient = (item: (typeof pool)[number]) => item.row.get(variable) ?? 0n;
    const next = pool.filter((item) => coefficient(item) === 0n);
    const negative = pool.filter((item) => coefficient(item) < 0n);
    for (const a of pool.filter((item) => coefficient(item) > 0n)) {
      for (const b of negative) {
        spend();
        const scaleA = pivotMagnitude(coefficient(b));
        const scaleB = pivotMagnitude(coefficient(a));
        next.push(
          add(
            { rule: 'combine', rows: [a.index, b.index], scales: [String(scaleA), String(scaleB)] },
            tighten(combine(a.row, b.row, scaleA, scaleB)),
          ),
        );
      }
    }
    pool = next;
  }
}

// Bounded Fourier-Motzkin elimination finds candidate weights. Incomplete
// over integers (e.g. 2*x = 1), so absence of a witness must fail closed.
function refute(rows: Row[], spend: () => void): string[] | undefined {
  let pool = rows.map((row, i) => ({ row, weights: new Map([[i, 1n]]) }));
  while (pool.length) {
    const pivot = pool[0].row;
    const variable = [...pivot.keys()].find((key) => key !== constant);
    if (variable === undefined) {
      const { weights } = pool.shift()!;
      if ((pivot.get(constant) ?? 0n) < 0n) {
        const result = rows.map((_, i) => weights.get(i) ?? 0n);
        if (checkWitness(rows, result)) return result.map(String);
        throw new Uncertified();
      }
      continue;
    }
    const coefficient = (item: (typeof pool)[number]) => item.row.get(variable) ?? 0n;
    const next = pool.filter((item) => coefficient(item) === 0n);
    const negative = pool.filter((item) => coefficient(item) < 0n);
    for (const a of pool.filter((item) => coefficient(item) > 0n)) {
      for (const b of negative) {
        spend();
        const scaleA = pivotMagnitude(coefficient(b));
        const scaleB = pivotMagnitude(coefficient(a));
        next.push({
          row: combine(a.row, b.row, scaleA, scaleB),
          weights: combine(a.weights, b.weights, scaleA, scaleB),
        });
      }
    }
    pool = next;
  }
}

// Translate the original query, never a solver-simplified formula. Each
// disjunct is a conjunction of rows and needs its own contradiction.
type Cases = Row[][];
function compare(a: Row, b: Row, op: Op, neg: boolean): Cases {
  // Integer strictness: a > b iff a - b - 1 >= 0.
  const ge = combine(a, b, 1n, -1n),
    le = combine(b, a, 1n, -1n);
  // Each freshly combined row is consumed once.
  const strict = (row: Row) => {
    setCoefficient(row, constant, strictOffset(row.get(constant) ?? 0n));
    return row;
  };
  switch (op) {
    case Op.Z3_OP_GE:
      return [[neg ? strict(le) : ge]];
    case Op.Z3_OP_GT:
      return [[neg ? le : strict(ge)]];
    case Op.Z3_OP_LE:
      return [[neg ? strict(ge) : le]];
    case Op.Z3_OP_LT:
      return [[neg ? ge : strict(le)]];
    case Op.Z3_OP_EQ:
    case Op.Z3_OP_DISTINCT:
      return (op === Op.Z3_OP_EQ) !== neg ? [[ge, le]] : [[strict(ge)], [strict(le)]];
    default:
      throw new Uncertified();
  }
}

type Multiply = (a: Row, b: Row) => Row;
const floatComparisons = new Map([
  [Op.Z3_OP_FPA_GE, Op.Z3_OP_GE],
  [Op.Z3_OP_FPA_GT, Op.Z3_OP_GT],
  [Op.Z3_OP_FPA_LE, Op.Z3_OP_LE],
  [Op.Z3_OP_FPA_LT, Op.Z3_OP_LT],
  [Op.Z3_OP_FPA_EQ, Op.Z3_OP_EQ],
]);
const comparisons = [Op.Z3_OP_GE, Op.Z3_OP_GT, Op.Z3_OP_LE, Op.Z3_OP_LT, Op.Z3_OP_EQ, Op.Z3_OP_DISTINCT];
// An integer term that the checker does not read. It stands for one unknown integer wherever it occurs.
const opaque = [Op.Z3_OP_UNINTERPRETED, Op.Z3_OP_SELECT, Op.Z3_OP_REM];
// A branch with a false constant row cannot hold, and a true constant row says nothing.
const fixed = (row: Row) => [...row.keys()].every((key) => key === constant);
const prune = (branches: Cases): Cases =>
  branches
    .filter((rows) => !rows.some((row) => fixed(row) && (row.get(constant) ?? 0n) < 0n))
    .map((rows) => rows.filter((row) => !fixed(row)));

function translate<T>(
  formulas: Bool[],
  finish: (branches: Cases, spend: () => void, multiply: Multiply) => T,
): T | undefined {
  let budget = 10000;
  function spend() {
    if (--budget < 0) throw new Uncertified();
  }
  function and(left: Cases, right: Cases): Cases {
    const result: Cases = [];
    for (const a of left)
      for (const b of right) {
        spend();
        if (!fitsConjunction(a.length, b.length)) throw new Uncertified();
        result.push([...a, ...b]);
      }
    return result;
  }
  const choices = new Map<number, Expr>();
  // A key below -1 is a product of keys, the length of a string, or the quotient
  // or remainder of a division. Each name has one key. `facts` and `definitions`
  // hold what the checker knows of these keys by their definition alone.
  const names = new Map<string, number>();
  const factors = new Map<number, number[]>();
  const facts: Row[] = [];
  const definitions: Cases[] = [];
  function named(name: string, define: (key: number) => Row[]): number {
    let key = names.get(name);
    if (key === undefined) {
      key = -2 - names.size;
      names.set(name, key);
      facts.push(...define(key));
    }
    return key;
  }
  function product(a: number, b: number): number {
    if (a === constant) return b;
    if (b === constant) return a;
    const parts = [...(factors.get(a) ?? [a]), ...(factors.get(b) ?? [b])].toSorted((x, y) => x - y);
    if (parts.length > 4) throw new Uncertified();
    // A product whose sorted factors pair up is a square, so it is not negative.
    const square = parts.every((part, i) => part === parts[i ^ 1]);
    const key = named('*' + parts.join(), (made) => (square ? [new Map([[made, 1n]])] : []));
    factors.set(key, parts);
    return key;
  }
  // The exact product of two polynomials.
  function multiply(a: Row, b: Row): Row {
    const result: Row = new Map();
    for (const [keyA, valueA] of a)
      for (const [keyB, valueB] of b) {
        spend();
        const key = product(keyA, keyB);
        setCoefficient(result, key, (result.get(key) ?? 0n) + valueA * valueB);
      }
    return result;
  }
  // The length of a string is not negative, and that of a concatenation is the sum of the lengths of its parts.
  function length(e: Expr, depth: number): Row {
    spend();
    if (depth > 128 || !e.ctx.isApp(e)) throw new Uncertified();
    if (e.decl().kind() !== Op.Z3_OP_SEQ_CONCAT)
      return new Map([[named('#' + e.id(), (key) => [new Map([[key, 1n]])]), 1n]]);
    return e.children().reduce((sum: Row, part) => combine(sum, length(part as Expr, depth + 1)), new Map());
  }
  function linear(e: Expr, depth: number): Row {
    spend();
    if (depth > 128 || !e.ctx.isInt(e) || !e.ctx.isApp(e)) throw new Uncertified();
    if (e.ctx.isIntVal(e)) return new Map([[constant, e.value()]]);
    const op = e.decl().kind();
    if (op === Op.Z3_OP_UNINTERPRETED && !e.numArgs()) return new Map([[e.id(), 1n]]);
    if (op === Op.Z3_OP_ITE) {
      // A test that no case satisfies selects the other arm.
      if (!cases(e.arg(0), false, depth + 1).length) return linear(e.arg(2), depth + 1);
      if (!cases(e.arg(0), true, depth + 1).length) return linear(e.arg(1), depth + 1);
      choices.set(e.id(), e);
      return new Map([[e.id(), 1n]]);
    }
    if (op === Op.Z3_OP_UMINUS) return combine(new Map(), linear(e.arg(0), depth + 1), 1n, -1n);
    const args = () => e.children().map((child) => linear(child as Expr, depth + 1));
    if ((op === Op.Z3_OP_ADD || op === Op.Z3_OP_SUB || op === Op.Z3_OP_MUL) && e.numArgs() >= 2) {
      const [first, ...rest] = args();
      return rest.reduce(
        (a, b) => (op === Op.Z3_OP_MUL ? multiply(a, b) : combine(a, b, 1n, op === Op.Z3_OP_ADD ? 1n : -1n)),
        first,
      );
    }
    if (op === Op.Z3_OP_SEQ_LENGTH) return length(e.arg(0), depth + 1);
    if ((op === Op.Z3_OP_IDIV || op === Op.Z3_OP_MOD) && e.numArgs() === 2) {
      const [dividend, divisor] = args();
      const name = e.arg(0).id() + '/' + e.arg(1).id();
      const quotient = named('q' + name, () => []);
      const remainder = named('r' + name, (key) => {
        // For a divisor other than zero, Z3 defines dividend = divisor * quotient + remainder and
        // 0 <= remainder < |divisor|. For zero it defines nothing. A constant divisor leaves one case.
        const rest: Row = new Map([[key, 1n]]);
        const split = combine(combine(dividend, multiply(divisor, new Map([[quotient, 1n]])), 1n, -1n), rest, 1n, -1n);
        const exact = [split, combine(new Map(), split, 1n, -1n), rest];
        const below = (sign: bigint) => {
          const size = combine(new Map([[constant, -1n]]), divisor, 1n, sign);
          return [size, combine(size, rest, 1n, -1n), ...exact];
        };
        definitions.push(prune([below(1n), below(-1n), [divisor, combine(new Map(), divisor, 1n, -1n)]]));
        return [];
      });
      return new Map([[op === Op.Z3_OP_IDIV ? quotient : remainder, 1n]]);
    }
    if (opaque.includes(op)) return new Map([[e.id(), 1n]]);
    throw new Uncertified();
  }
  // Each IEEE format has a finite total order once NaN is excluded
  // and the zeros are identified. Assign symmetric integer ranks about
  // zero, with infinities at the ends. NaN can have rank zero because
  // each ordered comparison also requires both NaN flags to be false.
  // Structural equality (Object.is) remains a separate opaque predicate.
  function floating(e: Expr, depth: number): { rank: Row; nan: Row } {
    spend();
    if (depth > 128 || !e.ctx.isApp(e)) throw new Uncertified();
    const op = e.decl().kind();
    if (op === Op.Z3_OP_FPA_PLUS_ZERO || op === Op.Z3_OP_FPA_MINUS_ZERO) return { rank: new Map(), nan: new Map() };
    if (op === Op.Z3_OP_FPA_NEG) {
      const { rank, nan } = floating(e.arg(0), depth + 1);
      return { rank: combine(new Map(), rank, 1n, -1n), nan };
    }
    const square = op === Op.Z3_OP_FPA_MUL && e.arg(1).eqIdentity(e.arg(2));
    const absolute = op === Op.Z3_OP_FPA_ABS;
    const input = square || absolute ? floating(e.arg(square ? 1 : 0), depth + 1) : undefined;
    const key = named('rank:' + e.id(), (made) => {
      if (!input) return [];
      const rank: Row = new Map([[made, 1n]]);
      return absolute ? [rank, combine(rank, input.rank), combine(rank, input.rank, 1n, -1n)] : [rank];
    });
    // abs and squaring preserve NaN. A square can underflow to zero
    // or overflow to infinity, so it gets only a weak sign bound.
    const nan = input?.nan ?? new Map([[named('nan:' + e.id(), () => []), 1n]]);
    return { rank: new Map([[key, 1n]]), nan };
  }
  // Only use array indices from outside binders. The checker finds the
  // same terms during replay. No instantiation comes from the proof file.
  let indices: Expr[] | undefined;
  function readIndices(): Expr[] {
    if (indices) return indices;
    const found = new Map<number, Expr>();
    const seen = new Set<number>();
    const pending: Expr[] = [...formulas];
    while (pending.length && found.size < 4) {
      spend();
      const term = pending.pop()!;
      if (!term.ctx.isApp(term) || seen.has(term.id())) continue;
      seen.add(term.id());
      if (term.decl().kind() === Op.Z3_OP_SELECT && term.numArgs() === 2 && term.ctx.isInt(term.arg(1))) {
        const index = term.arg(1);
        found.set(index.id(), index);
      }
      if (pending.length + term.numArgs() > budget) throw new Uncertified();
      pending.push(...term.children());
    }
    indices = [...found.values()];
    return indices;
  }
  // Only quantified array reads are in the supported fragment. Do not
  // mistake a variable under another binder for this one.
  function boundRead(body: Expr): boolean {
    const pending = [body];
    while (pending.length) {
      spend();
      const term = pending.pop()!;
      if (!term.ctx.isApp(term)) continue;
      if (term.decl().kind() === Op.Z3_OP_SELECT && term.numArgs() === 2 && term.ctx.isVar(term.arg(1))) return true;
      if (pending.length + term.numArgs() > budget) throw new Uncertified();
      pending.push(...term.children());
    }
    return false;
  }
  // Keep substituted terms alive while their AST IDs identify row keys.
  const instances: Expr[] = [];
  function cases(e: Expr, neg = false, depth = 0): Cases {
    spend();
    if (depth > 128) throw new Uncertified();
    if (e.ctx.isQuantifier(e)) {
      // A positive universal implies every instance. Negation reverses
      // that implication. Before the first read, try index zero so that
      // even a contradictory prefix must pass the checks on the body.
      if (neg || !e.is_forall() || e.num_vars() !== 1 || !e.ctx.isIntSort(e.var_sort(0))) throw new Uncertified();
      let result: Cases = [[]];
      const terms = readIndices();
      if (!boundRead(e.body())) throw new Uncertified();
      for (const index of terms.length ? terms : [e.ctx.Int.val(0)]) {
        if (instances.length >= 32) throw new Uncertified();
        const instance = e.ctx.substituteVars(e.body(), index);
        instances.push(instance);
        result = and(result, cases(instance, false, depth + 1));
      }
      return result;
    }
    if (!e.ctx.isApp(e)) throw new Uncertified();
    const op = e.decl().kind();
    if (op === Op.Z3_OP_TRUE || op === Op.Z3_OP_FALSE) return (op === Op.Z3_OP_TRUE) !== neg ? [[]] : [];
    if (op === Op.Z3_OP_NOT) return cases(e.arg(0), !neg, depth + 1);
    if (op === Op.Z3_OP_AND || op === Op.Z3_OP_OR || op === Op.Z3_OP_IMPLIES) {
      const conjunction = (op === Op.Z3_OP_AND) !== neg;
      let result: Cases = conjunction ? [[]] : [];
      for (const [i, child] of e.children().entries()) {
        const part = cases(child, neg !== (op === Op.Z3_OP_IMPLIES && i === 0), depth + 1);
        result = conjunction ? and(result, part) : [...result, ...part];
      }
      return result;
    }
    if (op === Op.Z3_OP_FPA_IS_NAN)
      return prune(compare(floating(e.arg(0), depth + 1).nan, new Map(), Op.Z3_OP_GT, neg));
    const order = floatComparisons.get(op);
    if (order !== undefined || op === Op.Z3_OP_FPA_IS_ZERO) {
      const a = floating(e.arg(0), depth + 1);
      const b = order === undefined ? { rank: new Map(), nan: new Map() } : floating(e.arg(1), depth + 1);
      const left = prune(compare(a.nan, new Map(), Op.Z3_OP_LE, neg));
      const right = prune(compare(b.nan, new Map(), Op.Z3_OP_LE, neg));
      const test = prune(compare(a.rank, b.rank, order ?? Op.Z3_OP_EQ, neg));
      return neg ? [...left, ...right, ...test] : and(and(left, right), test);
    }
    if (e.numArgs() === 2 && e.ctx.isInt(e.arg(0)) && comparisons.includes(op))
      return prune(compare(linear(e.arg(0), 0), linear(e.arg(1), 0), op, neg));
    if (e.numArgs() === 2 && e.ctx.isBool(e.arg(0)) && (op === Op.Z3_OP_EQ || op === Op.Z3_OP_XOR)) {
      const same = (op === Op.Z3_OP_XOR) === neg;
      const side = (i: number, not: boolean) => cases(e.arg(i), not, depth + 1);
      return [...and(side(0, false), side(1, !same)), ...and(side(0, true), side(1, same))];
    }
    if (op === Op.Z3_OP_ITE) {
      const arm = (not: boolean) => and(cases(e.arg(0), not, depth + 1), cases(e.arg(not ? 2 : 1), neg, depth + 1));
      return [...arm(false), ...arm(true)];
    }
    // Any other formula is one unknown truth value wherever it occurs: 1 where it holds and 0 where it does not.
    return [
      [
        neg
          ? new Map([[e.id(), -1n]])
          : new Map([
              [e.id(), 1n],
              [constant, -1n],
            ]),
      ],
    ];
  }
  try {
    let branches: Cases = [[]];
    for (const formula of formulas) branches = and(branches, cases(formula));
    // Constrain each conditional result to its selected arm. Processing an
    // arm may append more conditional expressions to the same map.
    for (const [id, choice] of choices) {
      const arm = (neg: boolean) =>
        and(
          cases(choice.arg(0), neg),
          compare(new Map([[id, 1n]]), linear(choice.arg(neg ? 2 : 1), 0), Op.Z3_OP_EQ, false),
        );
      branches = and(branches, [...arm(false), ...arm(true)]);
    }
    branches = and(branches, [facts]);
    for (const definition of definitions) branches = and(branches, definition);
    return finish(branches, spend, multiply);
  } catch (error) {
    if (error instanceof Uncertified) return;
    throw error;
  }
}

// Weights where plain elimination finds them, and a derivation for every branch where it does not.
function generate(
  formulas: Bool[],
):
  | { rule: 'linear-combination'; weights: string[][] }
  | { rule: 'derivation'; derivations: DerivationStep[][] }
  | undefined {
  const weights = translate(formulas, (branches, spend) =>
    branches.map((rows) => {
      const found = refute(rows, spend);
      if (!found) throw new Uncertified();
      return found;
    }),
  );
  if (weights) return { rule: 'linear-combination', weights };
  const derivations = translate(formulas, (branches, spend, multiply) =>
    branches.map((rows) => {
      const steps = derive(rows, spend, multiply);
      if (!steps) throw new Uncertified();
      return steps;
    }),
  );
  if (derivations) return { rule: 'derivation', derivations };
}

export function certifyUnsat(formulas: Bool[]): boolean {
  return generate(formulas) !== undefined;
}

/** Identity and original symbolic inputs of one proof obligation. */
export interface LinearProofGoal {
  /** This group relies on runtime length limits and checks for a normal return. */
  limited?: true;
  /** Resolved path of the lowered function. */
  file: string;
  /** Lowered function identifier. */
  name: string;
  /** One-based goal index within the function. */
  goal: number;
  /** Unsimplified assumptions followed by the query, as SMT expressions. */
  formulas: string[];
}
/** Feasibility is checked by Z3. Each branch supplies exact decimal weights or the steps of a derivation. */
export type LinearProofStep = LinearProofGoal &
  (
    | {
        /** Require a satisfiable entry domain. */
        rule: 'feasibility';
      }
    | {
        /** Derive a contradiction by adding weighted inequalities. */
        rule: 'linear-combination';
        /** One vector of nonnegative integers per reconstructed branch. */
        weights: string[][];
      }
    | {
        /** Derive a contradiction in steps that add, round and multiply inequalities. */
        rule: 'derivation';
        /** The steps of each reconstructed branch. The last one gives a negative constant. */
        derivations: DerivationStep[][];
      }
  );
/** A JSON-serializable recording for replay against current sources. */
export interface LinearProof {
  /** Identifies the recording format and proof calculus. */
  format: 'verifyscript-linear-v1';
  /** Every obligation in verification order. */
  steps: LinearProofStep[];
}

// The recording never supplies a row, a branch count or a premise to the
// verifier. Rebuild all of them from the unsimplified symbolic query.
export class ProofTape {
  private cursor = 0;
  limited = false;
  get nextLimited() {
    return this.replay?.steps[this.cursor]?.limited === true;
  }
  readonly recording: LinearProof = { format: 'verifyscript-linear-v1', steps: [] };
  constructor(readonly replay?: LinearProof) {}
  get remaining() {
    return (this.replay?.steps.length ?? 0) - this.cursor;
  }

  step(file: string, name: string, goal: number, formulas: Bool[], feasible: boolean): string | undefined {
    const expected: LinearProofGoal = { file, name, goal, formulas: formulas.map((f) => f.sexpr()) };
    if (this.limited) expected.limited = true;
    if (!this.replay) {
      if (feasible) this.recording.steps.push({ ...expected, rule: 'feasibility' });
      else {
        const certificate = generate(formulas);
        if (!certificate) return 'Unsupported linear proof step or certificate search limit';
        this.recording.steps.push({ ...expected, ...certificate });
      }
      return;
    }
    const step = this.replay.steps[this.cursor++];
    if (!step) return 'Missing proof step';
    if (feasible ? step.rule !== 'feasibility' : step.rule !== 'linear-combination' && step.rule !== 'derivation')
      return 'Unsupported or unexpected proof step';
    if (
      step.limited !== expected.limited ||
      step.file !== file ||
      step.name !== name ||
      step.goal !== goal ||
      !Array.isArray(step.formulas) ||
      step.formulas.length !== expected.formulas.length ||
      expected.formulas.some((s, i) => step.formulas[i] !== s)
    )
      return 'Stale proof step (goal or premises changed)';
    if (step.rule === 'feasibility') return; // The engine still checks satisfiability.
    const valid = translate(formulas, (branches, _, multiply) => {
      if (step.rule === 'derivation')
        return (
          Array.isArray(step.derivations) &&
          branches.length === step.derivations.length &&
          branches.every((rows, i) => checkDerivation(rows, step.derivations[i], multiply))
        );
      if (!Array.isArray(step.weights) || branches.length !== step.weights.length) return false;
      return branches.every((rows, i) => {
        const weights = step.weights[i];
        if (!Array.isArray(weights) || weights.length !== rows.length) return false;
        const parsed: bigint[] = [];
        for (const weight of weights) {
          if (typeof weight !== 'string' || weight.length > 1234 || !/^(0|[1-9]\d*)$/.test(weight)) return false;
          parsed.push(BigInt(weight));
        }
        return checkWitness(rows, parsed);
      });
    });
    if (valid === undefined) return 'Unsupported linear proof step or translation limit';
    if (!valid) return step.rule === 'derivation' ? 'Invalid proof derivation' : 'Invalid linear proof weights';
  }
}
