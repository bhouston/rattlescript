import {
  arrayName,
  children,
  isArray,
  isCollection,
  mapChildren,
  sourceNames,
  statements,
  type Expr,
  type Fn,
  type Param,
  type Sort,
  type Stmt,
} from '@verifyscript/ir';
import { counterStep, linear } from './linear-invariants.js';

export type Scope = Map<string, Param['sort']>;

// Only propose facts about simple integer guards. The engine checks them
// exactly like user clauses, even if the body changes the bound or counter.
// `start` names the value of the counter before the loop, for a counter that
// `startsAtZero` does not recognize. A start past the limit runs no iteration,
// so the bounds admit it.
// Every operand of a `&&` holds in each pass. The first one with a counter or a limit that the body changes counts.
export function inferLoop(
  test: Expr,
  scope: Scope,
  body: Stmt[],
  start: string,
  startsAtZero: (index: string) => boolean,
) {
  const conjuncts = (e: Expr): Expr[] =>
    e.kind === 'binary' && e.op === '&&' ? [...conjuncts(e.left), ...conjuncts(e.right)] : [e];
  const found = conjuncts(test).flatMap((guard) => inferGuard(guard, scope, body, start, startsAtZero) ?? []);
  const changes = new Set([...statements(body)].map((s) => s.kind === 'assign' && s.name));
  const chosen =
    found.find(({ index, limit }) => changes.has(index) || (limit.kind === 'var' && changes.has(limit.name))) ??
    found[0];
  return linear(chosen, test, scope, body, start);
}

function inferGuard(guard: Expr, scope: Scope, body: Stmt[], start: string, startsAtZero: (index: string) => boolean) {
  if (guard.kind !== 'binary') return;
  if (guard.op === '>=' || (stepBack(guard.left) && (guard.op === '>' || guard.op === '!==')))
    return countdown(guard, scope, body, start);
  if (guard.op !== '<') return;
  const { right, loc } = guard;
  const offset =
    guard.left.kind === 'binary' &&
    (guard.left.op === '+' || guard.left.op === '-') &&
    guard.left.right.kind === 'literal' &&
    (typeof guard.left.right.value === 'number' || typeof guard.left.right.value === 'bigint') &&
    guard.left.right.value >= 0
      ? guard.left
      : undefined;
  const left = offset ? offset.left : guard.left;
  if (left.kind !== 'var') return;
  const sort = scope.get(left.name);
  if (sort !== 'number' && sort !== 'bigint') return;
  const text =
    right.kind === 'field' && right.field === 'length' && right.object.kind === 'var'
      ? right.object.name
      : right.kind === 'string' && right.method === 'length' && right.args[0]?.kind === 'var'
        ? right.args[0].name
        : undefined;
  if (right.kind !== 'length' && right.kind !== 'var' && right.kind !== 'literal' && !text) return;
  const bound =
    right.kind === 'literal'
      ? String(right.value) + (sort === 'bigint' ? 'n' : '')
      : right.kind === 'length'
        ? arrayName(right.name) + '.length'
        : text
          ? text + '.length'
          : right.kind === 'var'
            ? right.name
            : '';
  const zero: Expr = { kind: 'literal', value: sort === 'bigint' ? 0n : 0, loc };
  function binary(op: string, a: Expr, b: Expr): Expr {
    return { kind: 'binary', op, left: a, right: b, loc };
  }
  const literal = (x: bigint): Expr => ({ kind: 'literal', value: sort === 'bigint' ? x : Number(x), loc });
  const show = (x: bigint) => String(x) + (sort === 'bigint' ? 'n' : '');
  // The type of a counter can add an assertion after its update.
  // A final increment is a candidate, never an assumption. All writes,
  // including those hidden in nested control flow, still need induction.
  const last = body.findLast((s) => s.kind !== 'assert');
  const update = last?.kind === 'assign' && last.name === left.name ? last.expr : undefined;
  const lastStep =
    update?.kind === 'binary' &&
    update.op === '+' &&
    update.left.kind === 'var' &&
    update.left.name === left.name &&
    update.right.kind === 'literal' &&
    (typeof update.right.value === 'number' || typeof update.right.value === 'bigint') &&
    update.right.value > 0
      ? BigInt(update.right.value)
      : 1n;
  const total = counterStep(body, left.name, sort);
  const step = total && total.largest > 0n ? total.largest : lastStep;
  const other: Expr | undefined = startsAtZero(left.name) ? undefined : { kind: 'var', name: start, loc };
  const ahead = offset?.right.kind === 'literal' ? BigInt(offset.right.value!) : 0n;
  const lookahead = offset?.op === '-' ? -ahead : ahead;
  const slack = step - 1n - lookahead;
  // Subtract from the index to avoid overflowing a large bound.
  const upper = slack > 0n ? binary('-', left, literal(slack)) : left;
  let lower = binary('<=', zero, left);
  let below = binary('<=', upper, right);
  let bounds = show(0n) + ' <= ' + left.name;
  let belowText = left.name + (slack > 0n ? ' - ' + show(slack) : '') + ' <= ' + bound;
  if (other) {
    lower = binary('||', lower, binary('<', other, zero));
    bounds = '(' + bounds + ' || start < ' + show(0n) + ')';
  }
  // A limit that the body changes says nothing about the limit before the loop.
  const name = right.kind === 'var' || right.kind === 'length' ? right.name : text;
  const changes = [...statements(body)].some((s) => s.kind === 'assign' && s.name === name);
  if ((other || right.kind === 'var') && !changes) {
    below = binary('||', below, binary('===', left, other ?? zero));
    belowText = '(' + belowText + ' || ' + left.name + ' === ' + (other ? 'start' : show(0n)) + ')';
  }
  let invariant = binary('&&', lower, below);
  bounds += ' && ' + belowText;
  const guesses = other ? [binary('<=', other, left)] : [];
  if (step > 1n && total?.fixed) {
    const remainder = (e: Expr) => binary('%', e, literal(step));
    if (other) guesses.push(binary('===', remainder(left), remainder(other)));
    else {
      invariant = binary('&&', invariant, binary('===', remainder(left), zero));
      bounds += ' && ' + left.name + ' % ' + show(step) + ' === ' + show(0n);
    }
  }
  return {
    index: left.name,
    sort,
    limit: right,
    invariant,
    bounds: sourceNames(bounds),
    decreases: binary('-', right, left),
    distance: sourceNames(bound + ' - ' + left.name),
    down: undefined,
    guesses,
    start: !!other,
  };
}

