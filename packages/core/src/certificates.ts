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

function translate<T>(formulas: Bool[], finish: (branches: Cases, spend: () => void) => T): T | undefined {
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
  function linear(e: Expr, depth: number): Row {
    spend();
    if (depth > 128 || !e.ctx.isInt(e) || !e.ctx.isApp(e)) throw new Uncertified();
    if (e.ctx.isIntVal(e)) return new Map([[constant, e.value()]]);
    const op = e.decl().kind();
    if (op === Op.Z3_OP_UNINTERPRETED && !e.numArgs()) return new Map([[e.id(), 1n]]);
    if (op === Op.Z3_OP_ITE) {
      choices.set(e.id(), e);
      return new Map([[e.id(), 1n]]);
    }
    if (op === Op.Z3_OP_UMINUS) return combine(new Map(), linear(e.arg(0), depth + 1), 1n, -1n);
    if (e.numArgs() !== 2) throw new Uncertified();
    const a = linear(e.arg(0), depth + 1),
      b = linear(e.arg(1), depth + 1);
    if (op === Op.Z3_OP_ADD) return combine(a, b);
    if (op === Op.Z3_OP_SUB) return combine(a, b, 1n, -1n);
    if (op === Op.Z3_OP_MUL) {
      if (a.size === 1 && a.has(constant)) return combine(b, new Map(), a.get(constant));
      if (b.size === 1 && b.has(constant)) return combine(a, new Map(), b.get(constant));
    }
    throw new Uncertified();
  }
  function cases(e: Expr, neg = false, depth = 0): Cases {
    spend();
    if (depth > 128 || !e.ctx.isApp(e)) throw new Uncertified();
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
    // Whether two references are equal adds no row. A formula that is false without this fact is false with it.
    if (e.numArgs() !== 2 || !e.ctx.isInt(e.arg(0))) return [[]];
    return compare(linear(e.arg(0), 0), linear(e.arg(1), 0), op, neg);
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
    return finish(branches, spend);
  } catch (error) {
    if (error instanceof Uncertified) return;
    throw error;
  }
}

function generate(formulas: Bool[]) {
  return translate(formulas, (branches, spend) =>
    branches.map((rows) => {
      const weights = refute(rows, spend);
      if (!weights) throw new Uncertified();
      return weights;
    }),
  );
}

export function certifyUnsat(formulas: Bool[]): boolean {
  return generate(formulas) !== undefined;
}

/** Identity and original symbolic inputs of one proof obligation. */
export interface LinearProofGoal {
  /** Resolved path of the lowered function. */
  file: string;
  /** Lowered function identifier. */
  name: string;
  /** One-based goal index within the function. */
  goal: number;
  /** Unsimplified assumptions followed by the query, as SMT expressions. */
  formulas: string[];
}
/** Feasibility is checked by Z3. Each linear branch supplies exact decimal weights. */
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
  );
/** A JSON-serializable recording for replay against current sources. */
export interface LinearProof {
  /** Identifies the recording format and proof calculus. */
  format: 'rattlescript-linear-v1';
  /** Every obligation in verification order. */
  steps: LinearProofStep[];
}

// The recording never supplies a row, a branch count or a premise to the
// verifier. Rebuild all of them from the unsimplified symbolic query.
export class ProofTape {
  private cursor = 0;
  readonly recording: LinearProof = { format: 'rattlescript-linear-v1', steps: [] };
  constructor(readonly replay?: LinearProof) {}
  get remaining() {
    return (this.replay?.steps.length ?? 0) - this.cursor;
  }

  step(file: string, name: string, goal: number, formulas: Bool[], feasible: boolean): string | undefined {
    const expected: LinearProofGoal = { file, name, goal, formulas: formulas.map((f) => f.sexpr()) };
    if (!this.replay) {
      if (feasible) this.recording.steps.push({ ...expected, rule: 'feasibility' });
      else {
        const weights = generate(formulas);
        if (!weights) return 'Unsupported linear proof step or certificate search limit';
        this.recording.steps.push({ ...expected, rule: 'linear-combination', weights });
      }
      return;
    }
    const step = this.replay.steps[this.cursor++];
    if (!step) return 'Missing proof step';
    if (step.rule !== (feasible ? 'feasibility' : 'linear-combination')) return 'Unsupported or unexpected proof step';
    if (
      step.file !== file ||
      step.name !== name ||
      step.goal !== goal ||
      !Array.isArray(step.formulas) ||
      step.formulas.length !== expected.formulas.length ||
      expected.formulas.some((s, i) => step.formulas[i] !== s)
    )
      return 'Stale proof step (goal or premises changed)';
    if (step.rule === 'feasibility') return; // The engine still checks satisfiability.
    const valid = translate(formulas, (branches) => {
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
    if (!valid) return 'Invalid linear proof weights';
  }
}
