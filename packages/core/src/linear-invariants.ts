import { arrayName, children, mapChildren, sourceNames, statements, type Expr, type Stmt } from '@verifyscript/ir';

type Scope = Map<string, unknown>;

/** What a guard says about a loop. The engine checks all of it like clauses of the user. */
export interface Inferred {
  index: string;
  sort: 'number' | 'bigint';
  limit: Expr;
  invariant: Expr;
  bounds: string;
  decreases: Expr;
  distance: string;
  down: Expr | undefined;
  guesses: Expr[];
  start: boolean;
  /** The counter as the guard compares it, if that is a float64. */
  counter?: Expr;
}

/** A local that holds the value of `of` before the loop. */
export interface Entry {
  name: string;
  of: string;
}

const maxRelations = 4;

/** What one iteration adds: a literal, or a local or parameter that the body leaves alone. */
type Step = bigint | { name: string; minus: boolean };

// The step of each integer whose only write in the body is one `v = v + c` or `v = v - c` outside any branch. This
// only picks candidates: a write that this misses makes the engine drop them.
function steps(body: Stmt[], scope: Scope, test: Expr): Map<string, Step> {
  const writes = new Map<string, number>();
  for (const s of statements(body)) if (s.kind === 'assign') writes.set(s.name, (writes.get(s.name) ?? 0) + 1);
  const out = new Map<string, Step>();
  for (const s of body) {
    if (s.kind !== 'assign' || writes.get(s.name) !== 1) continue;
    const sort = scope.get(s.name);
    const { expr } = s;
    if (sort !== 'number' && sort !== 'bigint') continue;
    if (expr.kind !== 'binary' || (expr.op !== '+' && expr.op !== '-')) continue;
    if (expr.left.kind !== 'var' || expr.left.name !== s.name) continue;
    const { right } = expr;
    if (right.kind === 'var' && scope.get(right.name) === sort && !writes.has(right.name))
      out.set(s.name, { name: right.name, minus: expr.op === '-' });
    if (right.kind !== 'literal') continue;
    const { value } = right;
    if (typeof value !== (sort === 'bigint' ? 'bigint' : 'number')) continue;
    if (typeof value === 'number' && !Number.isSafeInteger(value)) continue;
    const step = BigInt(value as number | bigint);
    if (step !== 0n) out.set(s.name, expr.op === '+' ? step : -step);
  }
  // Also try a counter written several times or in different arms.
  // This estimate only suggests a guard and a termination measure.
  for (const part of conjuncts(test)) {
    if (part.kind !== 'binary') continue;
    for (const side of [part.left, part.right]) {
      if (side.kind !== 'var' || out.has(side.name) || !writes.has(side.name)) continue;
      const sort = scope.get(side.name);
      if (sort !== 'number' && sort !== 'bigint') continue;
      const delta = counterStep(body, side.name, sort)?.fixed;
      if (delta) out.set(side.name, delta);
    }
  }
  return out;
}

/** For overshoot use the largest advance. Exact relations need equal progress on every path. */
export function counterStep(body: Stmt[], name: string, sort: 'number' | 'bigint') {
  const range = stepBounds(body, name);
  if (!range) return;
  const largest = range[0] > 0n ? range[1] : range[1] < 0n ? range[0] : undefined;
  if (!largest || (sort === 'number' && !Number.isSafeInteger(Number(largest)))) return;
  return { largest, fixed: range[0] === range[1] ? largest : undefined };
}

