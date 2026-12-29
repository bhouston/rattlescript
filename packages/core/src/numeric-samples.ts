import type { Expr, Fn } from './ir.js';

import { nextState } from './verified-sampling.js';
export const sampleSeed = 114;

// Evaluate only scalar expressions. An unsupported term discards the sample.
// These values only suggest inputs. The original obligation must confirm them.
function evaluate(e: Expr, env: Map<string, number>): number | boolean | undefined {
  if (e.kind === 'var') return env.get(e.name);
  if (e.kind === 'literal' && typeof e.value === 'number') return e.value;
  if (e.kind === 'convert' && e.target === 'float64') return evaluate(e.operand, env);
  if (e.kind === 'unary' && e.op === '-') {
    const value = evaluate(e.operand, env);
    if (typeof value === 'number') return -value;
  }
  if (e.kind !== 'binary') return;
  const a = evaluate(e.left, env),
    b = evaluate(e.right, env);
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
