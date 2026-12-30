import { findCounterexample } from './generated-inputs.js';
import { arrayName, identities, type Expr, type Fn } from './ir.js';
import { evaluate } from './numeric-samples.js';

type Input = { arrays: Map<string, number[]>; scalars: Map<string, number> };
type Bounds = { min?: number; max?: number };

// Collect literal endpoints from conjunctions over a numeric field. Other
// constraints are checked on the complete input, including the selected index.
function fieldBounds(requires: Expr[]) {
  const bounds = new Map<string, Bounds>();
  const strip = (e: Expr): Expr => (e.kind === 'convert' ? strip(e.operand) : e);
  const visit = (e: Expr) => {
    if (e.kind === 'iterate' && e.method === 'every') {
      visit(e.body);
      return;
    }
    if (e.kind !== 'binary') return;
    if (e.op === '&&') {
      visit(e.left);
      visit(e.right);
      return;
    }
    for (const reverse of [false, true]) {
      const field = strip(reverse ? e.right : e.left);
      if (field.kind !== 'index') continue;
      const value = evaluate(reverse ? e.left : e.right, new Map());
      if (typeof value !== 'number' || !Number.isSafeInteger(value)) continue;
      const b = bounds.get(field.name) ?? {};
      const op = reverse ? e.op.replace(/[<>]/, (c) => (c === '<' ? '>' : '<')) : e.op;
      if (op === '>' || op === '>=' || op === '===') b.min = Math.max(b.min ?? -Infinity, value + Number(op === '>'));
      if (op === '<' || op === '<=' || op === '===') b.max = Math.min(b.max ?? Infinity, value - Number(op === '<'));
      bounds.set(field.name, b);
    }
  };
  requires.forEach(visit);
  return bounds;
}

// A record array has one column per field and an identity column. Generate
// all columns at the same length and choose scalar indices from that length.
export function recordSample(fn: Fn, random: boolean): Input | undefined {
  const ret = fn.body[0];
  const post = fn.ensures[0];
  if (
    fn.params.length > 8 ||
    fn.body.length !== 1 ||
    ret?.kind !== 'return' ||
    fn.ensures.length !== 1 ||
    (fn.sort !== 'float64' && fn.sort !== 'number')
  )
    return;
  const first = fn.params.find((p) => p.name.includes('[].'));
  if (!first) return;
  const root = arrayName(first.name);
  const id = identities(root);
  const columns: string[] = [];
  const indices: string[] = [];
  for (const { name, sort } of fn.params) {
    if (name === id) continue;
    if (sort === 'float64' || sort === 'number') indices.push(name);
    else if ((sort === 'float64[]' || sort === 'number[]') && arrayName(name) === root) columns.push(name);
    else return;
  }
  const bounds = fieldBounds(fn.requires);
  const fields = columns.map((name) => {
    const b = bounds.get(name);
    const min = b?.min ?? Math.min(-1, (b?.max ?? 1) - 1);
    const max = b?.max ?? Math.max(1, min + 1);
    return { name, min, max };
  });
  if (fields.some(({ min, max }) => !Number.isSafeInteger(min) || !Number.isSafeInteger(max) || max < min)) return;
  let attempt = 0;
  return findCounterexample(
    (integer) => {
      const n = attempt++;
      const length = random ? integer(0, 8) : Math.floor(n / 4);
      const arrays = new Map<string, number[]>();
      arrays.set(
        id,
        Array.from({ length }, (_, i) => i),
      );
      for (const { name, min, max } of fields) {
        arrays.set(
          name,
          Array.from({ length }, (_, i) => {
            if (random) return integer(min, Math.min(max, min + 0xffffffff));
            return n % 4 >= 2 && i === length - 1 ? max : min;
          }),
        );
      }
      const scalars = new Map<string, number>();
      for (const key of indices) {
        const end = Math.max(0, length - 1);
        scalars.set(key, random ? integer(0, end) : n % 2 ? end : 0);
      }
      return { arrays, scalars };
    },
    ({ arrays, scalars }) => {
      const result = evaluate(ret.expr, scalars, arrays);
      if (typeof result !== 'number') return true;
      return evaluate(post.expr, new Map(scalars).set(post.result, result), arrays) !== false;
    },
    {
      numRuns: random ? 64 : 36,
      accepts: ({ arrays, scalars }) => fn.requires.every((e) => evaluate(e, scalars, arrays) === true),
    },
  )?.input;
}