/** Candidate range of literal steps. Walk backwards so continue discards the remaining steps. */
function stepBounds(body: Stmt[], name: string, min = 0n, max = 0n): [bigint, bigint] | undefined {
  let low = min;
  let high = max;
  for (const s of body.toReversed()) {
    if (s.kind === 'continue') low = high = 0n;
    else if (s.kind === 'if') {
      const a = stepBounds(s.yes, name, low, high);
      const b = stepBounds(s.else, name, low, high);
      if (!a || !b) return;
      low = a[0] < b[0] ? a[0] : b[0];
      high = a[1] > b[1] ? a[1] : b[1];
    } else if (s.kind === 'assign' && s.name === name) {
      const e = s.expr;
      if (
        e.kind !== 'binary' ||
        (e.op !== '+' && e.op !== '-') ||
        e.left.kind !== 'var' ||
        e.left.name !== name ||
        e.right.kind !== 'literal'
      )
        return;
      const x = e.right.value;
      if (typeof x !== 'bigint' && (typeof x !== 'number' || !Number.isSafeInteger(x))) return;
      const amount = e.op === '+' ? BigInt(x) : -BigInt(x);
      low += amount;
      high += amount;
    } else if (s.kind === 'while' || s.kind === 'switch' || s.kind === 'try') return;
  }
  return [low, high];
}

const conjuncts = (e: Expr): Expr[] =>
  e.kind === 'binary' && e.op === '&&' ? [...conjuncts(e.left), ...conjuncts(e.right)] : [e];

/** The same comparison with its operands exchanged. */
const mirrored: Record<string, string> = { '<': '>', '>': '<', '<=': '>=', '>=': '<=', '!==': '!==' };

// A guard that compares a counter with a limit that the body leaves alone, for the forms that `inferGuard` does not
// know: a counter that goes down to any limit, `<=`, `!==` and a limit on the left.
function guard(test: Expr, scope: Scope, body: Stmt[], start: string): Inferred | undefined {
  const step = steps(body, scope, test);
  // For unequal steps, the largest possible advance bounds overshoot.
  // Keep it local to the guard. It is not an exact step for a sum or a previous value.
  for (const part of conjuncts(test)) {
    if (part.kind !== 'binary' || !(part.op in mirrored) || part.op === '!==') continue;
    for (const side of [part.left, part.right]) {
      if (side.kind !== 'var' || step.has(side.name)) continue;
      const sort = scope.get(side.name);
      if (sort !== 'bigint' && sort !== 'number') continue;
      const advance = counterStep(body, side.name, sort);
      if (advance) step.set(side.name, advance.largest);
    }
  }
  const changed = new Set([...statements(body)].map((s) => (s.kind === 'assign' ? s.name : '')));
  for (const part of conjuncts(test)) {
    if (part.kind !== 'binary' || !(part.op in mirrored)) continue;
    const flip = part.left.kind !== 'var' || !step.has(part.left.name);
    const [left, limit] = flip ? [part.right, part.left] : [part.left, part.right];
    const op = flip ? mirrored[part.op]! : part.op;
    if (left.kind !== 'var') continue;
    const by = step.get(left.name);
    const sort = scope.get(left.name);
    if (typeof by !== 'bigint' || (sort !== 'number' && sort !== 'bigint')) continue;
    let at: bigint | undefined;
    if (limit.kind === 'literal') {
      const { value } = limit;
      if (typeof value !== (sort === 'bigint' ? 'bigint' : 'number')) continue;
      if (typeof value === 'number' && !Number.isSafeInteger(value)) continue;
      at = BigInt(value as number | bigint);
    } else if (limit.kind !== 'var' || scope.get(limit.name) !== sort || changed.has(limit.name)) continue;
    const down = by < 0n;
    const size = down ? -by : by;
    // `i !== limit` with a larger step can pass the limit.
    if (op === '!==' ? size !== 1n : down !== (op === '>' || op === '>=')) continue;
    const { loc } = part;
    const bin = (o: string, a: Expr, b: Expr): Expr => ({ kind: 'binary', op: o, left: a, right: b, loc });
    const show = (x: bigint) => String(x) + (sort === 'bigint' ? 'n' : '');
    const first: Expr = { kind: 'var', name: start, loc };
    // How far the counter can be past the limit after the last iteration.
    const slack = size - (op === '<=' || op === '>=' ? 0n : 1n);
    const limitText = limit.kind === 'var' ? limit.name : show(at!);
    const shift = down ? -slack : slack;
    const amount = shift < 0n ? -shift : shift;
    const literal = (x: bigint): Expr => ({ kind: 'literal', value: sort === 'bigint' ? x : Number(x), loc });
    if (at !== undefined && sort === 'number' && !Number.isSafeInteger(Number(at + shift))) continue;
    // A literal limit is folded, so that its bound has no arithmetic that can overflow.
    const edge =
      at !== undefined ? literal(at + shift) : shift ? bin(shift < 0n ? '-' : '+', limit, literal(amount)) : limit;
    const edgeText =
      at !== undefined
        ? show(at + shift)
        : shift
          ? `${limitText} ${shift < 0n ? '-' : '+'} ${show(amount)}`
          : limitText;
    const within = down ? bin('<=', edge, left) : bin('<=', left, edge);
    const withinText = down ? `${edgeText} <= ${left.name}` : `${left.name} <= ${edgeText}`;
    // A counter that starts past the limit of `!==` never reaches it, so that guard gets no way out.
    const free = op !== '!==';
    return {
      index: left.name,
      sort,
      limit,
      invariant: free ? bin('||', within, bin('===', left, first)) : within,
      bounds: sourceNames(free ? `(${withinText} || ${left.name} === start)` : withinText),
      decreases: down ? bin('-', left, limit) : bin('-', limit, left),
      distance: sourceNames(down ? `${left.name} - ${limitText}` : `${limitText} - ${left.name}`),
      down: down ? bin('-', first, left) : undefined,
      guesses: [down ? bin('<=', left, first) : bin('<=', first, left), ...(free ? [within] : [])],
      start: true,
    };
  }
  return undefined;
}

