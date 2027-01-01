import { children, isArray, type Expr, type Fn, type Location, type Stmt } from './ir.js';
import { type Side, combine, limitOf, numbersWithin, sampleSeed } from './generated-inputs.js';
import { nextState } from './verified-sampling.js';

/** Methods whose exact result ECMAScript defines. */
const exact: Record<string, (...args: number[]) => number | boolean> = {
  ...Object.fromEntries(
    (['abs', 'ceil', 'clz32', 'floor', 'fround', 'imul', 'max', 'min', 'round', 'sign', 'sqrt', 'trunc'] as const).map(
      (name) => [name, Math[name]],
    ),
  ),
  isFinite: Number.isFinite,
  isInteger: Number.isInteger,
  isNaN: Number.isNaN,
  isSafeInteger: Number.isSafeInteger,
};

type Scalar = number | boolean | string;
type Value = Scalar | Scalar[];
type Scope = Map<string, Scalar>;
type Arrays = Map<string, Scalar[]>;
type Budget = { left: number; functions: ReadonlyMap<string, Fn>; depth: number };

// Interpret lowered expressions only. A missing value discards the candidate.
export function evaluate(e: Expr, env: Scope, arrays?: Arrays, budget?: Budget): Scalar | undefined {
  if (budget && --budget.left < 0) return;
  const read = (expr: Expr) => evaluate(expr, env, arrays, budget);
  if (arrays) {
    if (e.kind === 'call' && budget && budget.depth < 8 && !e.indices && !e.callback && !e.functions) {
      const fn = budget.functions.get(e.name);
      if (!fn || fn.fields || fn.arrayResult || fn.promise || fn.params.length !== e.args.length) return;
      const local: Scope = new Map();
      for (const [i, arg] of e.args.entries()) {
        const value = read(arg);
        if (value === undefined) return;
        local.set(fn.params[i]!.name, value);
      }
      budget.depth++;
      const columns: Arrays = new Map();
      const end = fn.requires.every((test) => evaluate(test, local, columns, budget) === true)
        ? run(fn.body, local, columns, budget)
        : undefined;
      budget.depth--;
      return typeof end === 'object' ? end.value : undefined;
    }
    if (e.kind === 'conditional') {
      const test = read(e.test);
      return typeof test === 'boolean' ? read(test ? e.yes : e.else) : undefined;
    }
    if (e.kind === 'length') return arrays.get(e.name)?.length;
    if (e.kind === 'string' && e.method === 'length') {
      const value = read(e.args[0]!);
      return typeof value === 'string' ? value.length : undefined;
    }
    if (e.kind === 'index') {
      const i = read(e.index);
      return typeof i === 'number' ? arrays.get(e.name)?.[i] : undefined;
    }
    if (e.kind === 'convert' && e.target === 'number') {
      const n = read(e.operand);
      return typeof n === 'number' && Number.isSafeInteger(n) ? n : undefined;
    }
    // The host's approximation can suggest a counterexample, never prove a claim.
    if (e.kind === 'external' && e.spec.name === 'Math.log2' && e.args.length === 1) {
      const value = read(e.args[0]!);
      return typeof value === 'number' ? Math.log2(value) : undefined;
    }
    if (e.kind === 'math' && !e.spread && Object.hasOwn(exact, e.method)) {
      const values = e.args.map(read);
      return values.every((x) => typeof x === 'number') ? exact[e.method]!(...values) : undefined;
    }
    if (e.kind === 'unary' && e.op === '!') {
      const value = read(e.operand);
      return typeof value === 'boolean' ? !value : undefined;
    }
    if (e.kind === 'literal' && (typeof e.value === 'boolean' || typeof e.value === 'string')) return e.value;
    if (e.kind === 'iterate' && e.method === 'every') {
      const values = arrays.get(e.name);
      if (!values) return;
      const steps = budget ?? { left: 512, functions: new Map(), depth: 0 };
      for (const [i, value] of values.entries()) {
        const local = new Map(env).set(e.element, value);
        if (e.position) local.set(e.position, i);
        const holds = evaluate(e.body, local, arrays, steps);
        if (holds !== true) return holds === false ? false : undefined;
      }
      return true;
    }
  }
  if (e.kind === 'var') return env.get(e.name);
  if (e.kind === 'literal' && typeof e.value === 'number') return e.value;
  if (e.kind === 'convert' && e.target === 'float64') return read(e.operand);
  if (e.kind === 'unary' && e.op === '-') {
    const value = read(e.operand);
    if (typeof value === 'number') return -value;
  }
  if (e.kind !== 'binary') return;
  const a = read(e.left);
  if (a === undefined) return;
  if (e.op === '&&' && a === false) return false;
  if (e.op === '||' && a === true) return true;
  const b = read(e.right);
  if (b === undefined) return;
  if (e.op === '===') return a === b;
  if (e.op === '!==') return a !== b;
  if (e.op === 'is') return Object.is(a, b);
  if (typeof a === 'boolean' && typeof b === 'boolean') {
    if (e.op === '&&') return a && b;
    if (e.op === '||') return a || b;
  }
  if (typeof a !== 'number' || typeof b !== 'number') return;
  switch (e.op) {
    case '&':
      return a & b;
    case '|':
      return a | b;
    case '^':
      return a ^ b;
    case '<<':
      return a << b;
    case '>>':
      return a >> b;
    case '>>>':
      return a >>> b;
    case '+':
      return a + b;
    case '-':
      return a - b;
    case '*':
      return a * b;
    case '**':
      return a ** b;
    case '/':
      return a / b;
    case '<':
      return a < b;
    case '>':
      return a > b;
    case '<=':
      return a <= b;
    case '>=':
      return a >= b;
  }
}

