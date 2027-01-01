import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { compile, verify } from '../packages/core/src/verify.js';

// Small syntax with an exact meaning in plain JavaScript (#171): defaults,
// nullish coalescing on non-nullable values, top-level constants, the safe
// integer bounds, Math.abs/sign/min/max, parameter reassignment and
// block-scoped shadowing. Each has a proof and a counterexample.
const dir = mkdtempSync(join(tmpdir(), 'verifyscript-syntax-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
function fixture(text: string) {
  const file = join(dir, 'input' + ++id + '.ts');
  writeFileSync(file, "import { decreases, ensures, invariant, requires } from '@verifyscript/core';\n" + text);
  return file;
}
// Integer mode unless a test asks for another. Mixed is the default mode.
async function check(body: string, numericMode: 'safe-integer' | 'float64' | 'mixed' = 'safe-integer') {
  const report = await verify([fixture(body)], { numericMode });
  return { verified: report.verified, messages: report.diagnostics.map((d) => d.message) };
}

test('an omitted argument takes its default, and the body holds for every passed value', async () => {
  expect(
    await check(`
      const STEP = 2;
      function add(a: number, b = STEP): number {
        requires(a >= 0 && a <= 100 && b >= 0 && b <= 100);
        ensures((r: number) => r === a + b);
        return a + b;
      }
      export function omitted(a: number): number {
        requires(a >= 0 && a <= 100);
        ensures((r: number) => r === a + 2);
        return add(a);
      }
      export function passed(a: number): number {
        requires(a >= 0 && a <= 100);
        ensures((r: number) => r === a + 5);
        return add(a, 5);
      }
      export function ignoresDefault(a: number): number {
        requires(a >= 0 && a <= 100);
        ensures((r: number) => r === a + 1);
        return add(a);
      }
      export function onlyDefault(a: number, b = 0): number {
        requires(a >= 0 && a <= 100 && b >= 0 && b <= 100);
        ensures((r: number) => r === a);
        return a + b;
      }`),
  ).toEqual({ verified: ['add', 'omitted', 'passed'], messages: ['Postcondition failed', 'Postcondition failed'] });
});

test('a record parameter can precede a defaulted parameter, and can have a constant default itself', async () => {
  expect(
    await check(`
      type P = { readonly x: number; readonly y: number };
      function shift(p: P, d = 3): number {
        requires(p.x >= 0 && p.x <= 9 && d >= 0 && d <= 9);
        ensures((r: number) => r === p.x + d);
        return p.x + d;
      }
      export function omitted(p: P): number { requires(p.x >= 0 && p.x <= 9); ensures((r: number) => r === p.x + 3); return shift(p); }
      export function wrong(p: P): number { requires(p.x >= 0 && p.x <= 9); ensures((r: number) => r === p.x); return shift(p); }`),
  ).toEqual({ verified: ['shift', 'omitted'], messages: ['Postcondition failed'] });
  const own = (value: string) =>
    check(
      `type P = { readonly x: number };\nexport function f(a: number, p: P = { x: ${value} }): number { return p.x; }`,
    );
  expect(await own('1')).toEqual({ verified: ['f'], messages: [] });
  expect(await own('a')).toEqual({
    verified: [],
    messages: [
      'Parameter defaults must be closed constant expressions or use supported Math and Number calls. They can read the parameters before them',
    ],
  });
});

test('a default is checked even when no verified caller omits it', async () => {
  expect(await check(`export function f(a: number, b = Number.MAX_SAFE_INTEGER + 1): number { return a; }`)).toEqual({
    verified: [],
    messages: ['Unsafe integer arithmetic'],
  });
  expect(
    await check(
      `function f(a: number, b = 0.5): number { return a + b; }
       export function g(a: number): number { requires(a >= 0 && a <= 1); ensures((r: number) => r === a + 0.5); return f(a); }
       export function h(a: number): number { requires(a >= 0 && a <= 1); ensures((r: number) => r === a); return f(a); }`,
      'float64',
    ),
  ).toEqual({ verified: ['f', 'g'], messages: ['Postcondition failed'] });
});

test('a default replaces the argument undefined', async () => {
  const source = (value: number) => `
    export function f(b = 1): number { ensures((r: number) => r === b); return b; }
    export function g(): number { ensures((r: number) => r === ${value}); return f(undefined); }`;
  expect(await check(source(1))).toEqual({ verified: ['f', 'g'], messages: [] });
  expect(await check(source(2))).toEqual({ verified: ['f'], messages: ['Postcondition failed'] });
});

test('checked exports apply defaults before the argument guards', async () => {
  const file = join(dir, 'defaults.vts');
  writeFileSync(
    file,
    'const B = 3;\nexport function f(a: number, b: number = B): number\n  requires b > 0 && b < 10 && a >= 0 && a < 10;\n{ return a + b; }\n',
  );
  const { outputs, diagnostics } = await compile([file], { checkedExports: true, numericMode: 'safe-integer' });
  expect(diagnostics).toEqual([]);
  const { f } = await import(/* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(outputs[0].javascript));
  expect(f(1)).toBe(4);
  expect(f(1, undefined)).toBe(4);
  expect(() => f(1, 0)).toThrow('precondition failed');
  expect(() => f(1, 0.5)).toThrow('invalid argument b');
});

test.each([
  [
    'export function f(a: number, b?: Uint8Array): number { return a; }',
    'Only a bigint, number, boolean, string, array, Map, Set or plain object parameter can be optional',
  ],
  ['export function f(a: string, b = a.length): number { return b; }', 'Parameter defaults must be closed constant'],
  [
    'function g(): number { return 1; }\nexport function f(a: number, b = g()): number { return b; }',
    'Parameter defaults must be closed constant',
  ],
  [
    'export function f(...xs: string[][]): number { return 0; }',
    'Expected bigint, number, boolean or string, found an array',
  ],
])('rejects %s', async (body, message) => {
  const { messages } = await check(body);
  expect(
    messages.some((m) => m.startsWith(message)),
    messages.join('\n'),
  ).toBe(true);
});

test('a generic rest declaration works in safe-integer mode', async () => {
  expect(await check('export function f<T>(...xs: T[]): number { return 0; }')).toEqual({
    verified: ['f'],
    messages: [],
  });
});

test('nullish coalescing on a non-nullable value is that value', async () => {
  expect(
    await check(`
      export function same(a: number, b = 7): number { ensures((r: number) => r === a + b); return a ?? 0 + (b ?? 1); }
      export function right(a: number): number { ensures((r: number) => r === 0); return a ?? 0; }`),
  ).toEqual({ verified: [], messages: ['Unsafe integer arithmetic', 'Postcondition failed'] });
  expect(
    await check(`
      export function same(a: number): number { requires(a >= 0 && a <= 9); ensures((r: number) => r === a + 7); return (a ?? 0) + 7; }`),
  ).toEqual({ verified: ['same'], messages: [] });
});

test('top-level constants inline their closed initializer in each numeric mode', async () => {
  const constants = `
    const BASE = 5;
    export const LIMIT = Number.MAX_SAFE_INTEGER - BASE, HALF = BASE / 10;
    const NAME = 'rattle';
    const ON = !(BASE > 9) ? -BASE < 0 : false;`;
  expect(
    await check(`${constants}
      export function shift(a: number): number { requires(a >= 0 && a <= 10); ensures((r: number) => r >= BASE); return a + BASE; }
      export function below(a: number): number { requires(a <= LIMIT); ensures((r: number) => r <= Number.MAX_SAFE_INTEGER); return a + BASE; }
      export function over(a: number): number { requires(a <= LIMIT + 1); return a + BASE; }
      export function name(): number { ensures((r: number) => r === 6 && ON); return NAME.length; }
      export function wrong(a: number): number { requires(a >= 0 && a <= 10); ensures((r: number) => r > BASE); return a + BASE; }`),
  ).toEqual({
    verified: ['shift', 'below', 'name'],
    // HALF divides numbers, which safe-integer mode rejects where it is used.
    messages: ['Unsafe integer arithmetic', 'Postcondition failed'],
  });
  expect(
    await check(
      `${constants}
      export function half(a: number): number { ensures((r: number) => Number.isNaN(a) || r === a * 0.5); return a * HALF; }`,
      'float64',
    ),
  ).toEqual({ verified: ['half'], messages: [] });
});

test.each([
  'const K = 4n / 0n;',
  'const K = Math.random();',
  'const K = [Math.random()];',
  'function g(): number { return 1; }\nconst K = g();',
  'const K: Uint8Array = new Uint8Array(1);',
])('only a function that uses it depends on the top-level %s', async (decl) => {
  const { verified, messages } = await check(
    decl + '\nexport function f(a: number): number { return a; }\nexport function use(): boolean { return K === K; }',
  );
  expect(verified).toContain('f');
  expect(verified).not.toContain('use');
  expect(messages).toEqual([
    expect.stringMatching(/^K is a module constant whose (value is|contents are) unknown here/),
  ]);
});

test('module let bindings only prevent checking functions that use them', async () => {
  expect(
    await check(`
      let calls = 0;
      export function clamp(x: number): number {
        ensures((r: number) => 0 <= r && r <= 10);
        return x < 0 ? 0 : x > 10 ? 10 : x;
      }
      export function incorrect(): number { ensures((r: number) => r === 1); return 0; }
      export function read(): number { return calls; }
      export function write(): void { calls = 1; }
      export function shadow(calls: number): number { return calls; }
    `),
  ).toEqual({
    verified: ['clamp', 'shadow'],
    messages: [
      'The module variable calls can hold any number, so a function that uses it needs the float64 mode',
      'The module variable calls can hold any number, so a function that uses it needs the float64 mode',
      'Postcondition failed',
    ],
  });
});

test.each([
  'let state = 0; let ignored = ++state;',
  'function sideEffect(): number { return 1; } let ignored = sideEffect();',
  'let ignored = 1n / 0n;',
  'let first = 0, ignored = ++first;',
  'let { value } = { get value() { throw new Error(); } };',
])('a module let with effects does not stop the other functions: %s', async (declaration) => {
  const report = await check(`${declaration}\nexport function independent(): number { return 1; }`);
  expect(report.verified).toContain('independent');
  expect(report.messages).toEqual([]);
});

test('the safe integer bounds and Math.abs/sign/min/max need no contract pack', async () => {
  expect(
    await check(`
      export function next(a: number): number { requires(a < Number.MAX_SAFE_INTEGER); return a + 1; }
      export function edge(a: number): number { requires(a <= Number.MAX_SAFE_INTEGER); return a + 1; }
      export function low(): number { ensures((r: number) => r === Number.MAX_SAFE_INTEGER); return Math.abs(Number.MIN_SAFE_INTEGER); }
      export function top(a: number, b: number): number { ensures((r: number) => r >= a && r >= b && (r === a || r === b)); return Math.max(a, b); }
      export function bottom(a: number, b: number, c: number): number { ensures((r: number) => r <= a && r <= b && r <= c); return Math.min(a, b, c); }
      export function sign(a: number): number { ensures((r: number) => r * a === Math.abs(a)); return Math.sign(a); }
      export function first(a: number, b: number): number { ensures((r: number) => r === a); return Math.max(a, b); }`),
  ).toEqual({
    verified: ['next', 'low', 'top', 'bottom', 'sign'],
    messages: ['Unsafe integer arithmetic', 'Postcondition failed'],
  });
});

test.each([
  ['min', '<=', 'Infinity', '||'],
  ['max', '>=', '-Infinity', '&&'],
])('Math.%s of a spread array follows JavaScript', async (method, order, empty, joined) => {
  const code = (requires: string, ensures: string) =>
    check(
      `/** @requires ${requires}
     * @ensures ${ensures} */
    export function best(xs: readonly number[]): number { return Math.${method}(...xs); }`,
      'mixed',
    );
  const every = 'xs.every((x) => !Number.isNaN(x))';
  const zeros = 'xs.length === 2 && xs[0] === 0 && xs[1] === 0';
  const minus = `(Object.is(xs[0], -0) ${joined} Object.is(xs[1], -0))`;
  for (const [requires, ensures] of [
    ['true', `xs.every((x) => Number.isNaN(result) || result ${order} x)`],
    ['xs.length === 0', `result === ${empty}`],
    ['xs.some((x) => Number.isNaN(x))', 'Number.isNaN(result)'],
    [every, '!Number.isNaN(result)'],
    [`xs.length > 0 && ${every}`, 'xs.some((x) => Object.is(x, result))'],
    [zeros, `Object.is(result, -0) === ${minus}`],
  ] as const)
    expect(await code(requires, ensures), ensures).toEqual({ verified: ['best'], messages: [] });
  for (const [requires, ensures] of [
    ['true', `xs.every((x) => result ${order} x)`],
    ['true', `xs.every((x) => Number.isNaN(result) || result ${order[0]} x)`],
    ['xs.every((x) => Number.isFinite(x))', 'Number.isFinite(result)'],
    [every, 'xs.some((x) => x === result)'],
    ['xs.length === 1', '!Number.isNaN(result)'],
    [zeros, 'Object.is(result, 0)'],
    [zeros, 'Object.is(result, -0)'],
    ['xs.length > 20', 'false'],
  ] as const)
    expect(await code(requires, ensures), ensures).toEqual({ verified: [], messages: ['Postcondition failed'] });
});

test('Math.min and Math.max of a spread array of integers', async () => {
  const report = await check(
    `import type { int } from '@verifyscript/core';
    /** @ensures xs.length === 0 ? result === 0 : xs.every((x) => result >= x) && xs.some((x) => x === result) */
    export function largest(xs: readonly int[]): int { return xs.length === 0 ? 0 : Math.max(...xs); }
    /** @ensures result <= 7 && xs.every((x) => result <= x) */
    export function last(xs: readonly int[]): int { return Math.min(...xs, 7); }
    /** @ensures true */
    export function infinite(xs: readonly int[]): int { return Math.max(...xs); }
    /** @ensures xs.some((x) => x === result) */
    export function other(xs: readonly int[]): int { return Math.min(7, ...xs); }
    /** @requires xs.length > 0
     * @ensures !Object.is(result, -0) */
    export function minus(xs: readonly int[]): int { return Math.max(...xs); }`,
    'mixed',
  );
  expect(report).toEqual({
    verified: ['largest', 'last'],
    messages: ['Conversion to int requires a safe integer', 'Postcondition failed', 'Postcondition failed'],
  });
});

test('a spread array in Math.min and Math.max has limits', async () => {
  for (const [body, message] of [
    ['return Math.max(...xs, ...ys);', 'Math.max supports one spread argument. Call it once for each array'],
    ['return Math.min(...xs, next(ys));', 'Store this value in a const before the call, or put it before the spread'],
    // JavaScript runs the call first, and it can change what a later argument reads.
    ['return Math.min(...[next(ys), 7], ys.length);', 'The code in the spread runs before this argument'],
    ['return ys.map((y) => Math.max(y, ...xs)).length;', 'Impure array callback'],
  ] as const) {
    const { verified, messages } = await check(
      `export function next(xs: readonly number[]): number { return xs.length; }
    export function f(xs: readonly number[], ys: readonly number[]): number { ${body} }`,
      'mixed',
    );
    expect(verified, body).toEqual(['next']);
    expect(messages.join(), body).toContain(message);
  }
  const source = `/** @ensures result === Math.min(...xs) */
    export function f(xs: readonly number[]): number { return Math.min(...xs); }`;
  const stated = 'State what holds for all elements, as in xs.every((x) => result <= x)';
  expect((await check(source, 'mixed')).messages.join()).toContain(stated);
  // An engine can refuse so many arguments.
  const caught = await check(
    `/** @ensures result !== 5 */
    export function f(xs: readonly number[]): number {
      try { return Math.max(...xs) > 0 ? 1 : 0; } catch { return 5; }
    }`,
    'mixed',
  );
  expect(caught.messages).toEqual(['Postcondition failed']);
  // Safe integers have no infinity.
  const integers = await check('export function f(xs: readonly number[]): number { return Math.min(...xs); }');
  expect(integers.messages).toEqual(['Math.min of an empty array is infinite. Pass a number before the spread']);
});

test('Math.max spreads a bounded dense array after its fixed arguments', async () => {
  expect(
    await check(
      `
    /**
     * @requires xs.length <= 8 && xs.every(x => Number.isFinite(x))
     * @ensures result >= 0
     */
    export function maximum(xs: readonly number[]): number { return Math.max(0, ...xs); }
    /** @ensures Object.is(result, 0) */
    export function empty(): number { return Math.max(0, ...[]); }
    /** @ensures Object.is(result, 0) */
    export function zero(): number { return Math.max(0, ...[-0]); }
    /** @ensures result === 3 */
    export function three(): number { return Math.max(0, ...[1, 3, 2]); }
    /** @ensures result <= 2 */
    export function wrong(): number { return Math.max(0, ...[3]); }
    /** @ensures Number.isNaN(result) === Number.isNaN(x) */
    export function nan(x: number): number { return Math.max(0, ...[x, 1]); }
  `,
      'mixed',
    ),
  ).toEqual({
    verified: ['maximum', 'empty', 'zero', 'three', 'nan'],
    messages: ['Postcondition failed'],
  });
});

test('Math.max with fixed arguments takes an array of any length', async () => {
  expect(
    await check(
      `
    /** @ensures result >= 0 || Number.isNaN(result) */
    export function unbounded(xs: readonly number[]): number { return Math.max(0, ...xs); }
    /** @ensures result === 8 */
    export function literal(): number { return Math.max(0, 1, ...[1, 2, 3, 4, 5, 6, 7, 8]); }
    /** @ensures result >= 0 */
    export function wrong(xs: readonly number[]): number { return Math.max(0, ...xs); }
  `,
      'mixed',
    ),
  ).toEqual({ verified: ['unbounded', 'literal'], messages: ['Postcondition failed'] });
});

test('binary64 Math.min and Math.max order zeros and propagate NaN', async () => {
  expect(
    await check(
      `
      export function maxZero(): number { ensures((r: number) => Object.is(r, 0)); return Math.max(-0, 0); }
      export function minZero(): number { ensures((r: number) => Object.is(r, -0)); return Math.min(0, -0); }
      export function negativeMax(): number { ensures((r: number) => Object.is(r, -0)); return Math.max(-0, 0); }
      export function clamp(x: number): number { ensures((r: number) => r >= 0); return Math.max(x, 0); }
      export function absolute(x: number): number { ensures((r: number) => Number.isNaN(x) || r >= 0); return Math.abs(x); }`,
      'float64',
    ),
  ).toEqual({
    verified: ['maxZero', 'minZero', 'absolute'],
    messages: ['Postcondition failed', 'Postcondition failed'],
  });
});

test('postconditions read a reassigned parameter at entry', async () => {
  expect(
    await check(`
      export function inc(a: number): number { requires(a >= 0 && a <= 10); ensures((r: number) => r === a + 1); a = a + 1; return a; }
      export function stale(a: number): number { requires(a >= 0 && a <= 10); ensures((r: number) => r === a); a += 1; return a; }
      export function count(n: number): number {
        requires(n >= 0 && n <= 10);
        ensures((r: number) => r === n);
        const n0 = n;
        let k = 0;
        while (n > 0) {
          invariant(n >= 0 && k + n === n0);
          decreases(n);
          n--;
          k++;
        }
        return k;
      }
      export function flag(b: boolean): boolean { ensures((r: boolean) => r === !b); b = !b; return b; }`),
  ).toEqual({ verified: ['inc', 'count', 'flag'], messages: ['Postcondition failed'] });
});

test('a block-scoped local can shadow an outer local, which stays unchanged', async () => {
  expect(
    await check(`
      export function outer(a: number): number {
        requires(a >= 0 && a <= 10);
        ensures((r: number) => r === a);
        let x = a;
        { let x = 3; x = x + 1; }
        if (a > 2) { const x = 100; return x - 100 + a; }
        return x;
      }
      export function inner(a: number): number {
        requires(a >= 0 && a <= 10);
        ensures((r: number) => r === a + 2);
        const x = a;
        { const x = a + 1; { const x = a + 2; return x; } }
      }
      export function param(a: number): number {
        requires(a >= 0 && a <= 10);
        ensures((r: number) => r === a);
        { const a = 5; }
        return a;
      }
      export function leaked(a: number): number {
        requires(a >= 0 && a <= 10);
        ensures((r: number) => r === a);
        let x = a;
        { let x = 3; x = x + 1; }
        return x + 1;
      }`),
  ).toEqual({ verified: ['outer', 'inner', 'param'], messages: ['Postcondition failed'] });
});

test('defaults on proof-only functions are rejected', async () => {
  const spec = join(dir, 'spec.vts');
  writeFileSync(spec, 'spec function valid(x: number, y: number = 1): boolean { return x >= y; }\n');
  expect((await verify([spec], { numericMode: 'safe-integer' })).diagnostics.map((d) => d.message)).toEqual([
    'Defaults are supported only on parameters of first-order executable functions',
  ]);
});

// Each body returns 5 when every name means what JavaScript resolves it to.
test.each([
  ['a record', 'r: number', '{ const r = pair(); const s = r.a; { const r = 4; return r + s; } }'],
  ['an array by an array', 'xs: readonly number[]', '{ const xs = [5]; return xs[0]; }'],
  ['a number by an array', 'x: number', '{ const x = [5]; return x[0]; }'],
  ['a number by a mutable array', 'x: number', '{ const x: number[] = []; x.push(5); return x[0]; }'],
  [
    'a mutable array by a mutable array',
    'x: number',
    'const xs: number[] = [5]; { const xs: number[] = [7]; xs.push(8); xs[0] = 9; } return xs[0];',
  ],
  ['a mutable array by a number', 'x: number', 'const xs: number[] = [5]; { let xs = 7; xs = 8; } return xs[0];'],
  [
    'a mutable array after a number of the same name',
    'x: number',
    '{ let y = 7; y = 8; } const y: number[] = [5]; return y[0];',
  ],
  [
    'a number after a mutable array of the same name',
    'x: number',
    '{ const y: number[] = [7]; y.push(8); } let y = 4; y = y + 1; return y;',
  ],
  ['a parameter by a Map', 'm: number', 'const n = 5; { const m = new Map<number, number>(); m.set(1, 7); } return n;'],
  [
    'loop variables',
    'xs: readonly number[]',
    'requires(xs.every((x) => x === 5)); const x = 1; { const x = 2; for (const x of xs) { return x; } } return 5;',
  ],
  [
    'a loop variable by a local of the loop',
    'x: number',
    'let n = 0; for (let i = 0; i < 5; i++) { invariant(0 <= i && i <= 5 && n === i); { let i = 7; i = 8; } n = n + 1; } return n;',
  ],
  [
    'a reducer',
    'xs: readonly number[]',
    'requires(xs.length === 5); return xs.reduce((xs, x) => { invariant(xs === 5); return x - x + xs; }, 5);',
  ],
])('shadows %s like JavaScript', async (_name, parameter, body) => {
  const source = (result: number) => `
    function pair(): { readonly a: number; readonly b: number } {
      ensures((r: { readonly a: number; readonly b: number }) => r.a === 1);
      return { a: 1, b: 2 };
    }
    export function f(${parameter}): number { ${body.startsWith('requires') ? body.replace(';', `; ensures((r: number) => r === ${result});`) : `ensures((r: number) => r === ${result}); ${body}`} }`;
  expect(await check(source(5))).toEqual({ verified: ['pair', 'f'], messages: [] });
  expect((await check(source(6))).verified).toEqual(['pair']);
});

test('JSDoc optional parameters with a default check like TypeScript defaults', async () => {
  const file = join(dir, 'defaults.js');
  writeFileSync(
    file,
    `const STEP = 2;
/**
 * @param {number} a
 * @param {number} [b]
 * @returns {number}
 * @requires a >= 0 && a <= 10 && b >= 0 && b <= 10
 * @ensures result === a + b
 */
function add(a, b = STEP) {
  return a + (b ?? 0);
}
/**
 * @param {number} a
 * @returns {number}
 * @requires a >= 0 && a <= 10
 * @ensures result === a + 2
 */
export function omitted(a) {
  return add(a);
}
/**
 * @param {number} a
 * @returns {number}
 * @requires a >= 0 && a <= 10
 * @ensures result === a
 */
export function ignored(a) {
  return add(a);
}
`,
  );
  const report = await verify([file], { numericMode: 'safe-integer' });
  expect({ verified: report.verified, messages: report.diagnostics.map((d) => d.message) }).toEqual({
    verified: ['add', 'omitted'],
    messages: ['Postcondition failed'],
  });
});

test('the same forms keep binary64 semantics in the default numeric mode', async () => {
  expect(
    await check(
      `
      const HALF = 0.5;
      function scale(x: number, k = HALF): number { return x * k; }
      export function half(x: number): number { ensures((r: number) => Object.is(r, x * 0.5)); return scale(x); }
      export function whole(x: number): number { ensures((r: number) => Object.is(r, x)); return scale(x); }
      export function twice(x: number): number {
        ensures((r: number) => Object.is(r, x + x));
        x = x + x;
        { const x = -0; }
        return x ?? 1;
      }
      export function zero(): number { ensures((r: number) => Object.is(r, 0)); return Math.max(-0, 0); }
      export function nan(x: number): number { ensures((r: number) => r >= 0); return Math.max(x, 0); }`,
      'mixed',
    ),
  ).toEqual({
    verified: ['scale', 'half', 'twice', 'zero'],
    messages: ['Postcondition failed', 'Postcondition failed'],
  });
});

test('const arrows check concise returns, leading contracts and calls through the binding', async () => {
  const library = fixture(`
    import type { int } from '@verifyscript/core';
    export const clamp = (x: int, lo: int, hi: int): int => (x < lo ? lo : x > hi ? hi : x);
    export const step = (x: int): int => {
      requires(x >= 0 && x < 10);
      ensures((r: int) => r === x + 1);
      return x + 1;
    };
  `);
  const caller = fixture(`
    import type { int } from '@verifyscript/core';
    import { step } from './${basename(library, '.ts') + '.js'}';
    export const good = (): int => step(0);
    export const bad = (): int => step(10);
    export const wrong = (x: int): int => {
      ensures((r: int) => r > x);
      return x;
    };
  `);
  const report = await verify([library, caller]);
  expect(report.verified).toEqual(['clamp', 'step', 'good']);
  expect(report.diagnostics.map((d) => d.message)).toEqual([
    'Precondition failed calling step',
    'Postcondition failed',
  ]);
});

test('a concise arrow checks the return expression for overflow', async () => {
  const report = await check('export const inc = (n: number): number => n + 1;');
  expect(report.verified).toEqual([]);
  expect(report.messages[0]).toContain('safe integer');
});

describe('a module variable with a number (#2166)', () => {
  const run = (code: string, ensures: string, body: string, result = 'number') =>
    check(
      `let count = 0;
${code}
/** @ensures ${ensures} */
export function f(xs: readonly number[]): ${result} { ${body} }`,
      'mixed',
    );
  const problem = 'may get a value that is no number';
  const others = 'export function other(x: number): void { count = x * 1; }';

  test.each([
    ['', 'result >= 0', 'return Math.max(0, count++);'],
    ['', 'result >= 1', 'return ++count;'],
    ['export function reset(): void { count = 5; }', 'result >= 0', 'const id = count; count++; return id;'],
    [others, 'result >= 1', 'const c = count; return c > 1 ? c : 1;'],
    [others, 'result === 3', 'count = 7; count += +xs.length; count -= 1; return 3;'],
    [others, 'result === 5', 'return (count = 5);'],
    // Another variable with the same name.
    ['export function g(): void { let count = 5; count = -1; }', 'result >= 0', 'return count;'],
  ])('%s verifies %s: %s', async (code, ensures, body) => {
    const { verified, messages } = await run(code, ensures, body);
    expect(messages).toEqual([]);
    expect(verified).toContain('f');
  });

  test.each([
    ['', 'result === 0', 'return count++;'],
    ['', 'result > 0', 'return count++;'],
    ['', 'result >= 0', 'count--; return count;'],
    ['export function reset(): void { count = -5; }', 'result >= 0', 'return count;'],
    ['export function g(): void { count++; }', 'result < 9007199254740992', 'return count;'],
    ['export function g(): void { count = 0 / 0; }', 'result === result', 'return count;'],
    // Here 9007199254740994 + 1 rounds to 9007199254740996.
    ['export function g(): void { count = 9007199254740994; count++; }', 'result <= 9007199254740994', 'return count;'],
    [
      'export function g(): void { count = -9007199254740994; count--; }',
      'result >= -9007199254740994',
      'return count;',
    ],
    [others, 'result >= 0', 'return Math.max(0, count);'],
    [others, 'result === 0', 'return count - count;'],
    [others, 'result === 5', 'count = 5; return count;'],
    [`${others}\nexport function peek(): number { return count; }`, 'result === 0', 'return peek() - peek();'],
  ])('%s refutes %s: %s', async (code, ensures, body) => {
    const { verified, messages } = await run(code, ensures, body);
    expect(messages).toEqual(['Postcondition failed']);
    expect(verified).not.toContain('f');
  });

  test.each([
    ['export function g(x: any): void { count = x; }', problem],
    ["export function g(): void { count = 'a' as any; }", problem],
    ["export function g(): void { (count as any) = 'a'; }", problem],
    ['export function g(x: any): void { count += x; }', problem],
    ['export function g(x: any): void { [count] = x; }', problem],
    ['export function g(x: any): void { ({ count } = x); }', problem],
    ['export function g(x: any): void { for (count of x) {} }', problem],
    // The value of a pattern is not its default.
    ['export function g(x: any): void { [count = 5] = x; }', problem],
    ['export function g(x: any): void { ({ count = 5 } = x); }', problem],
    ['export function g(x: any): void { ({ a: count = 5 } = x); }', problem],
    ['export function g(x: any): void { ({ a: [count = 5] } = x); }', problem],
    ['export function g(x: any): void { for ([count = 5] of x) {} }', problem],
    ['export function g(x: any): void { for ({ a: count = 5 } of x) {} }', problem],
    // These operators give no number.
    ['export function g(): void { (count as any) = !1; }', problem],
    ['export function g(): void { (count as any) = !count; }', problem],
    ['export function g(): void { count = 1 + (!1 as any); }', problem],
    ['export function g(): void { (count as any) = 1 < 2; }', problem],
    ['export function g(): void { (count as any) = typeof 1; }', problem],
    ['export function g(): void { (count as any) = -10n; }', problem],
    ['const start: number = JSON.parse("[]"); export function g(): void { count = start; }', problem],
    // The initializer of an ambient const never runs.
    ['declare const start = 5; export function g(): void { count = start; }', problem],
    ['declare const start = 5; export function g(): void { count = count + start; }', problem],
    ['declare const start = 5; const next = start; export function g(): void { count = next; }', problem],
    ['declare global { const start = 5; } export function g(): void { count = start; }', problem],
    ['declare namespace N { const start = 5; } export function g(): void { count = N.start; }', problem],
    ['export function g(text: string): void { eval(text); }', 'eval'],
  ])('no function can read it with %s', async (code, message) => {
    const { verified, messages } = await run(code, 'true', 'return count;');
    expect(verified).not.toContain('f');
    expect(messages.join('\n')).toContain(message);
  });

  test.each([
    ['result === count', 'return count;', 'only executable code can read it'],
    ['true', 'let i = 0; while (i < count) i++; return i;', 'Read it into a const before the loop'],
    ['true', 'return xs.map((x) => x + count).length;', 'The module variable count can'],
  ])('stays unsupported with %s: %s', async (ensures, body, message) => {
    const { verified, messages } = await run('', ensures, body);
    expect(verified).toEqual([]);
    expect(messages).toEqual([expect.stringContaining(message)]);
  });
});

// Other code gives an ambient name its value, so nothing says that it is a number.
test.each([
  ['declare const start = 5; let count = start;'],
  ['declare const start = 5; const next = start; let count = next;'],
  ['declare const start = 5; let count = 1 + start;'],
  ['declare global { const start = 5; } let count = start;'],
  ['declare namespace N { const start = 5; } let count = N.start;'],
  ["import { start } from './ambient-start.js'; let count = start;"],
  // A global `start`, not the one of the namespace.
  ['// @ts-nocheck\ndeclare namespace N { const start = 5; } let count = start;'],
  ['// @ts-nocheck\nnamespace N { export const start = 5; } let count = start;'],
  ['// @ts-nocheck\ndeclare let count = 5;'],
  ["// @ts-nocheck\nimport { count } from './ambient-start.js';"],
])('a module variable does not start with an ambient value: %s (#2166)', async (code) => {
  writeFileSync(join(dir, 'ambient-start.d.ts'), 'export declare const start = 5;\nexport let count = 5;\n');
  const { verified } = await check(
    `${code}
/** @ensures result */
export function f(): boolean { return typeof count === 'number'; }`,
    'mixed',
  );
  expect(verified).not.toContain('f');
});

test('an isolated check reads the writes in the whole file (#2166)', async () => {
  const file = (set: string) => `let count = 0;
export function set(x) { ${set} }
/**
 * @returns {number}
 * @ensures result >= 0 */
export function next() { const id = count++; return id >= 0 ? id : 0; }
/**
 * @returns {number}
 * @ensures result >= 0 */
export function wrong() { return count; }
`;
  const run = async (set: string) => {
    const path = join(dir, `module-${++id}.js`);
    writeFileSync(path, file(set));
    return verify([path], { isolated: true });
  };
  expect(await run('count = +x;')).toMatchObject({
    verified: ['next'],
    diagnostics: [{ message: 'Postcondition failed' }],
  });
  expect((await run('count = x;')).verified).toEqual([]);
});

test('an optional module record can be read through a local snapshot', async () => {
  const run = (claim: string, extra = '', body = `policy !== undefined && name !== '' && policy.name === name`) =>
    check(
      `interface Policy { readonly name:string; }
let active: Policy | undefined;
export function install(policy: Policy): void { active = policy; }
${extra}
/** @ensures ${claim} */
export function isActive(name: string): boolean {
 const policy = active;
 return ${body};
}`,
      'mixed',
    );
  expect(await run("implies(result, name !== '')")).toEqual({
    verified: expect.arrayContaining(['isActive']),
    messages: [],
  });
  expect((await run('!result')).messages.join()).toContain('Postcondition failed');
  expect((await run('!result', '', 'policy === undefined || policy.name === policy.name')).messages.join()).toContain(
    'read each field once',
  );
  expect((await run('!result', '', 'policy === undefined')).messages.join()).toContain('Postcondition failed');
  expect((await run('!result', 'export function bad(value:any):void { active = value; }')).messages.join()).toContain(
    'module variable',
  );
});