// The source of an expression over numbers. It is undefined for one that this does not know, such as a call.
function textOf(e: Expr): string | undefined {
  if (e.kind === 'var') return e.name;
  if (e.kind === 'length') return arrayName(e.name) + '.length';
  if (e.kind === 'convert') return textOf(e.operand);
  if (e.kind === 'literal')
    return typeof e.value === 'bigint' ? e.value + 'n' : typeof e.value === 'number' ? String(e.value) : undefined;
  const parts = children(e).map((child) => {
    const text = textOf(child);
    return text && child.kind === 'binary' && e.kind !== 'math' ? `(${text})` : text;
  });
  if (parts.includes(undefined)) return undefined;
  if (e.kind === 'binary') return parts.join(` ${e.op} `);
  if (e.kind === 'unary') return e.op + parts[0];
  if (e.kind === 'math') return `${e.method in Math ? 'Math.' : ''}${e.method}(${parts.join(', ')})`;
  return e.kind === 'string' && e.method === 'length' ? parts[0] + '.length' : undefined;
}

// Any other comparison of a counter that steps by a literal, as `i < n` for a float64 `n`, `i < xs.length - 1` and
// `x < y` with two counters. After a pass, the test held for the values before their steps. That compares as the loop
// does, so it is right for a limit that is NaN, infinite or a fraction.
function previous(test: Expr, scope: Scope, body: Stmt[], start: string): Inferred | undefined {
  const step = steps(body, scope, test);
  const changed = new Set([...statements(body)].map((s) => (s.kind === 'assign' ? s.name : '')));
  const counterOf = (e: Expr): Expr =>
    e.kind === 'convert'
      ? counterOf(e.operand)
      : e.kind === 'binary' && (e.op === '+' || e.op === '-') && e.right.kind === 'literal'
        ? counterOf(e.left)
        : e;
  for (const part of conjuncts(test)) {
    if (part.kind !== 'binary' || !(part.op in mirrored) || !textOf(part)) continue;
    const { loc } = part;
    const bin = (op: string, left: Expr, right: Expr): Expr => ({ kind: 'binary', op, left, right, loc });
    let fixed = true;
    const undo = (e: Expr): Expr => {
      if (!('name' in e) || !changed.has(e.name)) return mapChildren(e, undo);
      const by = step.get(e.name);
      if (e.kind !== 'var' || typeof by !== 'bigint') return ((fixed = false), e);
      const size = by < 0n ? -by : by;
      const value = scope.get(e.name) === 'bigint' ? size : Number(size);
      return bin(by < 0n ? '+' : '-', e, { kind: 'literal', value, loc });
    };
    const before = undo(part);
    if (!fixed) continue;
    for (const [side, limit, op] of [
      [part.left, part.right, part.op],
      [part.right, part.left, mirrored[part.op]!],
    ] as const) {
      const left = counterOf(side);
      const by = left.kind === 'var' && step.get(left.name);
      if (left.kind !== 'var' || typeof by !== 'bigint') continue;
      const down = by < 0n;
      const sort = scope.get(left.name) as 'number' | 'bigint';
      // A bigint that starts past the limit of `!==` never reaches it.
      if (op === '!==' ? sort === 'bigint' : down !== (op === '>' || op === '>=')) continue;
      const first: Expr = { kind: 'var', name: start, loc };
      // A step of an integer has to stay in the safe range, so the distance to its end is a measure for any limit.
      const last: Expr = { kind: 'literal', value: BigInt(Number.MAX_SAFE_INTEGER), loc };
      const wide: Expr = { kind: 'convert', target: 'bigint', operand: left, loc };
      const measure =
        sort === 'number' ? bin(down ? '+' : '-', last, wide) : down ? bin('-', side, limit) : bin('-', limit, side);
      const lower = down ? bin('<=', left, first) : bin('<=', first, left);
      const invariant = bin('&&', lower, bin('||', bin('===', left, first), before));
      const text = (e: Expr) => sourceNames(textOf(e)!).replaceAll(sourceNames(start), 'start');
      return {
        index: left.name,
        sort,
        limit,
        invariant,
        bounds: `${text(lower)} && (${left.name} === start || ${text(before)})`,
        decreases: measure,
        distance: text(measure),
        down: down ? bin('-', first, left) : undefined,
        guesses: [bin(down ? '>=' : '<=', side, limit)],
        start: true,
        ...(side.kind === 'convert' && { counter: { ...side, operand: left } }),
      };
    }
  }
  return undefined;
}