function* samples(count: number) {
  const row = (x: number) => Array<number>(count).fill(x);
  for (const x of [Infinity, -Infinity, NaN, 1, -1, -0, 0, Number.MAX_VALUE, Number.MIN_VALUE]) {
    yield row(x);
    for (let i = 0; i < count; i++) yield row(0).with(i, x);
  }
}

// Immediately below and above a normal power of two the spacing differs by
// a factor of two. Math.log2 can round either neighbour to the same exponent.
function* powerSamples() {
  for (let k = 0; k <= 53; k++) {
    const power = 2 ** k;
    yield [power * (1 - Number.EPSILON / 2)];
    yield [power * (1 + Number.EPSILON)];
  }
}

export function numericSample(fn: Fn) {
  const post = fn.ensures[0],
    ret = fn.body[0];
  if (
    fn.ensures.length !== 1 ||
    fn.body.length !== 1 ||
    ret.kind !== 'return' ||
    fn.sort !== 'float64' ||
    fn.params.length > 8 ||
    !fn.params.length ||
    fn.params.some((p) => p.sort !== 'float64')
  )
    return;
  if (ret.expr.kind !== 'binary') return;
  const power = ret.expr.op === '**' && fn.params.length === 1;
  if (!power && !['+', '-', '*', '/'].includes(ret.expr.op)) return;
  const env = new Map<string, number>();
  for (const values of power ? powerSamples() : samples(fn.params.length)) {
    fn.params.forEach(({ name }, i) => env.set(name, values[i]!));
    if (!fn.requires.every((e) => evaluate(e, env) === true)) continue;
    const result = evaluate(ret.expr, env, power ? new Map() : undefined);
    if (typeof result !== 'number') return;
    env.set(post.result, result);
    if (evaluate(post.expr, env) === false) return { row: values, result: power ? result : undefined };
  }
}

type End = { at: Stmt; value: Scalar } | 'next' | 'break' | 'continue' | undefined;
function run(body: Stmt[], env: Scope, arrays: Arrays, budget: Budget): End {
  const read = (e: Expr) => evaluate(e, env, arrays, budget);
  const block = (stmts: Stmt[]) => run(stmts, env, arrays, budget);
  for (const s of body) {
    if (--budget.left < 0) return;
    if (s.kind === 'assert') continue;
    if (s.kind === 'break' || s.kind === 'continue') return s.kind;
    if (s.kind === 'switch') {
      const end = block(s.body);
      if (end !== 'next' && end !== 'break') return end;
      continue;
    }
    if (s.kind === 'while') {
      for (;;) {
        const test = read(s.test);
        if (typeof test !== 'boolean') return;
        if (!test) break;
        // The normal body already ends in the update. Only continue skips it.
        let end = block(s.body);
        if (end === 'continue') end = block(s.update);
        if (end === 'break') break;
        if (end !== 'next') return end;
      }
      continue;
    }
    if (s.kind === 'if') {
      const test = read(s.test);
      if (typeof test !== 'boolean') return;
      const end = block(test ? s.yes : s.else);
      if (end !== 'next') return end;
      continue;
    }
    if (s.kind === 'return') {
      const value = read(s.expr);
      return value === undefined ? undefined : { at: s, value };
    }
    if (s.kind !== 'const' && s.kind !== 'let' && s.kind !== 'assign') return;
    const value = read(s.expr);
    if (value === undefined) return;
    env.set(s.name, value);
  }
  return 'next';
}

