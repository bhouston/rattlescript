import {
  Z3_decl_kind as Op,
  type Arith,
  type Bool,
  type Context,
  type Expr as Z3Expr,
  type IntNum,
  type Model,
  type SMTArray,
} from 'z3-solver';
import { safe } from './terms.js';

// A rule for all elements of an array of 11 digits is 11 facts about integers. Z3 has to find these while it decides sums
// and remainders of the elements, and then a small change decides whether it ends. The rules here write the facts out,
// and settle each comparison that the ranges of the integers already decide.

/** The smallest and the largest value, if they are known. */
type Range = readonly [min: bigint | undefined, max: bigint | undefined];
type Facts = Map<number, { term: Arith; range: Range }>;

/** An array with more elements keeps its rules. */
const maxLength = 64n;
/** Larger queries keep their form. */
const maxTerms = 20_000;
/** A length can follow from another fact, and a fact from a length. */
const maxRounds = 6;
class TooLarge extends Error {}

const unknown: Range = [undefined, undefined];
const larger = (a: bigint, b: bigint) => (a > b ? a : b);
const smaller = (a: bigint, b: bigint) => (a < b ? a : b);
const meet = (a: Range, b: Range): Range => [
  a[0] === undefined ? b[0] : b[0] === undefined ? a[0] : larger(a[0], b[0]),
  a[1] === undefined ? b[1] : b[1] === undefined ? a[1] : smaller(a[1], b[1]),
];
const hull = (a: Range, b: Range): Range => [
  a[0] === undefined || b[0] === undefined ? undefined : smaller(a[0], b[0]),
  a[1] === undefined || b[1] === undefined ? undefined : larger(a[1], b[1]),
];
const plus = (a: Range, b: Range): Range => [
  a[0] === undefined || b[0] === undefined ? undefined : a[0] + b[0],
  a[1] === undefined || b[1] === undefined ? undefined : a[1] + b[1],
];
const minus = ([min, max]: Range): Range => [
  max === undefined ? undefined : -max,
  min === undefined ? undefined : -min,
];
function times(a: Range, b: Range): Range {
  const [[p, q], [r, s]] = [a, b];
  if (p === undefined || q === undefined || r === undefined || s === undefined)
    return p !== undefined && r !== undefined && p >= 0n && r >= 0n ? [p * r, undefined] : unknown;
  const corners = [p * r, p * s, q * r, q * s];
  return [corners.reduce(smaller), corners.reduce(larger)];
}

type Comparison = '<=' | '>=' | '<' | '>' | '=';
const comparisons = new Map<Op, Comparison>([
  [Op.Z3_OP_LE, '<='],
  [Op.Z3_OP_GE, '>='],
  [Op.Z3_OP_LT, '<'],
  [Op.Z3_OP_GT, '>'],
  [Op.Z3_OP_EQ, '='],
]);
const opposite = { '<=': '>', '>=': '<', '<': '>=', '>': '<=' } as const;
const mirrored = { '<=': '>=', '>=': '<=', '<': '>', '>': '<', '=': '=' } as const;

const kindOf = (t: Z3Expr): Op | undefined => (t.ctx.isApp(t) ? t.decl().kind() : undefined);
const literal = (t: Z3Expr): bigint | undefined => (t.ctx.isIntVal(t) ? (t as IntNum).value() : undefined);

/** The values of x where a comparison with a value in the range holds. */
function allowed(op: Comparison, [min, max]: Range): Range {
  const next = (n: bigint | undefined, by: bigint) => (n === undefined ? undefined : n + by);
  if (op === '=') return [min, max];
  if (op === '<=' || op === '<') return [undefined, op === '<' ? next(max, -1n) : max];
  return [op === '>' ? next(min, 1n) : min, undefined];
}

/** The answer of a comparison for all values in two ranges. */
function decided(op: Comparison, a: Range, b: Range): boolean | undefined {
  if (op === '>' || op === '>=') return decided(mirrored[op], b, a);
  const below = (x: Range, y: Range, strict: boolean) =>
    x[1] !== undefined && y[0] !== undefined && (strict ? x[1] < y[0] : x[1] <= y[0]);
  if (op === '=') {
    if (below(a, b, true) || below(b, a, true)) return false;
    return below(a, b, false) && below(b, a, false) ? true : undefined;
  }
  if (below(a, b, op === '<')) return true;
  return below(b, a, op === '<=') ? false : undefined;
}