/** Coefficients [a,b] for a small expression a*i+b over integer literals. */
function affine(e: Expr, index: string, depth = 0): [bigint, bigint] | undefined {
  if (e.kind === 'var' && e.name === index) return [1n, 0n];
  if (e.kind === 'literal') {
    if (typeof e.value === 'bigint') return [0n, e.value];
    if (typeof e.value === 'number' && Number.isSafeInteger(e.value)) return [0n, BigInt(e.value)];
  }
  if (depth >= 2 || e.kind !== 'binary' || !['+', '-', '*'].includes(e.op)) return;
  const x = affine(e.left, index, depth + 1);
  const y = affine(e.right, index, depth + 1);
  if (!x || !y) return;
  const [a, b] = x;
  const [c, d] = y;
  if (e.op === '*') return a && c ? undefined : [a * d + b * c, b * d];
  return e.op === '+' ? [a + c, b + d] : [a - c, b - d];
}

/**
 * Adds the linear relations between the counter and the other integers that step by a constant, as in
 * `s - s0 === 3 * (i - i0)`, where `s0` and `i0` are the values before the loop. `found` is the guard that
 * `inferLoop` knows, if any. For a rounded sum only the direction of change is guessed.
 */
export function linear(
  found: Inferred | undefined,
  test: Expr,
  scope: Scope,
  body: Stmt[],
  start: string,
): (Inferred & { relations: Expr[]; entry: Entry[] }) | undefined {
  const step = steps(body, scope, test);
  // In `x < y`, the first test bounds a `y` that steps too.
  const both = found?.limit.kind === 'var' && step.has(found.limit.name) && previous(test, scope, body, start);
  const loop = both || (found ?? guard(test, scope, body, start) ?? previous(test, scope, body, start));
  if (!loop) return undefined;
  // Each other test of the guard held before the last pass too.
  const guesses = [...loop.guesses];
  let { counter } = loop;
  const parts = conjuncts(test);
  for (const part of parts.length > 1 ? parts : []) {
    const other = previous(part, scope, body, start);
    if (other?.index !== loop.index || other.limit === loop.limit) continue;
    guesses.push(other.invariant);
    counter ??= other.counter;
  }
  const by = step.get(loop.index);
  const entry: Entry[] = [];
  const relations: Expr[] = [];
  if (typeof by === 'bigint') {
    const { loc } = loop.limit;
    const { sort } = loop;
    const bin = (op: string, left: Expr, right: Expr): Expr => ({ kind: 'binary', op, left, right, loc });
    const ref = (name: string): Expr => ({ kind: 'var', name, loc });
    const times = (k: bigint, e: Expr): Expr => {
      const size = k < 0n ? -k : k;
      const scaled =
        size === 1n ? e : bin('*', { kind: 'literal', value: sort === 'bigint' ? size : Number(size), loc }, e);
      return k < 0n ? { kind: 'unary', op: '-', operand: scaled, loc } : scaled;
    };
    const gcd = (a: bigint, b: bigint): bigint => (b ? gcd(b, a % b) : a < 0n ? -a : a);
    const moved = loop.start ? bin('-', ref(loop.index), ref(start)) : ref(loop.index);
    // A `continue` skips the steps after it, so a relation for one of them would only cost a round of guessing.
    const skip = body.findIndex((s) => [...statements([s])].some((inner) => inner.kind === 'continue'));
    const skipped = new Set(skip < 0 ? [] : body.slice(skip).map((s) => (s.kind === 'assign' ? s.name : '')));
    for (const [name, other] of step) {
      if (name === loop.index || scope.get(name) !== sort || relations.length >= maxRelations) continue;
      if (skipped.has(name)) continue;
      const of = `${start}:${name}`;
      entry.push({ name: of, of: name });
      const change = bin('-', ref(name), ref(of));
      if (typeof other === 'bigint') {
        const shared = gcd(by, other);
        relations.push(bin('===', times(by / shared, change), times(other / shared, moved)));
      } else relations.push(bin('===', times(other.minus ? -by : by, change), bin('*', ref(other.name), moved)));
    }
    // The sum of a*i+b over a counter with a fixed step is the
    // iteration count times the mean of the first and last addends.
    // Double it to avoid division. Houdini checks the candidate on all paths.
    const first: Expr = loop.start ? ref(start) : { kind: 'literal', value: sort === 'bigint' ? 0n : 0, loc };
    const writes = new Map<string, number>();
    for (const s of statements(body)) if (s.kind === 'assign') writes.set(s.name, (writes.get(s.name) ?? 0) + 1);
    for (const [name, count] of writes) {
      if (name === loop.index || scope.get(name) !== sort || relations.length >= maxRelations) continue;
      if (step.has(name) && !skipped.has(name)) continue;
      const of = `${start}:${name}`;
      const change = bin('-', ref(name), ref(of));
      const at = body.findIndex((s) => s.kind === 'assign' && s.name === name);
      const update = body[at];
      if (count === 1 && update?.kind === 'assign' && (sort === 'bigint' || Number.isSafeInteger(Number(2n * by)))) {
        const e = update.expr;
        if (e.kind === 'binary' && (e.op === '+' || e.op === '-') && e.left.kind === 'var' && e.left.name === name) {
          const pair = affine(e.right, loop.index);
          // A counter can change before and after this addition. The
          // first and last indices used are first+d and current+d-by.
          const prefix = pair?.[0] && stepBounds(body.slice(0, at), loop.index);
          if (pair && prefix && prefix[0] === prefix[1]) {
            const [a, b] = pair;
            const offset = a * (2n * prefix[0] - by) + 2n * b;
            if (sort === 'number' && (!Number.isSafeInteger(Number(a)) || !Number.isSafeInteger(Number(offset))))
              continue;
            const sum = times(a, bin('+', first, ref(loop.index)));
            const ends =
              offset === 0n
                ? sum
                : bin('+', sum, {
                    kind: 'literal',
                    value: sort === 'bigint' ? offset : Number(offset),
                    loc,
                  });
            relations.push(bin('===', times((e.op === '+' ? 2n : -2n) * by, change), bin('*', moved, ends)));
            entry.push({ name: of, of: name });
            continue;
          }
        }
      }
      // Sum literal steps along the body. A conditional step can also
      // contribute zero. Every bound is checked on all paths, including continue.
      const bounds = stepBounds(body, name);
      if (!bounds) continue;
      const [low, high] = bounds;
      if (sort === 'number' && ![low, high].every((x) => Number.isSafeInteger(Number(x)))) continue;
      const k = by < 0n ? -by : by;
      const distance = by < 0n ? times(-1n, moved) : moved;
      const scale = times(k, change);
      entry.push({ name: of, of: name });
      if (low === high) relations.push(bin('===', scale, times(low, distance)));
      else relations.push(bin('&&', bin('<=', times(low, distance), scale), bin('<=', scale, times(high, distance))));
    }
    // Even an unbounded array sum has its entry value when the array is empty.
    // Try this as an invariant, so the body still has to preserve it.
    if (loop.limit.kind === 'length') {
      for (const s of body) {
        if (relations.length >= maxRelations) break;
        if (s.kind !== 'assign') continue;
        const type = scope.get(s.name);
        if (type !== 'float64' && type !== 'number' && type !== 'bigint') continue;
        const e = s.expr.kind === 'convert' ? s.expr.operand : s.expr;
        if (
          e.kind !== 'binary' ||
          (e.op !== '+' && e.op !== '-') ||
          e.right.kind !== 'index' ||
          e.right.name !== loop.limit.name
        )
          continue;
        const left = e.left.kind === 'convert' ? e.left.operand : e.left;
        if (left.kind !== 'var' || left.name !== s.name) continue;
        const of = `${start}:${s.name}`;
        if (entry.some((item) => item.name === of)) continue;
        entry.push({ name: of, of: s.name });
        relations.push(
          bin('||', bin('>', loop.limit, { kind: 'literal', value: 0, loc }), bin('===', ref(s.name), ref(of))),
        );
      }
    }
    // A rounded addition can leave a value unchanged. Try only the weak
    // ordering against the value on entry, checked on every path as usual.
    const ordered = new Set(entry.map(({ of }) => of));
    for (const s of statements(body)) {
      if (relations.length >= maxRelations) break;
      if (s.kind !== 'assign' || scope.get(s.name) !== 'float64' || ordered.has(s.name)) continue;
      const e = s.expr;
      if (e.kind !== 'binary' || (e.op !== '+' && e.op !== '-') || e.left.kind !== 'var' || e.left.name !== s.name)
        continue;
      const right = e.right.kind === 'convert' && e.right.target === 'float64' ? e.right.operand : e.right;
      if (right.kind !== 'literal' || typeof right.value !== 'number' || !Number.isFinite(right.value)) continue;
      const amount = e.op === '+' ? right.value : -right.value;
      if (!amount) continue;
      const of = `${start}:${s.name}`;
      ordered.add(s.name);
      entry.push({ name: of, of: s.name });
      relations.push(bin(amount > 0 ? '>=' : '<=', ref(s.name), ref(of)));
    }
  }
  const from = loop.start || guesses.length > loop.guesses.length;
  return { ...loop, guesses, start: from, relations, entry, ...(counter && { counter }) };
}