/** The limits in the preconditions, and the parameters that they say are integers. */
function limitsOf(fn: Fn) {
  const integers = new Set(fn.params.flatMap(({ name, sort }) => (sort === 'number' ? [name] : [])));
  const side = (e: Expr): Side | undefined => {
    if (e.kind === 'binary') return combine(e.op, side(e.left), side(e.right));
    if (e.kind === 'math' && e.method === 'abs' && e.args.length === 1) return combine('abs', side(e.args[0]!));
    if (e.kind === 'unary' && e.op === '-') {
      const value = side(e.operand);
      return typeof value === 'number' ? -value : combine('*', -1, value);
    }
    if (e.kind === 'convert') return side(e.operand);
    if (e.kind === 'var') return e.name;
    const value = evaluate(e, new Map());
    return typeof value === 'number' ? value : undefined;
  };
  const visit = (e: Expr): ReturnType<typeof limitOf> => {
    if (e.kind === 'math' && e.method === 'isInteger' && e.args[0]!.kind === 'var') integers.add(e.args[0].name);
    if (e.kind !== 'binary') return [];
    return e.op === '&&' ? [...visit(e.left), ...visit(e.right)] : limitOf(side(e.left), e.op, side(e.right));
  };
  return { limits: fn.requires.flatMap(visit), integers };
}

function* rowsOf(fn: Fn): Generator<Value[]> {
  const { limits, integers } = limitsOf(fn);
  const names = fn.params.filter((p) => p.sort === 'float64' || p.sort === 'number').map((p) => p.name);
  const draw = numbersWithin(names, limits, integers);
  const texts = new Set(['', 'a', 'b']);
  const visit = (expr: Expr) => {
    if (expr.kind === 'literal' && typeof expr.value === 'string' && expr.value.length <= 64 && texts.size < 16)
      texts.add(expr.value);
    children(expr).forEach(visit);
  };
  fn.requires.forEach(visit);
  const strings = [...texts];
  let state = sampleSeed;
  const choose = (size: number) => Math.floor(((state = nextState(state)) / 2 ** 32) * size);
  const numbers = [0, 1, -1, 2, 3, 42];
  // A value just inside an integer boundary truncates toward zero.
  // Adding or subtracting a larger mask can round it over that boundary.
  if (fn.params.length === 1 && fn.params[0]!.sort === 'float64' && !integers.size) {
    for (const k of [1, 2, 4, 8, 16, 24, 31]) {
      const near = 2 ** k + 1 - 2 ** k * Number.EPSILON;
      yield [near];
      yield [-near];
    }
  }
  // Keep the numeric stream unchanged when a parameter of another type is added.
  for (let trial = 0; trial < 16_384; trial++) {
    const row = draw();
    let column = 0;
    yield fn.params.map(({ sort }) => {
      if (sort === 'boolean') return choose(2) === 1;
      if (sort === 'string') return strings[choose(strings.length)]!;
      if (isArray(sort))
        return Array.from({ length: choose(9) }, () => {
          if (sort === 'boolean[]') return choose(2) === 1;
          if (sort === 'string[]') return strings[choose(strings.length)]!;
          return numbers[choose(numbers.length)]!;
        });
      return row[column++]!;
    });
  }
}

/** At most one concrete violation per return. Missing inputs or unsupported operations give no answer. */
export function boundedSamples(fn: Fn, loc: Location, functions: Fn[] = []): { row: Value[]; result: number }[] {
  const posts = fn.ensures.filter(({ expr: { loc: at } }) => at.line === loc.line && at.column === loc.column);
  if (
    !posts.length ||
    !fn.params.length ||
    fn.params.length > 8 ||
    fn.fields ||
    fn.arrayResult ||
    !['float64', 'number'].includes(fn.sort) ||
    fn.params.some(
      (p) =>
        p.set ||
        p.name.includes('[]') ||
        !['float64', 'number', 'boolean', 'string', 'float64[]', 'number[]', 'boolean[]', 'string[]'].includes(p.sort),
    )
  )
    return [];
  const found = new Map<Stmt, { row: Value[]; result: number }>();
  const callees = new Map(functions.map((f) => [f.name, f]));
  for (const values of rowsOf(fn)) {
    const env: Scope = new Map(),
      arrays: Arrays = new Map();
    values.forEach((x, i) => {
      const name = fn.params[i]!.name;
      if (Array.isArray(x)) arrays.set(name, x);
      else env.set(name, x);
    });
    const budget = { left: 512, functions: callees, depth: 0 };
    if (!fn.requires.every((e) => evaluate(e, env, arrays, budget) === true)) continue;
    const end = run(fn.body, new Map(env), arrays, budget);
    if (typeof end !== 'object' || typeof end.value !== 'number' || found.has(end.at)) continue;
    if (posts.some((post) => evaluate(post.expr, new Map(env).set(post.result, end.value), arrays, budget) === false))
      found.set(end.at, { row: values, result: end.value });
  }
  return [...found.values()];
}