/** Whether a formula has a rule for all elements, and whether it has a constant length. */
export type Shape = { formula: Bool; rule: boolean; length: boolean };
const shapeOf = (formula: Bool): Shape => {
  const text = formula.sexpr();
  return {
    formula,
    rule: text.includes('(forall '),
    length: /\(= (?:[^\s()]+|\(str\.len [^\s()]+\)) \d+\)/.test(text),
  };
};

/**
 * Whether both occur. The walk over all terms is only worth it then. `seen` keeps what is known of the facts that each
 * query of a function has.
 */
export function hasKnownLength(formulas: Bool[], seen = new Map<number, Shape>()): boolean {
  const shapes = formulas.map((formula) => {
    const shape = seen.get(formula.id()) ?? shapeOf(formula);
    seen.set(formula.id(), shape);
    return shape;
  });
  return shapes.some(({ rule }) => rule) && shapes.some(({ length }) => length);
}

/** What `for all i, a <= i && i < b implies ...` says for each i, if a and b are known. */
function instances(t: Z3Expr, rangeOf: (t: Z3Expr) => Range): Bool | undefined {
  const { ctx } = t;
  if (!ctx.isQuantifier(t) || !t.is_forall() || t.num_vars() !== 1) return;
  const body = t.body();
  if (kindOf(body) !== Op.Z3_OP_IMPLIES) return;
  const guard = body.arg(0);
  if (kindOf(guard) !== Op.Z3_OP_AND || guard.numArgs() !== 2) return;
  const [low, high] = [guard.arg(0), guard.arg(1)];
  if (kindOf(low) !== Op.Z3_OP_GE || kindOf(high) !== Op.Z3_OP_LT) return;
  if (!ctx.isVar(low.arg(0)) || !ctx.isVar(high.arg(0)) || ctx.isVar(low.arg(1)) || ctx.isVar(high.arg(1))) return;
  const [[from, least], [to, most]] = [rangeOf(low.arg(1)), rangeOf(high.arg(1))];
  if (from === undefined || from !== least || to === undefined || to !== most || to - from > maxLength) return;
  const parts: Bool[] = [];
  for (let i = from; i < to; i++) parts.push(ctx.substituteVars(body.arg(1), ctx.Int.val(i)) as Bool);
  return parts.length ? ctx.And(...parts) : ctx.Bool.val(true);
}

/** Change each term from the leaves up. A quantifier stays as it is unless the rule replaces it. */
function change(all: Bool[], rule: (t: Z3Expr, visit: (t: Z3Expr) => Z3Expr) => Z3Expr | undefined): Bool[] {
  const done = new Map<number, Z3Expr>();
  const visit = (t: Z3Expr): Z3Expr => {
    const { ctx } = t;
    const known = done.get(t.id());
    if (known) return known;
    if (done.size > maxTerms) throw new TooLarge();
    let result = rule(t, visit);
    if (!result) {
      const pairs = (ctx.isApp(t) ? t.children() : []).flatMap((child): [Z3Expr, Z3Expr][] => {
        const next = visit(child);
        return next.eqIdentity(child) ? [] : [[child, next]];
      });
      result = pairs.length ? ctx.substitute(t, ...pairs) : t;
    }
    done.set(t.id(), result);
    return result;
  };
  return all.map((formula) => visit(formula) as Bool);
}

export interface Written {
  formulas: Bool[];
  /** The elements that have a name in the formulas. The engine takes 0 for an element that is not a safe integer. */
  elements: [element: Arith, name: Arith][];
}

/**
 * The formulas with the rule of each array of a known length written out. Without such an array there is nothing to gain.
 * An element with an unknown position keeps its form, so the names can allow more. Then only a proof counts.
 */