/** The value before a decrement, as in `i-- > 0` and `while (i--)`. */
const stepBack = (e: Expr) =>
  e.kind === 'binary' && e.op === '+' && e.right.kind === 'literal' && e.right.value === 1 ? e.left : undefined;

// `i >= 0` with a final decrement: the visited elements are those after the index.
function countdown(guard: Extract<Expr, { kind: 'binary' }>, scope: Scope, body: Stmt[], start: string) {
  const { right, loc } = guard;
  const left = guard.op === '>=' ? guard.left : stepBack(guard.left)!;
  const last = body.findLast((s) => s.kind !== 'assert');
  if (
    left.kind !== 'var' ||
    scope.get(left.name) !== 'number' ||
    right.kind !== 'literal' ||
    right.value !== 0 ||
    last?.kind !== 'assign' ||
    last.name !== left.name ||
    last.expr.kind !== 'binary' ||
    last.expr.op !== '-' ||
    last.expr.right.kind !== 'literal' ||
    last.expr.right.value !== 1
  )
    return;
  const minus: Expr = { kind: 'unary', op: '-', operand: last.expr.right, loc };
  const name = sourceNames(left.name);
  const binary = (op: string, a: Expr, b: Expr): Expr => ({ kind: 'binary', op, left: a, right: b, loc });
  const first: Expr = { kind: 'var', name: start, loc };
  return {
    index: left.name,
    sort: 'number' as const,
    limit: right,
    down: binary('-', first, left),
    invariant: binary('||', binary('<=', minus, left), binary('===', left, first)),
    bounds: `(-1 <= ${name} || ${name} === start)`,
    decreases: left,
    distance: name,
    guesses: [binary('<=', left, first)],
    start: true,
  };
}

