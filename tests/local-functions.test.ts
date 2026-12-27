// Functions inside a checked function, and functions that a call passes to a checked function (issue #491).
// Each form has a program that verifies and a twin with a wrong contract. The twin has to fail, and Node has to
// show that its contract is broken for real, so that neither result is an accident of the model.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'rattlescript-local-functions-'));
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
    "import { invariant } from '@rattlescript/core';",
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
  `import { forall } from '@rattlescript/core';\n${prelude}\n/** ${f.startsWith('f(g') ? '@pure g\n * ' : ''}@ensures ${ensures} */\nexport function ${f}\n`;

/** Whether a guarantee holds for the result that Node gives. */
function holds(c: Case, ensures: string): boolean {
  const [declaration] = ts.createSourceFile('f.ts', `function ${c[1]}`, ts.ScriptTarget.ES2022, true).statements;
  const names = (declaration as ts.FunctionDeclaration).parameters.map((p) => p.name.getText());
  const helpers = `const invariant = (x: boolean) => x;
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
    'statements',
    'function g(k: bigint): bigint { const a = k + 1n; return a; } return g(x);',
    'has to be one expression',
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
  ['an array as an argument', 'const first = (ys: readonly bigint[]): bigint => ys[0] ?? 0n; return first(xs);', ''],
  ['another name for it', 'const g = (k: bigint): bigint => k; const g2 = g; return g2(x);', stored],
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
  ['an argument that reads an array', 'return apply((n) => xs[0]! + n, x);', computes],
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
  const source = `${apply}
    declare const mystery: (n: bigint) => bigint;
    declare function make(): (n: bigint) => bigint;
    const scale = 2n;
    export function scaled(n: bigint): bigint { return n * scale; }
    export function long(n: bigint): bigint { const m = n; return m; }
    /** @trusted
     * @ensures result === n */
    export function trusted(n: bigint): bigint { return n; }
    export function f(x: bigint, xs: readonly bigint[]${body.includes('(h,') ? ', h: (n: bigint) => bigint' : ''}): bigint { ${body} }`;
  const { verified, messages } = await check(source);
  expect(verified).not.toContain('f');
  expect(messages).not.toBe('');
  expect(messages).toContain(message);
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

test('a function cannot return a function', async () => {
  const { verified, messages } = await check(
    'export function f(n: bigint): (k: bigint) => bigint { return (k) => k + n; }',
  );
  expect(verified).toEqual([]);
  expect(messages).toContain('found a function');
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

test('an isolated check has no functions inside functions', async () => {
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
  const { verified, messages } = await check(source, 'js', true);
  expect(verified).toEqual([]);
  expect(messages).not.toBe('');
});