export function writtenOut(ctx: Context, formulas: Bool[]): Written | undefined {
  const names = new Map<number, { element: Arith; name: Arith }>();
  let facts: Facts = new Map();
  let ranges = new Map<number, Range>();
  let found = false;
  const truth = (value: boolean) => ctx.Bool.val(value);
  const int = (value: bigint) => ctx.Int.val(value);

  /** Whether the range of a term is only known from facts about it. */
  const isLeaf = (t: Z3Expr) => {
    const kind = kindOf(t);
    return (
      kind === Op.Z3_OP_SEQ_LENGTH || kind === Op.Z3_OP_SELECT || (kind === Op.Z3_OP_UNINTERPRETED && !t.numArgs())
    );
  };

  function rangeOf(t: Z3Expr): Range {
    const known = ranges.get(t.id());
    if (known) return known;
    const value = literal(t);
    const all = () => (t.children() as Arith[]).map(rangeOf);
    let range = unknown;
    if (value !== undefined) range = [value, value];
    else
      switch (kindOf(t)) {
        case Op.Z3_OP_ADD:
          range = all().reduce(plus);
          break;
        case Op.Z3_OP_SUB:
          range = all().reduce((a, b) => plus(a, minus(b)));
          break;
        case Op.Z3_OP_UMINUS:
          range = minus(rangeOf(t.arg(0)));
          break;
        case Op.Z3_OP_MUL:
          range = all().reduce(times);
          break;
        case Op.Z3_OP_MOD: {
          const by = literal(t.arg(1));
          if (by === undefined || by <= 0n) break;
          const of = rangeOf(t.arg(0));
          range = decided('>=', of, [0n, 0n]) && decided('<', of, [by, by]) ? of : [0n, by - 1n];
          break;
        }
        case Op.Z3_OP_ITE: {
          const test = truthOf(t.arg(0));
          range = test === undefined ? hull(rangeOf(t.arg(1)), rangeOf(t.arg(2))) : rangeOf(t.arg(test ? 1 : 2));
          break;
        }
        default:
          range = facts.get(t.id())?.range ?? unknown;
      }
    ranges.set(t.id(), range);
    return range;
  }

  /** The answer of a comparison, or of comparisons, from the ranges. */
  function truthOf(t: Z3Expr): boolean | undefined {
    if (ctx.isTrue(t)) return true;
    if (ctx.isFalse(t)) return false;
    const kind = kindOf(t);
    if (kind === Op.Z3_OP_NOT) {
      const inner = truthOf(t.arg(0));
      return inner === undefined ? undefined : !inner;
    }
    if (kind === Op.Z3_OP_AND || kind === Op.Z3_OP_OR) {
      const settles = kind === Op.Z3_OP_OR;
      const parts = t.children().map(truthOf);
      if (parts.includes(settles)) return settles;
      return parts.includes(undefined) ? undefined : !settles;
    }
    if (kind === Op.Z3_OP_DISTINCT && t.numArgs() === 2 && ctx.isInt(t.arg(0))) {
      const same = decided('=', rangeOf(t.arg(0)), rangeOf(t.arg(1)));
      return same === undefined ? undefined : !same;
    }
    const op = kind === undefined ? undefined : comparisons.get(kind);
    return op && ctx.isInt(t.arg(0)) ? decided(op, rangeOf(t.arg(0)), rangeOf(t.arg(1))) : undefined;
  }

  /** What a formula says about the terms without a range of their own. */
  function factsOf(t: Z3Expr, holds = true): Facts {
    const result: Facts = new Map();
    const add = (term: Arith, range: Range) => {
      if (range[0] === undefined && range[1] === undefined) return;
      const other = result.get(term.id());
      result.set(term.id(), { term, range: other ? meet(other.range, range) : range });
    };
    const kind = kindOf(t);
    if (kind === Op.Z3_OP_NOT) return factsOf(t.arg(0), !holds);
    if (kind === Op.Z3_OP_AND || kind === Op.Z3_OP_OR) {
      if ((kind === Op.Z3_OP_AND) === holds) {
        for (const part of t.children()) for (const { term, range } of factsOf(part, holds).values()) add(term, range);
        return result;
      }
      // One of these holds, so only what all of them say is known.
      const [first, ...rest] = t.children().flatMap((part) => (truthOf(part) === !holds ? [] : [factsOf(part, holds)]));
      for (const [id, { term, range }] of first ?? []) {
        const others = rest.map((each) => each.get(id)?.range ?? unknown);
        add(term, others.reduce(hull, range));
      }
      return result;
    }
    const op = kind === undefined ? undefined : comparisons.get(kind);
    if (!op || !ctx.isInt(t.arg(0)) || (op === '=' && !holds)) return result;
    const real = holds || op === '=' ? op : opposite[op];
    const [a, b] = [t.arg(0) as Arith, t.arg(1) as Arith];
    if (isLeaf(a)) add(a, allowed(real, rangeOf(b)));
    if (isLeaf(b)) add(b, allowed(mirrored[real], rangeOf(a)));
    return result;
  }

  function learn(all: Bool[]) {
    const next: Facts = new Map();
    for (const formula of all)
      for (const [id, { term, range }] of factsOf(formula)) {
        const other = next.get(id);
        next.set(id, { term, range: other ? meet(other.range, range) : range });
      }
    facts = next;
    ranges = new Map();
  }

  function eachElement(t: Z3Expr): Bool | undefined {
    const parts = instances(t, rangeOf);
    if (parts) found = true;
    return parts;
  }

  const nameOf = (element: Arith): Arith => {
    const known = names.get(element.id());
    if (known) return known.name;
    const name = ctx.Int.const('#element' + names.size);
    names.set(element.id(), { element, name });
    return name;
  };

  /** The name of an element, or a choice between the names if only the range of its position is known. */
  function named(t: Z3Expr, visit: (t: Z3Expr) => Z3Expr): Arith | undefined {
    if (kindOf(t) !== Op.Z3_OP_ITE || !ctx.isInt(t) || literal(t.arg(2)) !== 0n) return;
    const element = t.arg(1) as Arith;
    if (kindOf(element) !== Op.Z3_OP_SELECT || !t.arg(0).eqIdentity(safe(element))) return;
    const [array, position] = (element as Z3Expr).children() as [SMTArray, Arith];
    const [first, last] = rangeOf(position);
    if (first === undefined || last === undefined || last < first || last - first > maxLength) return;
    const at = (i: bigint) => nameOf(array.select(int(i)) as Arith);
    let value = at(last);
    const index = first === last ? position : (visit(position) as Arith);
    for (let i = last - 1n; i >= first; i--) value = ctx.If(index.eq(int(i)), at(i), value) as Arith;
    return value;
  }

  /** The terms of a sum with their factors, where a remainder by the same number counts as what it is of. */
  function congruent(t: Z3Expr, by: bigint, factor: bigint, sum: Map<number, { term: Arith; factor: bigint }>): bigint {
    const value = literal(t);
    if (value !== undefined) return value * factor;
    const kind = kindOf(t);
    if (kind === Op.Z3_OP_ADD) return t.children().reduce((n, part) => n + congruent(part, by, factor, sum), 0n);
    if (kind === Op.Z3_OP_UMINUS) return congruent(t.arg(0), by, -factor, sum);
    if (kind === Op.Z3_OP_SUB)
      return t.children().reduce((n, part, i) => n + congruent(part, by, i ? -factor : factor, sum), 0n);
    if (kind === Op.Z3_OP_MOD && literal(t.arg(1)) === by) return congruent(t.arg(0), by, factor, sum);
    if (kind === Op.Z3_OP_MUL && t.numArgs() === 2) {
      const k = [0, 1].find((i) => literal(t.arg(i)) !== undefined);
      if (k !== undefined) return congruent(t.arg(1 - k), by, factor * literal(t.arg(k))!, sum);
    }
    const other = sum.get(t.id());
    sum.set(t.id(), { term: t as Arith, factor: (other?.factor ?? 0n) + factor });
    return 0n;
  }

  /** The remainder of a sum without remainders by the same number in it, and with factors below that number. */
  function remainder(t: Z3Expr): Arith | undefined {
    const by = literal(t.arg(1));
    if (by === undefined || by <= 0n) return;
    const sum = new Map<number, { term: Arith; factor: bigint }>();
    const rest = (n: bigint) => ((n % by) + by) % by;
    const constant = rest(congruent(t.arg(0), by, 1n, sum));
    const parts = [...sum.values()].flatMap(({ term, factor }) => {
      const k = rest(factor);
      return k === 0n ? [] : [k === 1n ? term : (int(k).mul(term) as Arith)];
    });
    if (constant || !parts.length) parts.push(int(constant));
    const value = parts.length > 1 ? (ctx.Sum(parts[0]!, ...parts.slice(1)) as Arith) : parts[0]!;
    return literal(value) === undefined ? value.mod(int(by)) : value;
  }

  function simpler(t: Z3Expr, visit: (t: Z3Expr) => Z3Expr): Z3Expr | undefined {
    if (!ctx.isApp(t) || !t.numArgs()) return;
    const kind = kindOf(t);
    if (ctx.isBool(t)) {
      const answer = truthOf(t);
      if (answer !== undefined) return truth(answer);
      const parts = () => t.children().map((part) => visit(part) as Bool);
      if (kind === Op.Z3_OP_NOT) {
        const [part] = parts();
        return ctx.isTrue(part!) || ctx.isFalse(part!) ? truth(ctx.isFalse(part!)) : part!.not();
      }
      if (kind === Op.Z3_OP_AND || kind === Op.Z3_OP_OR) {
        const settles = kind === Op.Z3_OP_OR;
        const isAnswer = (part: Bool, value: boolean) => (value ? ctx.isTrue(part) : ctx.isFalse(part));
        const rest = parts().filter((part) => !isAnswer(part, !settles));
        if (rest.some((part) => isAnswer(part, settles))) return truth(settles);
        if (rest.length < 2) return rest[0] ?? truth(!settles);
        return settles ? ctx.Or(...rest) : ctx.And(...rest);
      }
      if (kind === Op.Z3_OP_IMPLIES) {
        const [test, then] = parts() as [Bool, Bool];
        if (ctx.isTrue(test)) return then;
        return ctx.isFalse(test) || ctx.isTrue(then) ? truth(true) : test.implies(then);
      }
      return;
    }
    if (!ctx.isInt(t)) return;
    const [min, max] = rangeOf(t);
    if (min !== undefined && min === max) return int(min);
    if (kind === Op.Z3_OP_ITE) {
      const test = visit(t.arg(0));
      if (ctx.isTrue(test) || ctx.isFalse(test)) return visit(t.arg(ctx.isTrue(test) ? 1 : 2));
    }
    if (kind === Op.Z3_OP_MOD) {
      const by = literal(t.arg(1));
      const of = rangeOf(t.arg(0));
      if (by !== undefined && decided('>=', of, [0n, 0n]) && decided('<', of, [by, by])) return visit(t.arg(0));
      const inner = visit(t.arg(0)) as Arith;
      return remainder(inner.mod(t.arg(1) as Arith));
    }
  }

  const flat = (t: Bool): Bool[] => (kindOf(t) === Op.Z3_OP_AND ? (t.children() as Bool[]).flatMap(flat) : [t]);
  try {
    let current = formulas.flatMap(flat);
    let last = '';
    for (let round = 0; round < maxRounds; round++) {
      learn(current);
      const before = names.size;
      current = change(current, (t, visit) => eachElement(t) ?? named(t, visit)).flatMap(flat);
      for (const { name } of [...names.values()].slice(before)) current.push(...flat(safe(name)));
      learn(current);
      current = change(current, simpler).flatMap(flat);
      // The ranges have answered these facts too.
      for (const { term, range } of facts.values()) {
        if (range[0] !== undefined) current.push(term.ge(int(range[0])));
        if (range[1] !== undefined) current.push(term.le(int(range[1])));
      }
      current = [...new Map(current.map((formula) => [formula.id(), formula])).values()].filter((f) => !ctx.isTrue(f));
      const now = current.map((formula) => formula.id()).join();
      // A length can follow from what the first round found.
      if (now === last || (round && !found)) break;
      last = now;
    }
    return found
      ? { formulas: current, elements: [...names.values()].map((each) => [each.element, each.name]) }
      : undefined;
  } catch (error) {
    if (error instanceof TooLarge) return;
    throw error;
  }
}

