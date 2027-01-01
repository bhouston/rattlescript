// Functions inside a checked function, and functions that a call passes to a checked function (issue #491).
// Each form has a program that verifies and a twin with a wrong contract. The twin has to fail, and Node has to
// show that its contract is broken for real, so that neither result is an accident of the model.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { afterAll, expect, test } from 'vitest';
import { createVerificationSession, verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-local-functions-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let index = 0;
async function check(code: string, ext = 'ts', isolated = false) {
  const path = join(dir, `case${++index}.${ext}`);
  writeFileSync(path, code);
  const { verified, diagnostics } = await verify([path], { isolated });
  return { verified, diagnostics, messages: diagnostics.map((d) => d.message).join('\n') };
}

/** The exports of a module, as Node runs them. */
// oxlint-disable-next-line typescript/no-explicit-any -- the programs under test are untyped here
function run(code: string): Record<string, any> {
  const { outputText } = ts.transpileModule(code, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  new Function('exports', outputText)(exports);
  return exports;
}

const apply = `
/** @pure g
 * @ensures result === g(x) */
export function apply(g: (n: bigint) => bigint, x: bigint): bigint { return g(x); }
export function inc(n: bigint): bigint { return n + 1n; }
function mayThrow(x: bigint): bigint {
  if (x === 0n) throw new RangeError('zero');
  return x;
}
`;

/** A function `f`, what it guarantees, a guarantee that it breaks, and arguments that show the difference. */
type Case = [title: string, f: string, right: string, wrong: string, args: unknown[], prelude?: string];
const cases: Case[] = [
  [
    'the example of the issue',
    'f(n: bigint): bigint { const inc = (k: bigint): bigint => k + 1n; return inc(n); }',
    'result === n + 1n',
    'result === n',
    [1n],
  ],
  [
    'a const and a parameter that it reads',
    'f(n: bigint, d: bigint): bigint { const e = d * 2n; const add = (k: bigint): bigint => k + e + d; return add(n); }',
    'result === n + 3n * d',
    'result === n + d',
    [1n, 1n],
  ],
  [
    'a let that changes before the call',
    'f(n: bigint): bigint { let d = 1n; const add = (k: bigint): bigint => k + d; d = 2n; return add(n); }',
    'result === n + 2n',
    'result === n + 1n',
    [0n],
  ],
  [
    'a var that changes before the call',
    'f(n: bigint): bigint { var d = 1n; const add = (k: bigint): bigint => k + d; d = 2n; return add(n); }',
    'result === n + 2n',
    'result === n + 1n',
    [0n],
  ],
  [
    'a function made in each turn of a loop over a var',
    `f(): bigint {
      let s = 0n;
      /** @invariant i >= 0n && i <= 3n && s === i * (i - 1n) / 2n
       *  @decreases 3n - i */
      for (var i = 0n; i < 3n; i++) { const own = (): bigint => i; s = s + own(); }
      return s;
    }`,
    'result === 3n',
    'result === 9n',
    [],
  ],
  [
    'a local function with statements captures a readonly set parameter',
    'f(keys: ReadonlySet<string>, x: string): boolean { const included = (key: string): boolean => { const n = keys.size; return n > 0 && keys.has(key); }; return included(x); }',
    'result === keys.has(x)',
    'result === false',
    [new Set(['key']), 'key'],
  ],
  [
    'a function declaration below its call',
    'f(n: bigint): bigint { return inc(n); function inc(k: bigint): bigint { return k + 1n; } }',
    'result === n + 1n',
    'result === n',
    [1n],
  ],
  [
    'a function expression',
    'f(n: bigint): bigint { const inc = function (k: bigint): bigint { return k + 1n; }; return inc(n); }',
    'result === n + 1n',
    'result === n',
    [1n],
  ],
  [
    'an arrow function that is called at once',
    'f(n: bigint): bigint { return ((k: bigint) => k + 1n)(n); }',
    'result === n + 1n',
    'result === n',
    [1n],
  ],
  [
    'calls in a loop of a function that reads what the loop changes',
    `f(n: bigint): bigint {
      let s = 0n;
      const next = (): bigint => s + 1n;
      /** @invariant i >= 0n && (i <= n || n < 0n) && s === i
       *  @decreases n - i */
      for (let i = 0n; i < n; i++) { s = next(); }
      return s;
    }`,
    'n < 0n || result === n',
    'result === 0n',
    [3n],
  ],
  [
    'a function made in each turn of a loop',
    `f(): bigint {
      let s = 0n;
      /** @invariant i >= 0n && i <= 3n && s === i * (i - 1n) / 2n
       *  @decreases 3n - i */
      for (let i = 0n; i < 3n; i++) { const own = (): bigint => i; s = s + own(); }
      return s;
    }`,
    'result === 3n',
    'result === 9n',
    [],
  ],
  [
    'a name that hides the one which the function reads',
    'f(n: bigint): bigint { const d = 1n; const add = (k: bigint): bigint => k + d; { const d = 100n; return add(n) + d; } }',
    'result === n + 101n',
    'result === n + 200n',
    [0n],
  ],
  [
    'a function that calls another one',
    'f(): bigint { const inc = (k: bigint): bigint => k + 1n; const two = (k: bigint): bigint => inc(inc(k)); return two(two(0n)); }',
    'result === 4n',
    'result === 2n',
    [],
  ],
  [
    'a body with statements',
    'f(n: bigint): bigint { const cap = (k: bigint): bigint => { const t = k * 2n; if (t > 9n) return 9n; return t; }; return cap(n); }',
    'result === (n * 2n > 9n ? 9n : n * 2n)',
    'result === n * 2n',
    [5n],
  ],
  [
    'a function declaration with statements below its call',
    'f(n: bigint): bigint { return cap(n); function cap(k: bigint): bigint { const t = k * 2n; if (t > 9n) return 9n; return t; } }',
    'result === (n * 2n > 9n ? 9n : n * 2n)',
    'result === n * 2n',
    [5n],
  ],
  [
    'a function expression with statements',
    'f(n: bigint): bigint { const cap = function (k: bigint): bigint { let t = k; t = t * 2n; return t; }; return cap(n); }',
    'result === n * 2n',
    'result === n',
    [5n],
  ],
  [
    'an arrow function with statements that is called at once',
    'f(): bigint { return (() => { const a = 3n; const b = 4n; return a + b; })(); }',
    'result === 7n',
    'result === 8n',
    [],
  ],
  [
    'a division behind a test',
    'f(z: bigint): bigint { const part = (k: bigint): bigint => { if (k === 0n) return 0n; const q = 10n / k; return q; }; return part(z); }',
    'z === 0n ? result === 0n : result === 10n / z',
    'result === 1n',
    [0n],
  ],
  [
    'an early return in a loop',
    `f(n: bigint): bigint {
      function first(limit: bigint): bigint {
        for (let i = 0n; i < limit; i++) {
          invariant(i >= 0n && i <= 3n);
          decreases(limit - i);
          if (i >= 3n) return i;
        }
        return limit;
      }
      return first(n);
    }`,
    'result === (n > 3n ? 3n : n)',
    'result === n',
    [5n],
    "import { invariant, decreases } from '@verifyscript/core';",
  ],
  [
    'a let that changes between two calls of a function with statements',
    `f(): bigint {
      let d = 1n;
      const add = (k: bigint): bigint => { const t = k + d; return t; };
      const a = add(0n);
      d = 2n;
      const b = add(0n);
      return a + b;
    }`,
    'result === 3n',
    'result === 2n',
    [],
  ],
  [
    'a parameter with the name of a constant that the function around it has',
    'f(d: bigint): bigint { const next = (d: bigint): bigint => { const t = d + 1n; return t; }; return next(4n) + d - d; }',
    'result === 5n',
    'result === d + 1n',
    [7n],
  ],
  [
    'a parameter with the name of a constant that a called function reads',
    `f(x: bigint, y: bigint): bigint {
      const addY = (k: bigint): bigint => k + y;
      const run = (y: bigint): bigint => { const t = addY(y); return t; };
      return run(x);
    }`,
    'result === x + y',
    'result === x + x',
    [1n, 2n],
  ],
  [
    'a name in the body that hides the one which the body read',
    'f(): bigint { const d = 1n; const add = (k: bigint): bigint => { const a = d; { const d = 10n; return a + d + k; } }; return add(1n); }',
    'result === 12n',
    'result === 21n',
    [],
  ],
  [
    'a name at the call that hides the one which a body with statements reads',
    'f(): bigint { const d = 1n; const add = (k: bigint): bigint => { const t = k + d; return t; }; { const d = 100n; return add(0n) + d; } }',
    'result === 101n',
    'result === 200n',
    [],
  ],
  [
    'a local function with statements captures scalar record fields',
    'f(options: { readonly step: bigint; readonly add: boolean }, x: bigint): bigint { const move = (value: bigint): bigint => { const d = options.step; return options.add ? value + d : value - d; }; return move(x); }',
    'result === (options.add ? x + options.step : x - options.step)',
    'result === x',
    [{ step: 2n, add: true }, 1n],
  ],
  [
    'a function with statements that calls another one',
    `f(): bigint {
      const inc = (k: bigint): bigint => { const t = k + 1n; return t; };
      const two = (k: bigint): bigint => { const a = inc(k); return inc(a); };
      return two(two(0n));
    }`,
    'result === 4n',
    'result === 2n',
    [],
  ],
  [
    'functions with one expression and with statements that call each other',
    `f(x: bigint): bigint {
      const one = (k: bigint): bigint => k + 1n;
      const two = (k: bigint): bigint => { const a = one(k); return one(a); };
      const three = (k: bigint): bigint => two(k);
      return three(x);
    }`,
    'result === x + 2n',
    'result === x + 3n',
    [0n],
  ],
  [
    'a function with statements in a function with statements',
    `f(x: bigint): bigint {
      const d = 1n;
      function outer(k: bigint): bigint {
        const e = 2n;
        function inner(j: bigint): bigint { const s = j + d + e; return s; }
        const first = inner(k);
        return first + 3n;
      }
      return outer(x);
    }`,
    'result === x + 6n',
    'result === x + 5n',
    [0n],
  ],
  [
    'calls in a loop of a function with statements that reads what the loop changes',
    `f(): bigint {
      let s = 0n;
      const add = (k: bigint): bigint => { const t = s + k; return t; };
      /** @invariant i >= 0n && i <= 4n && s === i * (i - 1n) / 2n
       *  @decreases 4n - i */
      for (let i = 0n; i < 4n; i++) { s = add(i); }
      return s;
    }`,
    'result === 6n',
    'result === 5n',
    [],
  ],
  [
    'a function made in each turn of a loop, with statements',
    `f(): bigint {
      let r = 0n;
      /** @invariant j >= 0n && j <= 2n && (j === 0n || r === 5n)
       *  @decreases 2n - j */
      for (let j = 0n; j < 2n; j++) {
        const five = j - j + 5n;
        function get(): bigint { const t = five; return t; }
        r = get();
      }
      return r;
    }`,
    'result === 5n',
    'result === 0n',
    [],
  ],
  [
    'a function without a result that throws',
    `f(x: bigint): bigint {
      const refuse = (k: bigint): void => { if (k === 0n) throw new RangeError('zero'); };
      refuse(x + 1n - x);
      return x + 1n;
    }`,
    'result === x + 1n',
    'result === x',
    [0n],
  ],
  [
    'a function with statements that throws, in try',
    `f(x: bigint): bigint {
      const one = (k: bigint): bigint => { if (k === 0n) throw new RangeError('zero'); return 1n; };
      let r = 0n;
      try { r = one(x); } catch { r = 2n; }
      return r;
    }`,
    'result === 1n || result === 2n',
    'result === 1n',
    [0n],
  ],
  [
    'a function with statements that calls one which throws, in try',
    'f(x: bigint): bigint { const g = (k: bigint): bigint => { const t = mayThrow(k); return t - t + 1n; }; try { return g(x); } catch { return 2n; } }',
    'result === 1n || result === 2n',
    'result === 1n',
    [0n],
    apply,
  ],
  [
    'a result that can be undefined',
    'f(x: number): number | undefined { const g = (k: number): number | undefined => { if (k > 0) return 1; return; }; return g(x); }',
    'result === (x > 0 ? 1 : undefined)',
    'result === 1',
    [0],
  ],
  [
    'a value that can be null, which the body tests',
    'f(x: bigint | null): bigint { const g = (): bigint => { if (x === null) return 0n; return x; }; return g(); }',
    'result === (x === null ? 0n : x)',
    'result === 0n',
    [2n],
  ],
  [
    'a string',
    'f(s: string): string { const g = (t: string): string => { const u = t + "a"; return u + "b"; }; return g(s); }',
    'result === s + "ab"',
    'result === s + "ba"',
    [''],
  ],
  [
    'a parameter that the body changes',
    'f(): number { const g = (k: number): number => { k = k / 2; return k; }; return g(3); }',
    'result === 1.5',
    'result === 1',
    [],
  ],
  [
    'a local in the body that starts at an integer and gets any number',
    'f(): number { const g = (): number => { let r = 1; r *= 0.5; return r; }; return g(); }',
    'result === 0.5',
    'Number.isInteger(result)',
    [],
  ],
  [
    'a var in a body with statements',
    'f(): bigint { var d = 1n; const g = (k: bigint): bigint => { var t = k + d; return t; }; d = 2n; return g(1n); }',
    'result === 3n',
    'result === 2n',
    [],
  ],
  [
    'a module constant that a name hides at the call of a function with statements',
    'f(): bigint { const get = (): bigint => { const t = limit; return t; }; { const limit = 1n; return get() + limit; } }',
    'result === 11n',
    'result === 2n',
    [],
    'const limit = 10n;',
  ],
  [
    'a call as a statement, which can throw',
    'f(x: bigint): bigint { const check = (k: bigint): bigint => mayThrow(k); try { check(x); return 1n; } catch { return 2n; } }',
    'result === 1n || result === 2n',
    'result === 1n',
    [0n],
    apply,
  ],
  [
    'a module constant that a name hides at the call',
    'f(): bigint { const get = (): bigint => limit; { const limit = 1n; return get() + limit; } }',
    'result === 11n',
    'result === 2n',
    [],
    'const limit = 10n;',
  ],
  [
    'a function that throws, in try',
    'f(x: bigint): bigint { const g = (k: bigint): bigint => mayThrow(k); try { return g(x) - g(x) + 1n; } catch { return 2n; } }',
    'result === 1n || result === 2n',
    'result === 1n',
    [0n],
    apply,
  ],
  [
    'a function for every',
    `f(xs: readonly bigint[]): boolean {
      let t = 0n;
      const big = (x: bigint): boolean => x > t;
      t = 5n;
      return xs.every(big);
    }`,
    'result === xs.every((x) => x > 5n)',
    'result === xs.every((x) => x > 0n)',
    [[1n]],
  ],
  [
    'a function for some, filter and findIndex',
    `f(xs: readonly bigint[]): number {
      const big = (x: bigint): boolean => x > 5n;
      const found = xs.filter(big);
      return xs.some(big) ? xs.findIndex(big) + found.length : -1;
    }`,
    'result !== 0',
    'result === -1',
    [[9n]],
  ],
  [
    'a function for map',
    'f(xs: readonly bigint[]): bigint[] { const twice = (x: bigint): bigint => x * 2n; return xs.map(twice); }',
    'result.length === xs.length && forall(0, xs.length, (i) => result[i]! === xs[i]! * 2n)',
    'result.length === xs.length && forall(0, xs.length, (i) => result[i]! === xs[i]!)',
    [[1n]],
  ],
  [
    'a function for reduce',
    `f(xs: readonly bigint[]): bigint {
      const count = (n: bigint, x: bigint): bigint => { invariant(n >= 0n); return x > 0n ? n + 1n : n; };
      return xs.reduce(count, 0n);
    }`,
    'result >= 0n',
    'result === 0n',
    [[1n]],
    "import { invariant } from '@verifyscript/core';",
  ],
  [
    'a readonly array that a body with statements reads',
    'f(xs: readonly bigint[]): bigint { const g = (): bigint => { const t = xs.length ? xs[0]! : 0n; return t; }; return g(); }',
    'result === (xs.length ? xs[0]! : 0n)',
    'result === 0n',
    [[3n]],
  ],
  [
    'a readonly array as an argument of a function with statements',
    'f(xs: readonly bigint[]): bigint { const first = (ys: readonly bigint[]): bigint => { const t = ys.length ? ys[0]! : 0n; return t; }; return first(xs); }',
    'result === (xs.length ? xs[0]! : 0n)',
    'result === 0n',
    [[3n]],
  ],
  [
    'an expression with a readonly array argument and a captured array',
    'f(xs: readonly bigint[], ys: readonly bigint[]): bigint { const first = (a: readonly bigint[]): bigint => a.length && ys.length ? a[0]! - ys[0]! : 0n; return first(xs); }',
    'result === (xs.length && ys.length ? xs[0]! - ys[0]! : 0n)',
    'result === 0n',
    [[3n], [1n]],
  ],
  [
    'an inner call binds scalar, record, array and set captures in the same order',
    'f(xs: readonly bigint[], opts: {readonly step: bigint}, keys: ReadonlySet<bigint>, fallback: bigint): bigint { const g = (): bigint => { const v = xs.length ? xs[0]! : fallback; return keys.has(v) ? v + opts.step : v; }; return g(); }',
    'result === ((xs.length ? xs[0]! : fallback) + (keys.has(xs.length ? xs[0]! : fallback) ? opts.step : 0n))',
    'result === fallback',
    [[4n], { step: 2n }, new Set([4n]), 1n],
  ],
  [
    'a checked function as an argument',
    'f(x: bigint): bigint { return apply(inc, x); }',
    'result === x + 1n',
    'result === x + 2n',
    [0n],
    apply,
  ],
  [
    'an arrow function as an argument',
    'f(x: bigint, d: bigint): bigint { return apply((n) => n + d, x); }',
    'result === x + d',
    'result === x',
    [0n, 1n],
    apply,
  ],
  [
    'an argument that reads a let which changed',
    'f(x: bigint): bigint { let d = 1n; d = 5n; return apply((n) => n + d, x); }',
    'result === x + 5n',
    'result === x + 1n',
    [0n],
    apply,
  ],
  [
    'an argument that reads an element of an array',
    'f(x: bigint, xs: readonly bigint[]): bigint { return xs.length > 0 ? apply((n) => n + xs[0]!, x) : x; }',
    'result === x + (xs.length > 0 ? xs[0]! : 0n)',
    'result === x',
    [1n, [5n]],
    apply,
  ],
  [
    'an argument that reads the length of an array',
    'f(x: boolean, xs: readonly bigint[]): boolean { return test((b) => b && xs.length > 1, x); }',
    'result === (x && xs.length > 1)',
    'result === x',
    [true, [5n]],
    `/** @pure g
     * @ensures result === g(x) */
    export function test(g: (b: boolean) => boolean, x: boolean): boolean { return g(x); }`,
  ],
  [
    'an argument that reads an array with the name of an array of the callee',
    'f(xs: readonly bigint[], ys: readonly bigint[]): bigint { return xs.length > 0 && ys.length > 0 ? first(ys, (n) => n + xs[0]!) : 0n; }',
    'result === (xs.length > 0 && ys.length > 0 ? ys[0]! + xs[0]! : 0n)',
    'result === (xs.length > 0 && ys.length > 0 ? ys[0]! + ys[0]! : 0n)',
    [[1n], [2n]],
    `/** @pure g
     * @requires xs.length > 0
     * @ensures result === g(xs[0]!) */
    export function first(xs: readonly bigint[], g: (n: bigint) => bigint): bigint { return g(xs[0]!); }`,
  ],
  [
    'a function inside the function that reads an array, as an argument',
    'f(x: bigint, xs: readonly bigint[]): bigint { const add = (n: bigint): bigint => n + xs[0]!; return xs.length > 0 ? apply(add, x) : x; }',
    'result === x + (xs.length > 0 ? xs[0]! : 0n)',
    'result === x',
    [1n, [5n]],
    apply,
  ],
  [
    'a function inside the function as an argument',
    'f(x: bigint): bigint { const twice = (n: bigint): bigint => n * 2n; return apply(twice, x); }',
    'result === x * 2n',
    'result === x',
    [1n],
    apply,
  ],
  [
    'a function parameter that is passed on',
    'f(g: (n: bigint) => bigint, x: bigint): bigint { return apply(g, apply(g, x)); }',
    'result === g(g(x))',
    'result === g(x)',
    [(n: bigint) => n + 1n, 0n],
    apply,
  ],
  [
    'a function that is passed on twice',
    'f(x: bigint): bigint { return twice(inc, x); }',
    'result === x + 2n',
    'result === x + 3n',
    [0n],
    `${apply}
    /** @pure g
     * @ensures result === g(g(x)) */
    export function twice(g: (n: bigint) => bigint, x: bigint): bigint { return apply(g, apply(g, x)); }`,
  ],
  [
    'a callee whose body the caller uses',
    'f(x: bigint): bigint { return thrice((n) => n + 1n, x); }',
    'result === 3n * (x + 1n)',
    'result === 3n * x',
    [0n],
    `/** @pure g */
    export function thrice(g: (n: bigint) => bigint, x: bigint): bigint {
      let s = 0n;
      /** @invariant i >= 0n && i <= 3n && s === i * g(x)
       *  @decreases 3n - i */
      for (let i = 0n; i < 3n; i++) s = s + g(x);
      return s;
    }`,
  ],
  [
    'a function of a type parameter',
    'f(xs: readonly number[]): boolean { return some(xs, (x) => x > 0); }',
    'result === xs.some((x) => x > 0)',
    'result === xs.some((x) => x > 1)',
    [[1]],
    `/** @pure test
     * @ensures result === xs.some((x, i) => test(x, i)) */
    export function some<T>(xs: readonly T[], test: (x: T, i: number) => boolean): boolean {
      /** @invariant i >= 0 && i <= xs.length
       *  @invariant forall(0, i, (k) => !test(xs[k]!, k)) */
      for (let i = 0; i < xs.length; i++) {
        if (test(xs[i]!, i)) return true;
      }
      return false;
    }`,
  ],
  [
    'a function of a type parameter that is passed on',
    'f(s: string): string { return four((t) => t + "a", s); }',
    'result === s + "aaaa"',
    'result === s + "aa"',
    [''],
    `/** @pure g
     * @ensures Object.is(result, g(g(x))) */
    export function two<T>(g: (x: T) => T, x: T): T { return g(g(x)); }
    /** @pure g
     * @ensures Object.is(result, g(g(g(g(x))))) */
    export function four<T>(g: (x: T) => T, x: T): T { return two(g, two(g, x)); }`,
  ],
  [
    'a callee that relies on equal results for equal arguments',
    'f(x: bigint): bigint { return zero((n) => n * n, x) + 1n; }',
    'result === 1n',
    'result === 0n',
    [3n],
    `/** @pure g
     * @ensures result === 0n */
    export function zero(g: (n: bigint) => bigint, x: bigint): bigint { return g(x) - g(x); }`,
  ],
  [
    'a number that can be NaN',
    'f(x: number): number { return same((n) => n / 0, x); }',
    'Object.is(result, x / 0)',
    'result === x / 0',
    [0],
    `/** @pure g
     * @ensures Object.is(result, g(x)) */
    export function same(g: (n: number) => number, x: number): number { return g(x); }`,
  ],
];

const program = ([, f, , , , prelude = '']: Case, ensures: string) =>
  `import { forall } from '@verifyscript/core';\n${prelude}\n/** ${f.startsWith('f(g') ? '@pure g\n * ' : ''}@ensures ${ensures} */\nexport function ${f}\n`;

/** Whether a guarantee holds for the result that Node gives. */
function holds(c: Case, ensures: string): boolean {
  const [declaration] = ts.createSourceFile('f.ts', `function ${c[1]}`, ts.ScriptTarget.ES2022, true).statements;
  const names = (declaration as ts.FunctionDeclaration).parameters.map((p) => p.name.getText());
  const helpers = `const invariant = (x: boolean) => x;
    const decreases = (x: bigint) => x;
    function forall(from: number, to: number, test: (i: number) => boolean) {
      for (let i = from; i < to; i++) if (!test(i)) return false;
      return true;
    }`;
  const prelude = (c[5] ?? '').replace(/^import .*$/m, '');
  const guarantee = `export function holds(result: any, ${names.map((name) => `${name}: any`).join(', ')}) { return ${ensures}; }`;
  const { f, holds: test } = run(`${helpers}\n${prelude}\nexport function ${c[1]}\n${guarantee}`);
  return test(f(...c[4]), ...c[4]);
}

test.each(cases)('verifies %s', async (...c) => {
  const { verified, messages } = await check(program(c, c[2]));
  expect(messages).toBe('');
  expect(verified).toContain('f');
  expect(holds(c, c[2])).toBe(true);
});

test.each(cases)('finds a wrong guarantee of %s', async (...c) => {
  const { verified, diagnostics } = await check(program(c, c[3]));
  expect(verified).not.toContain('f');
  const [failure] = diagnostics;
  expect(diagnostics).toHaveLength(1);
  expect(failure!.message).toContain('Postcondition failed');
  expect(failure!.counterexample).toBeDefined();
  expect(holds(c, c[3])).toBe(false);
});

test('a function that is declared below runs where it is called, before a later call that throws', async () => {
  const body = (sum: string) => `${apply}
    /** @ensures result === 10n / x + x */
    export function f(x: bigint): bigint {
      ${sum}
      function h(k: bigint): bigint { return 10n / k; }
    }`;
  // The call of mayThrow does not return for 0, and what comes after it can rely on that.
  const { verified, messages } = await check(body('const y = mayThrow(x); return h(y) + y;'));
  expect(messages).toBe('');
  expect(verified).toContain('f');
  const early = await check(body('return h(x) + mayThrow(x);'));
  expect(early.verified).not.toContain('f');
  expect(early.messages).toBe('Division by zero');
  expect(early.diagnostics[0]!.counterexample).toEqual({ x: '0' });
  expect(() => run(body('return h(x) + mayThrow(x);')).f(0n)).toThrow('Division by zero');
});

test('a body with statements that can throw is checked at each call', async () => {
  const source = (call: string) => `
    /** @ensures true */
    export function f(z: bigint): bigint {
      const part = (k: bigint): bigint => { if (k < 0n) return 0n; const q = 10n / k; return q; };
      return ${call};
    }`;
  const wrong = await check(source('part(z)'));
  expect(wrong.verified).not.toContain('f');
  expect(wrong.messages).toBe('Division by zero');
  expect(wrong.diagnostics[0]!.counterexample).toEqual({ z: '0' });
  expect(() => run(source('part(z)')).f(0n)).toThrow('Division by zero');
  // The same body at a call that never gives it 0.
  const right = await check(source('part(z * z + 1n)'));
  expect(right.messages).toBe('');
  expect(right.verified).toContain('f');
  expect(run(source('part(z * z + 1n)')).f(0n)).toBe(10n);
});

test('the arguments of a function with statements run in the order of the source, before its body', async () => {
  const source = (call: string) => `${apply}
    /** @ensures true */
    export function f(z: bigint): bigint {
      const add = (a: bigint, b: bigint): bigint => { const t = a + b; return t; };
      const risky = (a: bigint): bigint => { const t = mayThrow(a); return t; };
      return ${call};
    }`;
  // The call of mayThrow does not return for 0, and what comes after it can rely on that.
  for (const call of ['add(mayThrow(z), 10n / z)', 'risky(z) + 10n / z', 'add(risky(z), 10n / z)']) {
    const right = await check(source(call));
    expect(right.messages).toBe('');
    expect(right.verified).toContain('f');
    expect(() => run(source(call)).f(0n)).toThrow('zero');
  }
  for (const call of ['add(10n / z, mayThrow(z))', '10n / z + risky(z)', 'add(10n / z, risky(z))']) {
    const wrong = await check(source(call));
    expect(wrong.verified).not.toContain('f');
    expect(wrong.messages).toBe('Division by zero');
    expect(wrong.diagnostics[0]!.counterexample).toEqual({ z: '0' });
    expect(() => run(source(call)).f(0n)).toThrow('Division by zero');
  }
});

test('a numeric type on a parameter or the result of a function with statements is proved at each call', async () => {
  const source = (g: string, call: string) => `import type { int } from '@verifyscript/core';
    /** @ensures true */
    export function f(x: number): number {
      const g = ${g};
      return ${call};
    }`;
  const whole = '(k: int): number => { const t = k + 1; return t; }';
  expect((await check(source(whole, 'g(2)'))).verified).toContain('f');
  const parameter = await check(source(whole, 'g(x)'));
  expect(parameter.verified).not.toContain('f');
  expect(parameter.messages).toContain('Conversion to int requires a safe integer');
  const result = await check(source('(k: number): int => { const t = k / 2; return t; }', 'g(3)'));
  expect(result.verified).not.toContain('f');
  expect(result.messages).toContain('Conversion to int requires a safe integer');
});

test('an integer that leaves the safe range in or around a function with statements is a float64', async () => {
  // 2 ** 53 + 1 is no float64, so the sum stays at 2 ** 53.
  const around = (claim: string) => `/** @ensures result === ${claim} */
    export function f(): number {
      let r = 9007199254740991;
      const next = (): number => { const t = r + 1; return t; };
      r = next();
      r = next();
      return r;
    }`;
  const inBody = (claim: string) => `/** @ensures result === ${claim} */
    export function f(): number {
      const g = (): number => { let r = 9007199254740991; r += 1; r += 1; return r; };
      return g();
    }`;
  for (const source of [around, inBody]) {
    const right = await check(source('9007199254740992'));
    expect(right.messages).toBe('');
    expect(right.verified).toEqual(['f']);
    const wrong = await check(source('9007199254740994'));
    expect(wrong.verified).toEqual([]);
    expect(wrong.messages).toBe('Postcondition failed');
    expect(run(source('0')).f()).toBe(2 ** 53);
  }
});

test('a JavaScript file takes the types of a function with statements from JSDoc', async () => {
  const source = (ensures: string) => `
    /**
     * @param {bigint} x
     * @returns {bigint}
     * @ensures ${ensures}
     */
    export function f(x) {
      /**
       * @param {bigint} k
       * @returns {bigint}
       */
      function cap(k) { if (k > 9n) return 9n; return k; }
      return cap(x);
    }`;
  expect(await check(source('result === (x > 9n ? 9n : x)'), 'js')).toMatchObject({ verified: ['f'], messages: '' });
  const wrong = await check(source('result === x'), 'js');
  expect(wrong.verified).toEqual([]);
  expect(wrong.messages).toContain('Postcondition failed');
  expect(run(source('true')).f(12n)).toBe(9n);
});

test('a function with statements has no contract of its own', async () => {
  const contract = await check(`
    /** @ensures result === x */
    export function f(x: bigint): bigint {
      /** @requires k > 0n
       * @ensures result === 5n */
      function g(k: bigint): bigint { const t = k; return t; }
      return g(x);
    }`);
  expect(contract.verified).toEqual([]);
  expect(contract.messages).toContain('@requires has no meaning inside a function body');
  const marker = await check(`import { requires } from '@verifyscript/core';
    /** @ensures result === x */
    export function f(x: bigint): bigint {
      function g(k: bigint): bigint { requires(k > 0n); const t = k; return t; }
      return g(x);
    }`);
  expect(marker.verified).toEqual([]);
  expect(marker.messages).toContain(`${inside} cannot have a contract`);
});

// A comment in a function with statements means the call that could stand in its place (issue #1027). `@@` is the place
// of the annotation. Node runs the form with calls, where a false condition throws.
const stubs = `function assert(c: boolean) { if (!c) throw new Error('false'); }
const invariant = assert;
function decreases(m: bigint) {}
`;
const marks = "import { assert, decreases, invariant } from '@verifyscript/core';\n";
const head = `/** @requires 0n <= n && n <= 10n
 * @ensures result >= 0n */
export function f(n: bigint): bigint {`;
type Stated = [title: string, kind: 'assert' | 'invariant', code: string, right: string, wrong: string, arg: bigint];
const stated: Stated[] = [
  [
    'an assertion before the closing brace of a block',
    'assert',
    `${head}
  const g = (k: bigint): bigint => {
    let r = k;
    if (k > 3n) {
      r = k - 1n;
      @@
    }
    return r;
  };
  return g(n);
}`,
    'r >= 3n',
    'r > 5n',
    4n,
  ],
  [
    'an assertion before the only statement of a function declaration',
    'assert',
    `${head}
  function g(k: bigint): bigint {
    @@
    return k;
  }
  return g(n);
}`,
    'k >= 0n',
    'k >= 1n',
    0n,
  ],
  [
    'an assertion before a statement after a case',
    'assert',
    `${head}
  const g = (k: bigint): bigint => {
    let r = 0n;
    switch (k) {
      case 1n:
        r = 1n;
        break;
      default:
        @@
        r = 3n;
    }
    return r;
  };
  return g(n);
}`,
    'k !== 1n',
    'k > 1n',
    0n,
  ],
  [
    'an assertion that holds at the first call only',
    'assert',
    `${head}
  const g = (k: bigint): bigint => {
    const r = k * 2n;
    @@
    return r;
  };
  const a = g(n + 1n);
  const b = g(n);
  return a + b;
}`,
    'r >= 0n',
    'r > 0n',
    0n,
  ],
  [
    'an assertion about a variable of the function around it, which has changed between two calls',
    'assert',
    `${head}
  let t = 5n;
  const g = (k: bigint): bigint => {
    const r = k + t;
    @@
    return r;
  };
  const a = g(n);
  t = 0n;
  const b = g(n);
  return a + b;
}`,
    'r === k + t && t >= 0n',
    't === 5n',
    1n,
  ],
  [
    'an assertion about a local that hides a name of the function around it and of the module',
    'assert',
    `const LIMIT: bigint = 100n;
${head}
  const t: bigint = 100n;
  const g = (k: bigint): bigint => {
    const t = k;
    const LIMIT = k;
    @@
    return t + LIMIT;
  };
  return g(n) + t + LIMIT;
}`,
    't <= 10n && LIMIT <= 10n',
    't === 100n || LIMIT === 100n',
    1n,
  ],
  [
    'an assertion in a function that is called where it is written',
    'assert',
    `${head}
  return ((k: bigint): bigint => {
    const r = k + 1n;
    @@
    return r;
  })(n);
}`,
    'r >= 1n',
    'r >= 2n',
    0n,
  ],
  [
    'an assertion in a function inside a function inside a function',
    'assert',
    `${head}
  const g = (k: bigint): bigint => {
    const h = (j: bigint): bigint => {
      const r = j + k;
      @@
      return r;
    };
    const x = h(1n);
    return x;
  };
  return g(n);
}`,
    'r >= 1n',
    'r >= 2n',
    0n,
  ],
  [
    'an invariant and a measure of a loop',
    'invariant',
    `${head}
  const g = (k: bigint): bigint => {
    let i = 0n;
    @@
    while (i < k) {
      i = i + 1n;
    }
    return i;
  };
  return g(n);
}`,
    '0n <= i && i <= k',
    'i === 0n',
    2n,
  ],
];
/** The comment form and the call form of a case. An invariant has its measure with it, and its calls in the loop. */
function forms([, kind, code, , , ,]: Stated, condition: string, measure = 'k - i') {
  if (kind === 'assert')
    return {
      comment: code.replace('@@', `/** @assert ${condition} */`),
      call: code.replace('@@', `assert(${condition});`),
    };
  return {
    comment: code.replace('@@', `/** @invariant ${condition}\n * @decreases ${measure} */`),
    call: code
      .replace('@@', '')
      .replace('{\n      i =', `{ invariant(${condition}); decreases(${measure});\n      i =`),
  };
}

test.each(stated)('a comment in a function with statements: %s', async (...c) => {
  const [, , , right, wrong, arg] = c;
  const good = forms(c, right);
  const bad = forms(c, wrong);
  expect(() => run(stubs + good.call).f(arg)).not.toThrow();
  expect(() => run(stubs + bad.call).f(arg)).toThrow('false');
  for (const source of [good.comment, marks + good.call]) expect((await check(source)).verified).toEqual(['f']);
  for (const source of [bad.comment, marks + bad.call]) {
    const { verified, messages } = await check(source);
    expect(verified).toEqual([]);
    expect(messages).toMatch(/^(Assertion failed|Loop invariant not preserved)$/);
  }
});

test('a wrong measure in a comment before a loop of a function with statements fails like the call', async () => {
  const loop = stated.at(-1)!;
  for (const source of Object.values(forms(loop, '0n <= i && i <= k', 'i'))) {
    const { verified, messages } = await check(marks + source);
    expect(verified).toEqual([]);
    expect(messages).toBe('Loop measure did not strictly decrease');
  }
});

test('a comment before a loop of a function with statements means the names outside the loop', async () => {
  const source = (condition: string) => `${head}
  const t: bigint = 7n;
  const g = (k: bigint): bigint => {
    let i = 0n;
    /** @invariant ${condition} && 0n <= i && i <= k
     * @decreases k - i */
    while (i < k) {
      const t: bigint = 1n;
      i = i + t;
    }
    return i;
  };
  return g(n);
}`;
  expect((await check(source('t === 7n'))).verified).toEqual(['f']);
  const wrong = await check(source('t === 1n'));
  expect(wrong.verified).toEqual([]);
  expect(wrong.messages).toBe('Loop invariant failed on entry');
});

test('a lemma in a comment of a function with statements is used there, with its requirement', async () => {
  const source = (argument: string) => `/** @lemma
 * @requires x >= 0n
 * @ensures x * x >= 0n */
function square(x: bigint): void {}
${head}
  const g = (k: bigint): bigint => {
    /** @lemma square(${argument}) */
    return k * k;
  };
  return g(n);
}`;
  expect((await check(source('k'))).verified).toContain('f');
  const wrong = await check(source('k - 20n'));
  expect(wrong.verified).not.toContain('f');
  expect(wrong.messages).toBe('Precondition failed calling square');
});

test('a comment that nothing reads in a function inside a function is an error', async () => {
  const inner = (body: string) => `${head}
  const g = (k: bigint): bigint => {
${body}
  };
  return g(n);
}`;
  const refused = async (source: string, message: string, ext = 'ts', isolated = false) => {
    const { verified, messages } = await check(source, ext, isolated);
    expect(verified).not.toContain('f');
    expect(verified).not.toContain('C.m');
    expect(messages).toContain(message);
  };
  await refused(inner('const r = k;\nreturn r;\n/** @assert false */'), 'Nothing gets to this @assert');
  // A function that nothing calls, or that only such a function calls, has a body that nothing lowers.
  const uncalled = 'Nothing calls the function that this comment is in, so nothing checks it';
  const g = 'const g = (k: bigint): bigint => {\n/** @assert false */\nreturn k;\n};';
  await refused(`${head}\n${g}\nreturn n;\n}`, uncalled);
  await refused(`${head}\n${g}\nconst h = (k: bigint): bigint => g(k);\nreturn n;\n}`, uncalled);
  await refused(inner('const h = (j: bigint): bigint => {\n/** @assert false */\nreturn j;\n};\nreturn k;'), uncalled);
  await refused(
    `${head}\nfunction g(k: bigint): bigint {\nlet i = 0n;\n/** @invariant false */\nwhile (i < k) i++;\nreturn i;\n}\nreturn n;\n}`,
    uncalled,
  );
  await refused(
    `export class C {\n/** @ensures result === n */\nm(n: bigint): bigint {\n${g}\nreturn n;\n}\n}`,
    uncalled,
  );
  await refused(inner('const r = k; /** @assert false */\nreturn r;'), 'Expected @assert on its own line');
  await refused(inner('/** @assert k > */\nreturn k;'), 'Expected one expression after @assert');
  await refused(inner('/** @invariant false */\nconst r = k;\nreturn r;'), 'Expected @invariant on its own line');
  await refused(inner('/** @decreases k */\nconst r = k;\nreturn r;'), 'Expected @decreases on its own line');
  await refused(
    `/** @ensures result >= 0 */
export function f(xs: readonly number[]): number {
  const ys = xs.map((x) => {
    /** @assert false */
    return x;
  });
  return ys.length;
}`,
    '@assert in a comment is unsupported in the callback of an array method',
  );
  await refused(
    `${apply}
/** @ensures result === n */
export function f(n: bigint): bigint {
  return apply((k: bigint): bigint => {
    /** @assert false */
    return k;
  }, n);
}`,
    'has to be one expression',
  );
  await refused(
    `export class C {
  /** @requires 0n <= n
   * @ensures result >= 0n */
  m(n: bigint): bigint {
    const g = (k: bigint): bigint => {
      /** @assert false */
      return k;
    };
    return g(n);
  }
}`,
    'A function with statements inside a method is unsupported',
  );
  await refused(
    `${head}
  const K = class {
    m(): bigint {
      /** @assert false */
      return 1n;
    }
  };
  return n;
}`,
    'Expected @assert on its own line',
  );
  await refused(
    `/**
 * @param {bigint} n
 * @returns {bigint}
 * @ensures result === n
 */
export function f(n) {
  /** @param {bigint} k */
  const g = (k) => {
    /** @assert false */
    return k;
  };
  return g(n);
}`,
    'Use only constants and a return expression in an isolated local arrow',
    'js',
    true,
  );
});

test('a method has no functions with statements inside it', async () => {
  const source = `export class C {
    n = 0;
    /** @ensures result === 6 */
    m(): number {
      const get = (k: number): number => { const t = this.n + k; return t; };
      this.n = 5;
      return get(1);
    }
  }`;
  const { verified, messages } = await check(source);
  expect(verified).toEqual([]);
  expect(messages).toContain('A function with statements inside a method is unsupported');
});

test('a session checks a function again when a body with statements inside it changes', async () => {
  const session = createVerificationSession();
  const file = join(dir, 'session.ts');
  const verifyWith = async (step: string) => {
    writeFileSync(
      file,
      `/** @ensures result === n + 1n */
      export function f(n: bigint): bigint { const next = (k: bigint): bigint => { const t = k + ${step}; return t; }; return next(n); }`,
    );
    const { verified, checked, reused } = await session.verify([file]);
    return { verified, checked, reused };
  };
  expect(await verifyWith('1n')).toEqual({ verified: ['f'], checked: 1, reused: 0 });
  expect(await verifyWith('1n')).toEqual({ verified: ['f'], checked: 0, reused: 1 });
  expect((await verifyWith('2n')).verified).toEqual([]);
});

test('a method can call an arrow function that reads this', async () => {
  const source = (ensures: string) => `export class C {
    n = 0;
    /** @ensures ${ensures} */
    m(): number {
      const get = (k: number): number => this.n + k;
      this.n = 5;
      return get(1);
    }
  }`;
  expect(await check(source('result === 6'))).toMatchObject({ verified: ['C.m'], messages: '' });
  const wrong = await check(source('result === 1'));
  expect(wrong.verified).toEqual([]);
  expect(wrong.messages).toContain('Postcondition failed');
  expect(new (run(source('true')).C)().m()).toBe(6);
});

test('a JavaScript file takes the types from JSDoc', async () => {
  const source = (ensures: string) => `
    /**
     * @param {(n: number) => number} g
     * @param {number} x
     * @returns {number}
     * @pure g
     * @ensures Object.is(result, g(x))
     */
    export function apply(g, x) { return g(x); }
    /**
     * @param {number} x
     * @returns {number}
     * @ensures ${ensures}
     */
    export function f(x) {
      /** @param {number} k */
      const inc = (k) => k + 1;
      return apply((n) => n * 2, inc(x));
    }`;
  expect(await check(source('Object.is(result, (x + 1) * 2)'), 'js')).toMatchObject({
    verified: ['apply', 'f'],
    messages: '',
  });
  const wrong = await check(source('Object.is(result, x * 2)'), 'js');
  expect(wrong.verified).toEqual(['apply']);
  expect(wrong.messages).toContain('Postcondition failed');
  expect(run(source('true')).f(1)).toBe(4);
});

test('a requirement on a function parameter is proved for the function that is passed', async () => {
  const up = `
    /** @pure g
     * @requires g(x) > x
     * @ensures result > x */
    export function up(g: (n: bigint) => bigint, x: bigint): bigint { return g(x); }`;
  const good = await check(
    `${up}\n/** @ensures result > x */\nexport function f(x: bigint): bigint { return up((n) => n + 1n, x); }`,
  );
  expect(good).toMatchObject({ verified: ['up', 'f'], messages: '' });
  const bad = `${up}\n/** @ensures result > x */\nexport function f(x: bigint): bigint { return up((n) => n - 1n, x); }`;
  const result = await check(bad);
  expect(result.verified).toEqual(['up']);
  expect(result.messages).toBe('Precondition failed calling up');
  expect(run(bad).f(0n) > 0n).toBe(false);
});

test('a local const can call an earlier arrow by a second name', async () => {
  const code = `/** @ensures result === x + 2n */
export function f(x:bigint):bigint {
 const step = 2n;
 const inc = (n:bigint):bigint => n+step;
 const add=inc;
 return add(x);
}`;
  expect((await check(code)).verified).toEqual(['f']);
  const wrong = code.replace('step = 2n', 'step = 3n');
  expect((await check(wrong)).messages).toBe('Postcondition failed');
  expect(run(wrong).f(1n)).toBe(4n);
  for (const changed of [
    code.replace('const add=inc;', 'let add=inc;'),
    code.replace('const add=inc;', '').replace('const step = 2n;', 'const add=inc; const step = 2n;'),
    code.replace('const add=inc;', 'const add: (k:bigint)=>bigint = inc;'),
  ])
    expect((await check(changed)).verified, changed).toEqual([]);
});

const inside = 'A function inside a function';
const computes = 'Such a function can only compute with its parameters';
const stored = 'It cannot be stored in another way or returned';
const lost = 'Cannot find the function that is passed here';

test.each([
  [
    'a call of itself',
    'function down(k: bigint): bigint { return k <= 0n ? 0n : down(k - 1n); } return down(x);',
    `${inside} cannot call itself`,
  ],
  [
    'two functions that call each other',
    'function a(k: bigint): bigint { return k <= 0n ? 0n : b(k); } function b(k: bigint): bigint { return a(k - 1n); } return a(x);',
    `${inside} cannot call itself`,
  ],
  [
    'a call of itself in a body with statements',
    'function down(k: bigint): bigint { if (k <= 0n) return 0n; return down(k - 1n); } return down(x);',
    `${inside} cannot call itself`,
  ],
  [
    'two functions with statements that call each other',
    'function a(k: bigint): bigint { if (k <= 0n) return 0n; return b(k); } function b(k: bigint): bigint { const j = k - 1n; return a(j); } return a(x);',
    `${inside} cannot call itself`,
  ],
  [
    'a function with statements and one with an expression that call each other',
    'const a = (k: bigint): bigint => b(k); function b(k: bigint): bigint { if (k <= 0n) return 0n; return a(k - 1n); } return a(x);',
    `${inside} cannot call itself`,
  ],
  [
    'a write of a variable in a body with statements',
    'let c = 0n; const bump = (k: bigint): bigint => { c = c + k; return c; }; bump(x); return c;',
    `${inside} cannot assign`,
  ],
  [
    'an increment in a body with statements',
    'let c = 0n; const bump = (): void => { c++; }; bump(); return c;',
    `${inside} cannot assign`,
  ],
  [
    'a loop that assigns to a variable around the function',
    'let last = 0n; const g = (): bigint => { for (last of [1n, 2n]) {} return 1n; }; return g() + last;',
    `${inside} cannot assign`,
  ],
  [
    'a pattern that assigns to variables around the function',
    'let a = 0n; let b = 1n; const g = (): bigint => { [a, b] = [b, a]; return 1n; }; return g() + a;',
    `${inside} cannot assign`,
  ],
  [
    'a pattern with a field that has the name of a variable around the function',
    'let c = 0n; const g = (): bigint => { ({ c } = { c: 1n }); return 1n; }; return g() + c;',
    `${inside} cannot assign`,
  ],
  [
    'a pattern with such a field in a loop',
    'let c = 0n; const g = (): bigint => { for ({ c } of [{ c: 1n }]) {} return 1n; }; return g() + c;',
    `${inside} cannot assign`,
  ],
  [
    'a write in a function inside a function with statements',
    'let c = 0n; const g = (): bigint => { const h = (): bigint => { c = 1n; return c; }; return h(); }; return g() + c;',
    `${inside} cannot assign`,
  ],
  [
    'a mutable array passed to a readonly array input of a local function',
    'const ys: bigint[] = []; const first = (a: readonly bigint[]): bigint => { const t = a[0] ?? 0n; return t; }; return first(ys);',
    'Pass an unchanged readonly array parameter by name',
  ],
  [
    'a default in a function with statements',
    'const g = (k: bigint, j = 2n): bigint => { const t = k * j; return t; }; return g(x, 1n);',
    'Only simple required parameters',
  ],
  [
    'a function with statements in an assertion',
    'const g = (k: bigint): bigint => { const t = k; return t; }; assert(g(x) === x); return x;',
    'can only be called in code that runs',
  ],
  [
    'a function with statements in a callback',
    'const g = (k: bigint): bigint => { const t = k; return t; }; return xs.every((y) => g(y) > 0n) ? x : 0n;',
    'can only be called in code that runs',
  ],
  [
    'the result of a function that returns nothing',
    'const g = (k: bigint): void => { if (k === 0n) throw new RangeError("zero"); }; const r = g(x); return r === undefined ? x : 0n;',
    'Void functions cannot be used as values',
  ],
  [
    'a function with statements that is called before a constant that it reads has a value',
    'const r = g(x); const one = 1n; return r + one; function g(k: bigint): bigint { const t = k + one; return t; }',
    "Unknown or unsupported variable 'one'",
  ],
  [
    'a function with statements that calls one whose declaration has not run',
    'const r = first(x); const g = (k: bigint): bigint => k; return r; function first(k: bigint): bigint { const t = g(k); return t; }',
    'g is used here before its declaration has run',
  ],
  [
    'a function parameter that a body with statements calls',
    'const g = (k: bigint): bigint => { const t = h(k); return t; }; return g(x);',
    "Unknown or unsupported variable 'h'",
  ],
  [
    'an async function with statements',
    'const g = async (k: bigint): Promise<bigint> => { const t = k; return t; }; g(x); return x;',
    'cannot be async',
  ],
  [
    'this in a function declaration with statements',
    'function g(this: { n: bigint }, k: bigint): bigint { const t = this.n + k; return t; } return g(x);',
    '',
  ],
  ['a default', 'const g = (k: bigint, j = 2n): bigint => k * j; return g(x, 1n);', 'Only simple required parameters'],
  [
    'a missing argument',
    'const g = (k: bigint, j?: bigint): bigint => k; return g(x);',
    'Only simple required parameters',
  ],
  [
    'a write of a variable',
    'let c = 0n; const bump = (k: bigint): bigint => (c += k); bump(x); return c;',
    `${inside} cannot assign`,
  ],
  ['an increment', 'let c = 0n; const bump = (): bigint => c++; bump(); return c;', `${inside} cannot assign`],
  ['a let', 'let g = (k: bigint): bigint => k; return g(x);', stored],
  [
    'a new array as an argument',
    'const first = (ys: readonly bigint[]): bigint => ys[0] ?? 0n; return first([1n]);',
    'Pass an unchanged readonly array parameter by name',
  ],
  ['a mutable alias', 'const g = (k: bigint): bigint => k; let g2 = g; return g2(x);', stored],
  ['an async arrow function', 'const g = async (k: bigint): Promise<bigint> => k; g(x); return x;', 'cannot be async'],
  ['a type parameter', 'const g = <T,>(k: T): T => k; return g(x);', 'cannot have type parameters'],
  ['a type on the name', 'const g: (k: bigint) => bigint = (k) => k; return g(x);', 'none on its name'],
  [
    'a constant that the function reads before it has a value',
    'const r = g(x); const one = 1n; return r + one; function g(k: bigint): bigint { return k + one; }',
    "Unknown or unsupported variable 'one'",
  ],
  [
    'a function declaration for an array method',
    'return xs.some(pos) ? x : 0n; function pos(k: bigint): boolean { return k > 0n; }',
    'Declare pos as a const with an arrow function',
  ],
  ['an argument that divides', 'return apply((n) => 10n / n, x);', 'Division by zero'],
  ['an argument that assigns', 'let c = 0n; return apply((n) => (c = c + n), x);', `${inside} cannot assign`],
  ['an argument with a call', 'return apply((n) => n + BigInt(Math.floor(Math.random() * 2)), x);', computes],
  ['an argument that calls a function which throws', 'return apply((n) => mayThrow(n), x);', computes],
  [
    'an argument that reads an array which may be empty',
    'return apply((n) => xs[0]! + n, x);',
    'Array index out of bounds',
  ],
  [
    'an argument that reads an array which the function changes',
    'const a: bigint[] = []; a.push(1n); return apply((n) => n + a[0]!, x);',
    computes,
  ],
  ['an argument that reads a method of an array', 'return apply((n) => n + xs.at(0)!, x);', computes],
  ['an argument that reads a field', 'return apply((n) => n + BigInt(xs.length), x);', computes],
  ['an argument that is chosen', 'return apply(x > 0n ? inc : inc, x);', lost],
  ['an argument whose value is unknown', 'return apply(mystery, x);', 'unknown here'],
  ['an argument that a call gives', 'return apply(make(), x);', lost],
  ['a trusted function as an argument', 'return apply(trusted, x);', lost],
  ['a function with statements as an argument', 'return apply(long, x);', 'has to be one expression'],
  ['a function that reads a module constant as an argument', 'return apply(scaled, x);', computes],
  ['a function parameter without @pure as an argument', 'return apply(h, x);', 'add @pure h'],
  [
    'a function with more parameters than the type',
    'return apply(((n: bigint, m: bigint) => n + m) as never, x);',
    lost,
  ],
])('rejects %s', async (_, body, message) => {
  const source = `import { assert } from '@verifyscript/core';
    ${apply}
    declare const mystery: (n: bigint) => bigint;
    declare function make(): (n: bigint) => bigint;
    const scale = 2n;
    export function scaled(n: bigint): bigint { return n * scale; }
    export function long(n: bigint): bigint { const m = n; return m; }
    /** @trusted
     * @ensures result === n */
    export function trusted(n: bigint): bigint { return n; }
    /** ${/\bh\(/.test(body) ? '@pure h' : '@ensures true'} */
    export function f(x: bigint, xs: readonly bigint[]${/\bh\(|\(h,/.test(body) ? ', h: (n: bigint) => bigint' : ''}): bigint { ${body} }`;
  const { verified, messages } = await check(source);
  expect(verified).not.toContain('f');
  expect(messages).not.toBe('');
  expect(messages).toContain(message);
});

test('a local function with statements rejects a mutable set capture', async () => {
  const result = await check(`/** @ensures true */
export function f(keys: Set<string>, x: string): boolean {
  const included = (): boolean => { const ok = keys.has(x); return ok; };
  return included();
}`);
  expect(result.verified).not.toContain('f');
  expect(result.messages).toContain('reads only the numbers');
});

test('a function in a block cannot take the place of one with its name', async () => {
  // In a script, the declaration in the block gives its value to the name of the function around it.
  const source = `/**
     * @param {bigint} x
     * @returns {bigint}
     * @ensures result === 1n
     */
    function f(x) { { function g() { return 2n; } } return g(); function g() { return 1n; } }`;
  const { verified, messages } = await check(source, 'js');
  expect(verified).toEqual([]);
  expect(messages).toContain('Two functions inside the function are named g');
  expect(new Function(`${source}; return f(0n);`)()).toBe(2n);
});

test('the function parameter of a callee is not the one of the caller with its name', async () => {
  const source = (ensures: string) => `${apply}
    /** @pure g
     * @ensures ${ensures} */
    export function f(g: (n: bigint) => bigint, x: bigint): bigint { return apply((n) => n + 1n, x); }`;
  expect((await check(source('result === x + 1n'))).verified).toContain('f');
  const wrong = await check(source('result === g(x)'));
  expect(wrong.verified).not.toContain('f');
  expect(wrong.messages).toBe('Postcondition failed');
  expect(run(source('true')).f((n: bigint) => n, 0n)).toBe(1n);
});

test('an uncontracted function cannot return a function', async () => {
  const { verified, messages } = await check(
    'export function f(n: bigint): (k: bigint) => bigint { return (k) => k + n; }',
  );
  expect(verified).toEqual([]);
  expect(messages).toContain('It cannot be stored in another way or returned');
});

test('an argument that reads an array has an element for every argument', async () => {
  const source = (requires: string) => `${apply}
    /** @requires ${requires}
     * @ensures result === x + xs[0]! */
    export function f(x: bigint, xs: readonly bigint[]): bigint { return apply((n) => n + xs[0]!, x); }`;
  const right = await check(source('xs.length > 0'));
  expect(right.messages).toBe('');
  expect(right.verified).toContain('f');
  expect(run(source('true')).f(1n, [5n])).toBe(6n);
  const wrong = await check(source('true'));
  expect(wrong.verified).not.toContain('f');
  expect(wrong.messages).toBe('Array index out of bounds');
  expect(() => run(source('true')).f(1n, [])).toThrow(TypeError);
  // An index that is the argument is in the array for no array.
  const index = await check(`/** @pure g
     * @ensures Object.is(result, g(x)) */
    export function at(g: (n: number) => number, x: number): number { return g(x); }
    /** @requires xs.length > 5 */
    export function f(x: number, xs: readonly number[]): number { return at((i) => xs[i]!, x); }`);
  expect(index.verified).not.toContain('f');
  expect(index.messages).not.toBe('');
});

test('a function that takes a requirement for granted is not one for all arguments', async () => {
  // The callee can call it with any bigint, so the requirement of the caller does not help.
  const { verified, messages } = await check(
    `${apply}\n/** @requires x !== 0n */\nexport function f(x: bigint): bigint { return apply((n) => 10n / n, x); }`,
  );
  expect(verified).not.toContain('f');
  expect(messages).toBe('Division by zero');
  expect(() => run(apply).apply((n: bigint) => 10n / n, 0n)).toThrow();
});

test('a call in a function inside a function evaluates the fields of an object in the order of the source', async () => {
  const source = (fields: string) => `${apply}
    export function sum(o: { a: bigint; b: bigint }): bigint { return o.a + o.b; }
    /** @ensures true */
    export function f(z: bigint): bigint { const k = (): bigint => sum({ ${fields} }); return k(); }`;
  // The call of mayThrow does not return for 0, so the division after it has no 0.
  const first = 'a: mayThrow(z), b: 10n / z';
  const right = await check(source(first));
  expect(right.messages).toBe('');
  expect(right.verified).toContain('f');
  expect(() => run(source(first)).f(0n)).toThrow('zero');
  // The division is written first and runs first. The body has one place for all of it, which would hide that.
  const second = 'b: 10n / z, a: mayThrow(z)';
  const wrong = await check(source(second));
  expect(wrong.verified).not.toContain('f');
  expect(wrong.messages).toContain('written in another order');
  expect(() => run(source(second)).f(0n)).toThrow('Division by zero');
  // Outside a function inside a function, the engine goes by the places.
  const direct = await check(
    source(second).replace('const k = (): bigint => sum', 'const k = sum').replace('k()', 'k'),
  );
  expect(direct.messages).toBe('Division by zero');
});

test('a parameter of a function that is passed is no new binding of a name of the caller', async () => {
  // The function of the module is lowered in the caller, where its parameter xs is not the array xs.
  const source = (rest: string) => `${apply}
    export function next(xs: bigint): bigint { return xs + 1n; }
    /** @ensures result === 2n */
    export function f(): bigint {
      const xs: bigint[] = [];
      xs.push(1n);
      const r = apply(next, 1n);
      ${rest}
    }`;
  const right = await check(source('return r;'));
  expect(right.messages).toBe('');
  expect(right.verified).toContain('f');
  expect(run(source('return r;')).f()).toBe(2n);
  // The array can still change, so it is still refused as the value of another name.
  const alias = await check(source('const ys = xs; return r + BigInt(ys.length) - 1n;'));
  expect(alias.verified).not.toContain('f');
  expect(alias.messages).toContain('A mutable local array cannot be aliased');
});

test('an isolated function can call a local expression arrow', async () => {
  const source = `/**
     * @param {bigint} n
     * @returns {bigint}
     * @ensures result === n + 1n
     */
    export function f(n) {
      /** @param {bigint} k */
      const inc = (k) => k + 1n;
      return inc(n);
    }`;
  expect((await check(source, 'js', true)).verified).toEqual(['f']);
  const wrong = source.replace('k + 1n', 'k + 2n');
  expect((await check(wrong, 'js', true)).messages).toBe('Postcondition failed');
  expect(run(wrong).f(0n)).toBe(2n);
  const captured = source
    .replace('k + 1n', 'k + step')
    .replace('  /** @param {bigint} k */', '  const step=1n;\n      /** @param {bigint} k */');
  expect((await check(captured, 'js', true)).verified).toEqual(['f']);
  const writes = source.replace('k + 1n', '(n += k)');
  expect((await check(writes, 'js', true)).verified).toEqual([]);
  const statements = source.replace('(k) => k + 1n', '(k) => { const t = k + 1n; return t; }');
  const success = await check(statements, 'js', true);
  expect(success.diagnostics).toEqual([]);
  expect(success.verified).toEqual(['f']);
  const negative = statements.replace('k + 1n', 'k + 2n');
  const failure = await check(negative, 'js', true);
  expect(failure.diagnostics).toMatchObject([
    { line: 4, message: 'Postcondition failed', counterexample: { n: expect.any(String) } },
  ]);
  expect(run(negative).f(0n)).toBe(2n);
  const effect = statements.replace('const t = k + 1n;', 'n++; const t = k + 1n;');
  expect((await check(effect, 'js', true)).messages).toContain('Use only constants');
  const unsafe = statements.replace('const t = k + 1n;', 'const unused = 1n / k; const t = k + 1n;');
  expect((await check(unsafe, 'js', true)).messages).toContain('Division by zero');
});

test('a passed function can compose exact Math operations on scalars', async () => {
  const source = (claim: string, body: string) => `/** @pure g
 * @ensures Object.is(result, g(x)) */
export function use(g: (n: number) => number, x: number): number { return g(x); }
/** @ensures ${claim} */
export function f(): number { return use((n) => ${body}, -7); }`;
  const body = 'Math.min(10, Math.max(Math.abs(n), Math.sign(n)))';
  const right = source('result === 7', body);
  expect(await check(right)).toMatchObject({ verified: ['use', 'f'], messages: '' });
  const wrong = source('result === 6', body);
  expect((await check(wrong)).messages).toContain('Postcondition failed');
  expect(run(wrong).f()).toBe(7);
  for (const invalid of ['Math.abs(Math.random())', 'Math.min(0, n = 1)']) {
    expect((await check(source('true', invalid))).verified).not.toContain('f');
  }
  expect(
    (await check('const Math = { abs(n: number) { return n; } };\n' + source('result === 7', 'Math.abs(n)'))).verified,
  ).not.toContain('f');
});

test('a passed function reads scalar inputs of a captured record', async () => {
  const code = `${apply}
  /** @ensures result === x + options.step */
  export function add(options: { readonly step: bigint }, x: bigint): bigint {
    return apply(n => n + options.step, x);
  }`;
  expect((await check(code)).verified).toContain('add');
  const wrong = code.replace('x + options.step', 'x');
  expect((await check(wrong)).messages).toContain('Postcondition failed');
  expect(run(wrong).add({ step: 2n }, 3n)).toBe(5n);
});

const property = `/**
 * @param {number} s
 * @returns {number}
 * @ensures same: Object.is(result, s)
 */
export function custom(s) {
  /** @param {number} t */
  function by(t) { return t * s; }
  by.scale = s;
  return by.scale;
}`;

test('a private function holds a scalar field', async () => {
  const good = await check(property, 'js');
  expect(good.diagnostics).toEqual([]);
  expect(good.verified).toEqual(['custom']);
  const bad = await check(property.replace('Object.is', '!Object.is'), 'js');
  expect(bad.verified).toEqual([]);
  expect(bad.diagnostics).toMatchObject([
    { line: 4, clause: 'same', message: 'Postcondition failed', counterexample: { s: expect.any(String) } },
  ]);
  expect(run(property).custom(-0)).toBe(-0);
});

test.each([
  ['by.scale = s; by.scale = 0;', 'once'],
  ['if (s) by.scale = s;', 'used before being assigned'],
  ['by.scale = s; const alias = by;', 'escape'],
])('refuses a local function field with %s', async (code, reason) => {
  const bad = await check(property.replace('by.scale = s;', code), 'js');
  expect(bad.verified).toEqual([]);
  expect(bad.messages).toContain(reason);
});

test('a passed function rounds fractions and preserves negative zero', async () => {
  const code = `/** @pure g
 * @ensures Object.is(result, g(x)) */
export function use(g: (n: number) => number, x: number): number { return g(x); }
/** @ensures Object.is(result, -0) */
export function f(): number { return use(n => Math.fround(Math.round(n)), -0.5); }`;
  expect((await check(code)).verified).toContain('f');
  expect((await check(code.replace('result, -0', 'result, 0'))).messages).toContain('Postcondition failed');
  expect(run(code).f()).toBe(-0);
});

test('a passed function captures collection parameters', async () => {
  const code = `${apply}
  /** @ensures result === (keys.has(x) ? (values.get(x) ?? 0n) : 1n) */
  export function lookup(keys: ReadonlySet<bigint>, values: ReadonlyMap<bigint, bigint>, x: bigint): bigint {
    return apply(n => keys.has(n) ? (values.get(n) ?? 0n) : 1n, x);
  }`;
  expect((await check(code)).verified).toContain('lookup');
  const wrong = code.replace('result === (keys.has(x) ? (values.get(x) ?? 0n) : 1n)', 'result === 1n');
  expect((await check(wrong)).messages).toContain('Postcondition failed');
  expect(run(wrong).lookup(new Set([2n]), new Map([[2n, 3n]]), 2n)).toBe(3n);
  const sizes = code
    .replaceAll('keys.has(x)', 'keys.size > 0 && values.has(x)')
    .replace('keys.has(n)', 'keys.size > 0 && values.has(n)');
  expect((await check(sizes)).verified).toContain('lookup');
  const changed = code
    .replace('return apply', 'const seen = new Set<bigint>(); return apply')
    .replace('keys.has(n)', 'seen.delete(n)');
  expect((await check(changed)).messages).toContain(computes);
  const effect = code.replace('values.get(n)', 'values.get(n = 1n)');
  expect((await check(effect)).messages).toContain('cannot assign');
});

test.each(['ts', 'js', 'isolated'])('the kind of a returned arrow in %s', async (mode) => {
  const source =
    mode === 'ts'
      ? `/** @ensures typeof result === 'function' */
export function skip(skipped:string): (s:string)=>string { return (s) => s === skipped ? '' : s; }`
      : `/** @param {string} skipped
 * @returns {(s: string) => string}
 * @ensures typeof result === 'function'
 */
export function skip(skipped) { return (s) => s === skipped ? '' : s; }`;
  const runCheck = (text: string) => check(text, mode === 'ts' ? 'ts' : 'js', mode === 'isolated');
  expect((await runCheck(source)).verified).toEqual(['skip']);
  expect((await runCheck(source.replace("'function'", "'object'"))).messages).toBe('Postcondition failed');
  expect(typeof run(source).skip('a')).toBe('function');
});

test('a returned arrow gives a caller no stable identity and permits no writes', async () => {
  const factory = `/** @ensures typeof result === 'function' */
 export function make(n: bigint): (k:bigint)=>bigint { return k=>k+n; }`;
  const called = await check(
    factory +
      `
 /** @ensures result */
 export function same(n: bigint):boolean { return make(n) === make(n); }`,
  );
  expect(called.verified).not.toContain('same');
  expect(called.messages).toContain('A returned closure has no checked call contract or stable identity');
  expect((await check(factory.replace('k+n', '(n += k)'))).verified).toEqual([]);
});

test('the tuple of a local function keeps captured values and nullable elements', async () => {
  const source = `/** @ensures result === (text === '') */
  function isCut(text:string):boolean {return text === ''}
  /** @ensures target: result === (text === '' ? 0 : -1) */
  export function firstCut(text:string):number {
    const cut = ():readonly [string,number|undefined] => [text,isCut(text) ? 0 : undefined]
    const [url,at] = cut()
    return at === undefined ? -1 : url.length
  }`;
  expect((await check(source)).diagnostics).toEqual([]);
  const failure = await check(source.replace('? 0 : -1', '? 1 : -1'));
  expect(failure.diagnostics).toMatchObject([
    { line: 3, clause: 'target', message: 'Postcondition failed', counterexample: { text: '""', $result: '0' } },
  ]);
});

test('a local tuple cannot hide a write behind an unused element', async () => {
  const code = `/** @ensures result === 0 */
  export function f():number {
    let i = 0;
    const cut = (): [number,number] => [i++,1];
    const [,end] = cut();
    return i;
  }`;
  expect((await check(code)).messages).toMatch(/cannot assign/);
});

test('an omitted tuple element keeps the checks of the local function', async () => {
  const code = `/** @ensures true */
  export function f(xs:readonly string[]):number {
    const cut = (): [string,number] => [xs[0],1];
    const [,end] = cut();
    return end;
  }`;
  expect((await check(code)).messages).toMatch(/bounds/);
});

test.each([
  'return (k) => { return k + n; };',
  'return function (k) { return k + n; };',
  'const add = (k: bigint) => k + n; return add;',
  'const add = function (k: bigint) { return k + n; }; return add;',
])('a returned closure is callable but has no stable identity: %s', async (body) => {
  const source = `/** @ensures target: typeof result === 'function' */
export function make(n: bigint): (k: bigint) => bigint { ${body} }`;
  const success = await check(source);
  expect(success.diagnostics).toEqual([]);
  expect(success.verified).toEqual(['make']);
  expect(run(source).make(7n)(2n)).toBe(9n);
  const failure = await check(source.replace("'function'", "'object'"));
  expect(failure.diagnostics).toMatchObject([
    { clause: 'target', line: 1, message: 'Postcondition failed', counterexample: { n: expect.any(String) } },
  ]);
  const caller = await check(
    source +
      `
/** @ensures result */
export function same(n: bigint): boolean { return make(n) === make(n); }`,
  );
  expect(caller.messages).toContain('A returned closure has no checked call contract or stable identity');
});

test('a readonly array in an inner function needs a guard for each read', async () => {
  const source = `/** @ensures true */
    export function f(xs: readonly bigint[]): bigint {
      const g = (ys: readonly bigint[]): bigint => { const t = ys[0]!; return t; };
      return g(xs);
    }`;
  const report = await check(source);
  expect(report.verified).not.toContain('f');
  expect(report.messages).toContain('Array index out of bounds');
});

test('a local function with statements refuses a nested record capture', async () => {
  const result = await check(`/** @ensures true */
  export function f(o: {readonly more:{readonly x:bigint}}):bigint {
    const g = (): bigint => { const value = o.more.x; return value; };
    return g();
  }`);
  expect(result.verified).not.toContain('f');
  expect(result.messages).toContain('Capture only a required record');
});
