import type { Expr, Fn } from './ir.js';
import { sampleSeed } from './generated-inputs.js';
import { nextState } from './verified-sampling.js';

// Evaluate numeric expressions over scalars and optional record columns.
// These values only suggest inputs. The original obligation must confirm them.
export function evaluate(
  e: Expr,
  env: Map<string, number>,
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
    if (e.kind === 'math' && e.method === 'isInteger') {
      const n = evaluate(e.args[0]!, env, arrays, insideIteration);
      return typeof n === 'number' ? Number.isInteger(n) : undefined;
    }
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
  }
}

function* samples(count: number, random: boolean) {
  const row = (x: number) => Array<number>(count).fill(x);
  if (!random) {
    for (const x of [Infinity, -Infinity, NaN, 1, -1, -0, 0, Number.MAX_VALUE, Number.MIN_VALUE]) {
      yield row(x);
      for (let i = 0; i < count; i++) yield row(0).with(i, x);
    }
    return;
  }
  let state = sampleSeed;
  const next = () => (state = nextState(state)) / 2 ** 32;
  for (let i = 0; i < 256; i++) {
    const x = next();
    yield row(x).map(() =>
      i % 4 === 0 ? x : i % 2 === 0 ? next() : (2 * next() - 1) * 2 ** (Math.floor(next() * 2098) - 1074),
    );
  }
}

export function numericSample(fn: Fn, random: boolean) {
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
  if (!random && (ret.expr.kind !== 'binary' || !['+', '-', '*', '/'].includes(ret.expr.op))) return;
  const env = new Map<string, number>();
  for (const values of samples(fn.params.length, random)) {
    fn.params.forEach(({ name }, i) => env.set(name, values[i]!));
    if (!fn.requires.every((e) => evaluate(e, env) === true)) continue;
    const result = evaluate(ret.expr, env);
    if (typeof result !== 'number') return;
    env.set(post.result, result);
    if (evaluate(post.expr, env) === false) return values;
  }
}