/**
 * Whether the values of a model of the written form are a solution of the original formulas. This only calculates, and
 * uses none of the rules about ranges.
 */
export async function satisfies(ctx: Context, formulas: Bool[], { elements }: Written, model: Model): Promise<boolean> {
  const arrays = new Map<number, [SMTArray, SMTArray]>();
  for (const [element, name] of elements) {
    const array = (element as Z3Expr).arg(0) as SMTArray;
    const cells = arrays.get(array.id())?.[1] ?? ctx.Array.K(ctx.Int.sort(), ctx.Int.val(0));
    arrays.set(array.id(), [
      array,
      cells.store((element as Z3Expr).arg(1) as Arith, model.eval(name, true)) as SMTArray,
    ]);
  }
  const given: [Z3Expr, Z3Expr][] = [...arrays.values()].filter(([array]) => ctx.isConst(array));
  const seen = new Set<number>();
  const visit = (t: Z3Expr): void => {
    if (seen.has(t.id())) return;
    seen.add(t.id());
    if (ctx.isQuantifier(t)) return visit(t.body());
    if (!ctx.isApp(t)) return;
    if (kindOf(t) === Op.Z3_OP_UNINTERPRETED && !t.numArgs() && !arrays.has(t.id()))
      given.push([t, model.eval(t, true)]);
    t.children().forEach(visit);
  };
  formulas.forEach(visit);
  const literals = (t: Z3Expr): Range => [literal(t), literal(t)];
  try {
    const known = formulas.map((formula) => ctx.substitute(formula, ...given) as Bool);
    const [whole] = change([ctx.And(...known)], (t) => instances(t, literals));
    return ctx.isTrue(await ctx.simplify(whole!));
  } catch (error) {
    if (error instanceof TooLarge) return false;
    throw error;
  }
}
