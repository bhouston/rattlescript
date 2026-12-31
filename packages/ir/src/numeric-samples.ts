import type { Expr, Fn, Location, Stmt } from './ir.js';
import { type Side, combine, limitOf, numbersWithin } from './generated-inputs.js';

/** Methods whose exact result ECMAScript defines. */
const exact: Record<string, (...args: number[]) => number | boolean> = {
  ...Object.fromEntries(
    (['abs', 'ceil', 'floor', 'fround', 'max', 'min', 'round', 'sign', 'sqrt', 'trunc'] as const).map((name) => [
      name,
      Math[name],
    ]),
  ),
  isFinite: Number.isFinite,
  isInteger: Number.isInteger,
  isNaN: Number.isNaN,
  isSafeInteger: Number.isSafeInteger,
};

// Evaluate numeric expressions over scalars and optional record columns.
// These values only suggest inputs. The original obligation must confirm them.
export function evaluate(
  e: Expr,
  env: Map<string, number | boolean>,
  arrays?: Map<string, number[]>,
  insideIteration = false,
): number | boolean | undefined {
  if (arrays) {
    if (e.kind === 'conditional') {
      const test = evaluate(e.test, env, arrays, insideIteration);
      return typeof test === 'boolean' ? evaluate(test ? e.yes : e.else, env, arrays, insideIteration) : undefined;
    }
    if (e.kind === 'length') return arrays.get(e.name)?.length;
    if (e.kind === 'index') {
      const i = evaluate(e.index, env, arrays, insideIteration);
      return typeof i === 'number' ? arrays.get(e.name)?.[i] : undefined;
    }
    if (e.kind === 'convert' && e.target === 'number') {
      const n = evaluate(e.operand, env, arrays, insideIteration);
      return typeof n === 'number' && Number.isSafeInteger(n) ? n : undefined;
    }
    if (e.kind === 'math' && !e.spread && Object.hasOwn(exact, e.method)) {
      const values = e.args.map((arg) => evaluate(arg, env, arrays, insideIteration));
      return values.every((x) => typeof x === 'number') ? exact[e.method]!(...values) : undefined;
    }
    if (e.kind === 'unary' && e.op === '!') {
      const value = evaluate(e.operand, env, arrays, insideIteration);
      return typeof value === 'boolean' ? !value : undefined;
    }
    if (e.kind === 'literal' && typeof e.value === 'boolean') return e.value;
    if (e.kind === 'iterate' && e.method === 'every') {
      // Do not expand nested array iterations while probing a candidate.
      if (insideIteration) return;
      const values = arrays.get(e.name);
      if (!values) return;
      for (const [i, value] of values.entries()) {
        const local = new Map(env).set(e.element, value);
        if (e.position) local.set(e.position, i);
        const holds = evaluate(e.body, local, arrays, true);
        if (holds !== true) return holds === false ? false : undefined;
      }
      return true;
    }
  }
  if (e.kind === 'var') return env.get(e.name);
  if (e.kind === 'literal' && typeof e.value === 'number') return e.value;
  if (e.kind === 'convert' && e.target === 'float64') return evaluate(e.operand, env, arrays, insideIteration);
  if (e.kind === 'unary' && e.op === '-') {
    const value = evaluate(e.operand, env, arrays, insideIteration);
    if (typeof value === 'number') return -value;
  }
  if (e.kind !== 'binary') return;
  const a = evaluate(e.left, env, arrays, insideIteration),
    b = evaluate(e.right, env, arrays, insideIteration);
  if (typeof a === 'boolean' && typeof b === 'boolean') {
    if (e.op === '&&') return a && b;
    if (e.op === '||') return a || b;
  }
  if (typeof a !== 'number' || typeof b !== 'number') return;
  switch (e.op) {
    case '+':
      return a + b;
    case '-':
      return a - b;
    case '*':
      return a * b;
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
    case '===':
      return a === b;
    case '!==':
      return a !== b;
    case 'is':
      return Object.is(a, b);
  }
}

function* samples(count: number) {
  const row = (x: number) => Array<number>(count).fill(x);
  for (const x of [Infinity, -Infinity, NaN, 1, -1, -0, 0, Number.MAX_VALUE, Number.MIN_VALUE]) {
    yield row(x);
    for (let i = 0; i < count; i++) yield row(0).with(i, x);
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
  if (ret.expr.kind !== 'binary' || !['+', '-', '*', '/'].includes(ret.expr.op)) return;
  const env = new Map<string, number>();
  for (const values of samples(fn.params.length)) {
    fn.params.forEach(({ name }, i) => env.set(name, values[i]!));
    if (!fn.requires.every((e) => evaluate(e, env) === true)) continue;
    const result = evaluate(ret.expr, env);
    if (typeof result !== 'number') return;
    env.set(post.result, result);
    if (evaluate(post.expr, env) === false) return values;
  }
}

/** Run statements without a loop. Returns the `return` that ends them, or undefined for a statement that has no value here. */
function run(
  body: Stmt[],
  env: Map<string, number | boolean>,
): { at: Stmt; value: number | boolean } | 'next' | undefined {
  for (const s of body) {
    // The solver checks an assertion on its own.
    if (s.kind === 'assert') continue;
    if (s.kind === 'if') {
      const test = evaluate(s.test, env, new Map());
      if (typeof test !== 'boolean') return;
      const end = run(test ? s.yes : s.else, env);
      if (end !== 'next') return end;
      continue;
    }
    if (s.kind === 'return') {
      const value = evaluate(s.expr, env, new Map());
      return value === undefined ? undefined : { at: s, value };
    }
    if (s.kind !== 'const' && s.kind !== 'let' && s.kind !== 'assign') return;
    const value = evaluate(s.expr, env, new Map());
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

/** The rows of the last function, because each of its postconditions uses them. */
let drawn: { fn: Fn; rows: number[][] } | undefined;
/** Inputs for which the preconditions hold. */
function rowsOf(fn: Fn): number[][] {
  if (drawn?.fn === fn) return drawn.rows;
  const { limits, integers } = limitsOf(fn);
  const names = fn.params.map((p) => p.name);
  const draw = numbersWithin(names, limits, integers);
  const rows = Array.from({ length: 16_384 }, draw).filter((row) => {
    const env = new Map(row.map((x, i) => [names[i]!, x]));
    return fn.requires.every((e) => evaluate(e, env, new Map()) === true);
  });
  drawn = { fn, rows };
  return rows;
}

/**
 * Inputs inside the limits of the preconditions for which the postcondition at `loc` fails when the statements run, at
 * most one for each `return`.
 */
export function boundedSamples(fn: Fn, loc: Location): number[][] {
  const posts = fn.ensures.filter(({ expr: { loc: at } }) => at.line === loc.line && at.column === loc.column);
  if (
    !posts.length ||
    !fn.params.length ||
    fn.params.length > 8 ||
    fn.fields ||
    ![fn.sort, ...fn.params.map((p) => p.sort)].every((sort) => sort === 'float64' || sort === 'number')
  )
    return [];
  const found = new Map<Stmt, number[]>();
  for (const values of rowsOf(fn)) {
    const env = new Map<string, number | boolean>(values.map((x, i) => [fn.params[i]!.name, x]));
    const end = run(fn.body, new Map(env));
    // The same statement can have a value on another path.
    if (!end || end === 'next' || found.has(end.at)) continue;
    if (posts.some((post) => evaluate(post.expr, new Map(env).set(post.result, end.value), new Map()) === false))
      found.set(end.at, values);
  }
  return [...found.values()];
}