// Houdini-style candidate invariants for a loop without explicit ones. These
// are guesses: the engine drops each candidate it cannot prove inductive
// (refuted or inconclusive) and rechecks the survivors like user clauses. Those
// about an array that the loop fills are apart, so that they never displace others.
const maxCandidates = 24;

// Even with written loop invariants, propose bounds for values coerced to uint32.
export function unsignedStores(body: Stmt[]) {
  const unsigned = new Set<string>();
  for (const item of statements(body))
    if (
      item.kind === 'assign' &&
      item.expr.kind === 'binary' &&
      item.expr.op === '>>>' &&
      item.expr.right.kind === 'literal' &&
      item.expr.right.value === 0
    )
      unsigned.add(item.name);
  return unsigned;
}

export function guess(
  index: string,
  sort: 'number' | 'bigint',
  limit: Expr,
  scope: Scope,
  body: Stmt[],
  fn: Fn,
  // How far a countdown has gone from its start.
  down: Expr | undefined,
  // Tried after the others, so the limit never drops another guess for one of these.
  bounds: Expr[],
  // The counter as the guard compares it with a float64 limit.
  counter?: Expr,
): { guesses: Expr[]; filled: Expr[] } {
  const { loc } = limit;
  const num = (value: number, s: Sort | undefined = sort): Expr => ({
    kind: 'literal',
    value: s === 'bigint' ? BigInt(value) : value,
    loc,
  });
  const bin = (op: string, left: Expr, right: Expr): Expr => ({ kind: 'binary', op, left, right, loc });
  const ref = (name: string): Expr => ({ kind: 'var', name, loc });
  const i = ref(index);
  const modified = new Set<string>();
  const unsigned = unsignedStores(body);
  const words = new Set<string>();
  const masks = new Map<string, Set<number>>();
  const bounded: { name: string; lower?: number; upper?: number }[] = [];
  for (const item of statements(body)) {
    if (item.kind === 'assign' && item.name !== index && scope.has(item.name)) modified.add(item.name);
    if (item.kind === 'assign' && scope.get(item.name) === 'number' && isWord(item.expr)) words.add(item.name);
    if (
      item.kind === 'assign' &&
      scope.get(item.name) === 'number' &&
      item.expr.kind === 'binary' &&
      item.expr.op === '&' &&
      item.expr.right.kind === 'literal' &&
      typeof item.expr.right.value === 'number'
    ) {
      const found = masks.get(item.name) ?? new Set<number>();
      found.add(item.expr.right.value);
      masks.set(item.name, found);
    }
    if (item.kind === 'assign' && scope.get(item.name) === 'number') {
      const value = item.expr;
      if (
        value.kind === 'binary' &&
        value.op === '%' &&
        value.right.kind === 'literal' &&
        typeof value.right.value === 'number' &&
        Number.isSafeInteger(value.right.value) &&
        value.right.value > 0
      ) {
        bounded.push({ name: item.name, lower: 1 - value.right.value, upper: value.right.value - 1 });
      }
      if (value.kind === 'math' && (value.method === 'min' || value.method === 'max')) {
        for (const arg of value.args) {
          const literal = arg.kind === 'unary' && arg.op === '-' ? arg.operand : arg;
          if (literal.kind !== 'literal' || typeof literal.value !== 'number' || !Number.isSafeInteger(literal.value))
            continue;
          const bound = literal === arg ? literal.value : -literal.value;
          bounded.push(value.method === 'min' ? { name: item.name, upper: bound } : { name: item.name, lower: bound });
        }
      }
    }
  }
  const out: Expr[] = [];
  const seen = new Set<string>();
  const filled: Expr[] = [];
  const add = (e: Expr, to = out) => {
    const k = key(e);
    if (to.length >= maxCandidates || seen.has(k)) return;
    seen.add(k);
    to.push(e);
  };
  // A binary search shrinks both ends. Propose the array length as an
  // upper bound on the moving limit. Houdini checks entry and every update.
  if (sort === 'number' && limit.kind === 'var' && modified.has(limit.name) && scope.get(limit.name) === 'number')
    for (const { name, sort } of fn.params)
      if (isArray(sort) && scope.has(name)) add(bin('<=', limit, { kind: 'length', name, loc }));
  // A loop building a Map or Set may add at most one entry per step.
  // Check this candidate like any other, including on paths with two updates.
  if (fn.collectionResult && sort === 'number')
    for (const name of modified) if (isCollection(scope.get(name))) add(bin('<=', { kind: 'size', name, loc }, i));
  // The type of a variable restricts each value that the body assigns, as in `let side: 'left' | 'right'`.
  const items = [...statements(body)];
  // A let that holds an element of an array of records, as in `best = xs[i]`, keeps a position that the loop has
  // visited, or the first one. See `elementAssign`.
  if (sort === 'number')
    for (const item of items) {
      if (item.kind !== 'assign') continue;
      const { name, expr } = item;
      if (!name.endsWith('#index') || name === index || !scope.has(name)) continue;
      if (expr.kind !== 'var' || expr.name !== index) continue;
      const visited = bin('&&', bin('<=', num(0), ref(name)), bin('<', ref(name), i));
      add(bin('||', bin('===', ref(name), num(0)), visited));
    }
  // A let with a list of its own, as in `best = ys[i]` for an element of `xs`, keeps an object. See `moveTo`.
  for (const item of items)
    if (item.kind === 'assign' && item.expr.kind === 'fresh' && scope.has(item.name) && item.name.endsWith('[]#id'))
      add(bin('===', { kind: 'length', name: item.name, loc }, num(1, 'number')));
  items.forEach((item, at) => {
    const before = items[at - 1];
    if (item.kind === 'assert' && item.refinement && before?.kind === 'assign' && scope.has(before.name)) {
      add(item.expr);
      // A scalar union may keep just one type throughout the loop. Try each
      // type test separately so entry and every back edge must establish it.
      if (scope.get(before.name) === 'unknown') {
        const propose = (e: Expr): void => {
          if (e.kind === 'binary' && e.op === '||') {
            propose(e.left);
            propose(e.right);
          } else if (
            e.kind === 'test' &&
            e.test === 'typeof' &&
            e.operand?.kind === 'var' &&
            e.operand.name === before.name
          )
            add(e);
        };
        propose(item.expr);
      }
    }
  });
  // The first index of a countdown is a common read of an array.
  const arrays = new Set<string>();
  if (down)
    for (const [name, s] of scope) {
      // The arrays of an array of records have one length.
      if (!isArray(s) || arrays.has(arrayName(name))) continue;
      arrays.add(arrayName(name));
      add(bin('<', i, { kind: 'length', name, loc }));
    }
  // Weaken each postcondition conjunct and its quantified parts: the visited
  // prefix replaces the whole array and a modified local replaces the result.
  const parts: { result: string; expr: Expr }[] = [];
  const quantified = (e: Expr): Expr[] =>
    e.kind === 'quantifier' || e.kind === 'iterate' ? [e] : children(e).flatMap(quantified);
  let fresh = 0;
  // An index with the name of a local would hide the local that replaces the result.
  const unhidden = (e: Expr) => {
    if (e.kind !== 'quantifier' || !scope.has(e.name)) return;
    const name = '#candidate' + fresh++;
    const body = rewrite(e.body, (x) => (x.kind === 'var' && x.name === e.name ? ref(name) : undefined));
    return { ...e, name, body };
  };
  for (const post of fn.ensures) {
    const conjuncts = (e: Expr): Expr[] =>
      e.kind === 'binary' && e.op === '&&' ? [...conjuncts(e.left), ...conjuncts(e.right)] : [e];
    for (const c of conjuncts(rewrite(post.expr, unhidden)))
      for (const e of [c, ...quantified(c)]) parts.push({ result: post.result, expr: e });
  }
  // The index itself is a common result, as in a search that returns it.
  const sorted = fn.arrayResult ?? fn.sort;
  // An integer local can be a number that the function returns.
  const whole = (v: string) => !!counter && sorted === 'float64' && scope.get(v) === 'number';
  const value = (v: string): Expr => (whole(v) ? { kind: 'convert', target: 'float64', operand: ref(v), loc } : ref(v));
  const results = fn.recordResult?.array
    ? [...modified].filter((v) => v.endsWith('[]#id')).map(arrayName)
    : [...modified, index].filter((v) => scope.get(v) === sorted || whole(v));
  for (const { result, expr } of parts) {
    // A limit that the contract does not name can be a local with the length of an array.
    const local = limit.kind === 'var' && !mentions(expr, limit.name);
    for (const v of [undefined, ...results]) {
      let changed = false;
      const weak = rewrite(expr, (e) => {
        if (e.kind === 'var' && e.name === result && v) return ((changed = true), value(v));
        // A loop that fills the result keeps what holds for all its elements.
        if (e.kind === 'length' || e.kind === 'index' || e.kind === 'iterate') {
          // Each field of an array of records has a name of its own.
          if (v && (e.name === result || e.name.startsWith(result + '[]')))
            return ((changed = true), { ...e, name: v + e.name.slice(result.length) });
        }
        if (down)
          return e.kind === 'quantifier' && e.lower.kind === 'literal' && e.lower.value === 0
            ? ((changed = true), { ...e, lower: bin('+', i, num(1)) })
            : undefined;
        if (key(e) === key(limit)) return ((changed = true), counter ?? i);
        if (e.kind === 'length' && (local || (limit.kind === 'length' && e.name === limit.name)))
          return ((changed = true), i);
        // xs.every/some over the scanned array becomes forall/exists over the prefix.
        if (
          e.kind === 'iterate' &&
          (e.method === 'every' || e.method === 'some') &&
          limit.kind === 'length' &&
          e.name === limit.name
        ) {
          const j = '#candidate' + fresh++;
          const at = (name: string) => (x: Expr) =>
            x.kind === 'var' && x.name === name
              ? ({ kind: 'index', name: e.name, index: ref(j), loc } as Expr)
              : undefined;
          let inner = rewrite(e.body, at(e.element));
          if (e.position)
            inner = rewrite(inner, (x) => (x.kind === 'var' && x.name === e.position ? ref(j) : undefined));
          changed = true;
          return {
            kind: 'quantifier',
            op: e.method === 'every' ? 'forall' : 'exists',
            name: j,
            lower: num(0, 'number'),
            upper: i,
            body: inner,
            loc,
          };
        }
        return undefined;
      });
      // The local can have the name of the result.
      if (!changed || (v !== result && mentions(weak, result))) continue;
      const to = v && (fn.arrayResult ?? fn.recordResult?.array) ? filled : out;
      add(weak, to);
      // An early return can leave the opposite fact about the visited prefix.
      if (weak.kind === 'quantifier') add({ kind: 'unary', op: '!', operand: weak, loc }, to);
    }
  }
  // A scan of adjacent pairs can wrap from the last element to the first.
  // For `j = i, i++`, guess that j is the preceding index, including at entry.
  if (sort === 'number' && limit.kind === 'length')
    for (const item of body)
      if (
        item.kind === 'assign' &&
        item.expr.kind === 'var' &&
        item.expr.name === index &&
        item.name !== index &&
        scope.get(item.name) === 'number'
      ) {
        const next: Expr = { kind: 'conditional', test: bin('===', i, num(0)), yes: limit, else: i, loc };
        add(bin('===', ref(item.name), bin('-', next, num(1))));
      }
  // Bounds on counters and accumulators, scaled by constants from the contract.
  const constants = new Set<number>([1]);
  const collect = (e: Expr) => {
    if (e.kind === 'literal' && (typeof e.value === 'number' || typeof e.value === 'bigint')) {
      const value = Math.abs(Number(e.value));
      if (Number.isInteger(value) && value > 1 && value <= 2 ** 20 && constants.size < 4) constants.add(value);
    }
    children(e).forEach(collect);
  };
  fn.requires.forEach(collect);
  fn.ensures.forEach((post) => collect(post.expr));
  // One template at a time across all locals, so a cap still covers each local.
  const integers = [...modified].filter((v) => scope.get(v) === 'number' || scope.get(v) === 'bigint');
  // A zero-fill shift by zero yields a uint32. These are only candidates:
  // Houdini must prove them at entry and after every possible write.
  for (const v of integers) if (unsigned.has(v)) add(bin('<=', ref(v), num(2 ** 32 - 1, 'number')));
  // The other 32-bit operators yield an int32 or a uint32.
  for (const v of integers)
    if (words.has(v)) {
      add(bin('<=', { kind: 'unary', op: '-', operand: num(2 ** 31, 'number'), loc }, ref(v)));
      add(bin('<=', ref(v), num(2 ** 31 - 1, 'number')));
      add(bin('<=', ref(v), num(2 ** 32 - 1, 'number')));
    }
  for (const v of integers) for (const mask of masks.get(v) ?? []) add(bin('<=', ref(v), num(mask, 'number')));
  for (const { name, lower, upper } of bounded) {
    if (lower !== undefined) add(bin('<=', num(lower, 'number'), ref(name)));
    if (upper !== undefined) add(bin('<=', ref(name), num(upper, 'number')));
  }
  const booleans = [...modified].filter((v) => scope.get(v) === 'boolean');
  type Template = (v: string, s: Sort) => Expr | undefined;
  const within = (distance: Expr): Template[] => [
    ...[...constants].map((k) => (v: string, s: Sort) => {
      if (s !== sort) return undefined;
      return bin('<=', ref(v), k === 1 ? distance : bin('*', num(k), distance));
    }),
    ...[...constants].map((k) => (v: string, s: Sort) => {
      if (s !== sort) return undefined;
      const operand = k === 1 ? distance : bin('*', num(k), distance);
      return bin('<=', { kind: 'unary', op: '-', operand, loc }, ref(v));
    }),
  ];
  const fill = (templates: Template[]) => {
    for (const template of templates)
      for (const v of integers) {
        // Such guesses are rarely true of bits, and expensive to refute.
        if (words.has(v)) continue;
        const e = template(v, scope.get(v) as Sort);
        if (e) add(e);
      }
  };
  for (const v of booleans) add(ref(v));
  for (const v of booleans) add({ kind: 'unary', op: '!', operand: ref(v), loc });
  fill([(v, s) => bin('<=', num(0, s), ref(v)), ...within(i), (v, s) => bin('===', ref(v), num(-1, s))]);
  // An array that starts empty has at most the elements that each iteration pushes.
  const pushed = new Map<string, number>();
  for (const item of items)
    // The arrays of an array of records grow together.
    if (item.kind === 'assign' && item.expr.kind === 'push' && !/\[\]\./.test(item.name))
      pushed.set(item.name, (pushed.get(item.name) ?? 0) + item.expr.values.length);
  if (sort === 'number')
    for (const [name, count] of pushed)
      if (scope.has(name) && !(limit.kind === 'length' && limit.name === name))
        add(bin('<=', { kind: 'length', name, loc }, count === 1 ? i : bin('*', num(count), i)), filled);
  bounds.forEach((e) => add(e));
  // After the bounds, which keep the distance of a countdown in range.
  if (down) fill(within(down));
  return { guesses: out, filled };
}

// A shift by a literal and a nonnegative literal mask have their own candidates.
function isWord(e: Expr) {
  if (e.kind === 'unary') return e.op === '~';
  if (e.kind !== 'binary') return false;
  return ['|', '^', '<<'].includes(e.op) || (['&', '>>', '>>>'].includes(e.op) && e.right.kind !== 'literal');
}

function key(e: Expr) {
  return JSON.stringify(e, (k, v) => (k === 'loc' ? undefined : typeof v === 'bigint' ? v + 'n' : v));
}

// Rebuild an expression bottom-up, replacing each node for which `f` returns a value.
export function rewrite(e: Expr, f: (e: Expr) => Expr | undefined): Expr {
  const rebuilt = mapChildren(e, (child) => rewrite(child, f));
  // Substitute the result in a callback before turning every/some into a prefix quantifier.
  return f(rebuilt) ?? rebuilt;
}

function mentions(e: Expr, name: string): boolean {
  return ('name' in e && e.name === name) || children(e).some((c) => mentions(c, name));
}
