import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test, vi } from 'vitest';
import * as frontend from '../packages/core/src/frontend.js';
import type { Expr, Fn, Stmt } from '../packages/core/src/ir.js';
import { compile } from '../packages/core/src/verify.js';

// Independent executable semantics for the small numeric subset exercised below.
// Reject unfamiliar nodes and out-of-bounds reads, even if JS would yield undefined.
function evaluate(fn: Fn, ...args: (number | number[])[]) {
  const inputs = new Map(fn.params.map(({ name }, i) => [name, args[i]] as const));
  function array(name: string) {
    const value = inputs.get(name);
    if (!Array.isArray(value)) throw Error(name);
    return value;
  }
  function number(expr: Expr) {
    const value = read(expr);
    if (typeof value !== 'number') throw Error(expr.kind);
    return value;
  }
  function read(expr: Expr): number | boolean {
    switch (expr.kind) {
      case 'literal':
        if (typeof expr.value === 'number' || typeof expr.value === 'boolean') return expr.value;
        break;
      case 'var': {
        const value = inputs.get(expr.name);
        if (typeof value === 'number') return value;
        break;
      }
      case 'length':
        return array(expr.name).length;
      case 'index': {
        const value = array(expr.name)[number(expr.index)];
        if (value === undefined) throw Error('unguarded read');
        return value;
      }
      case 'convert':
        if (expr.target === 'float64') return number(expr.operand);
        break;
      case 'unary':
        if (expr.op === '-') return -number(expr.operand);
        break;
      case 'binary':
        if (expr.op === '&&') return read(expr.left) && read(expr.right);
        if (expr.op === '>') return number(expr.left) > number(expr.right);
        break;
      case 'math':
        if (expr.method === 'min') return Math.min(...expr.args.map(number));
        if (expr.method === 'max') return Math.max(...expr.args.map(number));
      default:
        break;
    }
    throw Error('Unexpected expression ' + JSON.stringify(expr));
  }
  function run(body: Stmt[]): number | undefined {
    for (const stmt of body) {
      if (stmt.kind === 'return') return number(stmt.expr);
      if (stmt.kind !== 'if') throw Error(stmt.kind);
      const result = run(read(stmt.test) ? stmt.yes : stmt.else);
      if (result !== undefined) return result;
    }
  }
  const result = run(fn.body);
  if (result === undefined) throw Error('Missing return');
  return result;
}

async function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'rattlescript-differential-'));
  const lower = vi.spyOn(frontend, 'lower');
  try {
    const file = join(dir, 'numeric.rts');
    writeFileSync(
      file,
      `
      export function pick(a: readonly float64[], b: readonly float64[]): float64 {
        if (a.length > 0 && a[0] > 0 && b.length > 0) return b[0];
        return -0;
      }
      export function clamp(x: float64, low: float64, high: float64): float64 {
        return Math.max(low, Math.min(high, x));
      }
    `,
    );
    const result = await compile([file]);
    expect(result.diagnostics).toEqual([]);
    const functions: Fn[] = lower.mock.results.flatMap((r) => r.value.functions);
    return { javascript: result.outputs[0].javascript, functions };
  } finally {
    lower.mockRestore();
    rmSync(dir, { recursive: true, force: true });
  }
}

const execute = (js: string) => import(/* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(js));

test('bounded IR and emitted JS agree on guarded reads, aliases and Three.js clamp', async () => {
  const { javascript, functions } = await fixture();
  const emitted = await execute(javascript);
  const pick = functions.find((fn) => fn.name === 'pick')!;
  const clamp = functions.find((fn) => fn.name === 'clamp')!;
  const path = pathToFileURL(resolve('submodules/three.js/src/math/MathUtils.js')).href;
  const three = await import(/* @vite-ignore */ path);
  const values = [-Infinity, -1, -0, 0, Number.MIN_VALUE, 1, Infinity, NaN];
  for (const x of values)
    for (const low of values)
      for (const high of values) {
        const expected = evaluate(clamp, x, low, high);
        expect(emitted.clamp(x, low, high)).toBe(expected);
        expect(three.clamp(x, low, high)).toBe(expected);
      }

  // The Cartesian product includes the very same array in both positions.
  const arrays = [[], ...values.map((x) => [x])];
  const cases = arrays.flatMap((a) => arrays.map((b) => ({ a, b, expected: evaluate(pick, a, b) })));
  const mismatches = (impl: typeof emitted.pick) =>
    cases.filter(({ a, b, expected }) => !Object.is(impl(a, b), expected));
  expect(mismatches(emitted.pick)).toEqual([]);
  const reversed = await execute(javascript.replace('a[0] > 0', 'a[0] <= 0'));
  expect(mismatches(reversed.pick)).toContainEqual({ a: [1], b: [0], expected: 0 });
});
