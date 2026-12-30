import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { afterAll, expect, test } from 'vitest';
import { loadProject } from '../packages/core/src/index.js';
import { compile, verify, verifyWithTests, type Options } from '../packages/core/src/verify.js';

// null and undefined in array elements, Map values and record fields (#525).
const dir = resolve(mkdtempSync('nullable-values-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let count = 0;
function fixture(text: string, extension = '.ts') {
  const file = join(dir, `case${count++}${extension}`);
  const imports = "import { assert, forall, invariant } from '@verifyscript/core';\n";
  const types = "import type { float32, int, uint8 } from '@verifyscript/core';\n";
  writeFileSync(file, extension === '.ts' ? imports + types + text : text);
  return file;
}
async function check(text: string, options?: Options, extension?: string) {
  const { verified, diagnostics } = await verify([fixture(text, extension)], options);
  return { verified, messages: diagnostics.map((d) => d.message) };
}
async function verifies(text: string, options?: Options, extension?: string) {
  const names = [...text.matchAll(/export function (\w+)/g)].map((m) => m[1]);
  expect(await check(text, options, extension)).toEqual({ verified: names, messages: [] });
}
const first = 'Compare it with null or undefined first';
const load = (javascript: string) =>
  import(/* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(javascript));

test('verifies functions over arrays with null and undefined', () =>
  verifies(`
/** @ensures result === null || result === undefined || result === xs[0] */
export function first(xs: readonly (int | null | undefined)[]): int | null | undefined { return xs.length > 0 ? xs[0] : undefined; }
export function guarded(xs: readonly (int | null)[]): int { if (xs.length > 0 && xs[0] !== null) return xs[0] + 0; return 0; }
/** @ensures result.length === xs.length
 * @ensures forall(0, xs.length, (i) => result[i] === (xs[i] ?? 0)) */
export function fill(xs: readonly (int | null)[]): readonly int[] { return xs.map((x) => x ?? 0); }
/** @ensures forall(0, xs.length, (i) => (result[i] === null) === (xs[i] < 0)) */
export function nullify(xs: readonly int[]): readonly (int | null)[] { return xs.map((x) => (x < 0 ? null : x)); }
/** @ensures result === xs.some((x) => x === null) */
export function hasNull(xs: readonly (number | null | undefined)[]): boolean { return xs.includes(null); }
/** @ensures result === xs.some((x) => x !== x) */
export function hasNaN(xs: readonly (number | null)[]): boolean { return xs.includes(NaN); }
/** @ensures result === -1 */
export function indexOfNaN(xs: readonly (number | null)[]): int { return xs.indexOf(NaN); }
/** @ensures xs.every((x) => x === undefined) || result !== undefined */
export function firstDefined(xs: readonly (int | undefined)[]): int | undefined { return xs.find((x) => x !== undefined); }
/** @ensures forall(0, result.length, (i) => result[i] !== null) */
export function withoutNull(xs: readonly (int | null)[]): readonly (int | null)[] { return xs.filter((x) => x !== null); }
/** @ensures result.length === 4 && result[0] === null && result[1] === null && result[2] === n && result[3] === undefined */
export function changes(n: int): readonly (int | null | undefined)[] {
  const r: (int | null | undefined)[] = [1, null];
  r.push(n, undefined);
  r[0] = null;
  return r;
}
/** @ensures result.length === xs.length + 2 && result[0] === null && result[result.length - 1] === 1
 * @ensures forall(0, xs.length, (i) => result[i + 1] === xs[i]) */
export function joined(xs: readonly (int | null)[]): readonly (int | null)[] { return [null, ...xs, 1]; }
/** @ensures result.length === 0 || result[0] === xs[1] */
export function rest(xs: readonly (string | null)[]): readonly (string | null)[] { return xs.slice(1); }
export function byte(xs: readonly (uint8 | null)[]): uint8 | null { return xs.length > 0 ? xs[0] : null; }
/** @ensures result >= 0 && result <= xs.length */
export function present(xs: readonly (int | null)[]): int {
  return xs.reduce((n: int, x, i) => { invariant(0 <= n && n <= i); return x === null ? n : n + 1; }, 0);
}
/** @ensures !result || xs.every((x) => x !== null) */
export function full(xs: readonly (int | null)[]): boolean {
  for (let i = 0; i < xs.length; i++) { invariant(i >= 0 && forall(0, i, (k) => xs[k] !== null)); if (xs[i] === null) return false; }
  return true;
}
/** @ensures result === (xs.length > 0 && xs[0] === undefined) */
export function literal(xs: readonly (bigint | null | undefined)[]): boolean {
  const ys: (bigint | null | undefined)[] = [0n, null, undefined];
  assert(ys[0] === 0n && ys[1] === null && ys[2] === undefined);
  return xs.length > 0 && xs[0] === ys[2];
}`));

test('verifies functions over Map values and record fields with null and undefined', () =>
  verifies(`
/** @ensures result === (m.has(k) ? m.get(k) : undefined) */
export function get(m: ReadonlyMap<string, int>, k: string): int | undefined { return m.get(k); }
/** @ensures m.has(k) || result === undefined */
export function getNullable(m: ReadonlyMap<string, int | null | undefined>, k: string): int | null | undefined { return m.get(k); }
/** @ensures result === (m.get(k) ?? 7) */
export function getOr(m: ReadonlyMap<string, int | null>, k: string): int { return m.get(k) ?? 7; }
/** @ensures result === undefined */
export function present(): int | undefined {
  const m = new Map<string, int | undefined>();
  m.set('a', undefined);
  assert(m.has('a') && m.size === 1 && !m.has('b') && m.get('b') === undefined);
  return m.get('a');
}
export function narrowed(m: ReadonlyMap<string, int>, k: string): int { const v = m.get(k); return v === undefined ? 0 : v; }
/** @ensures m.has(k) || result === 6 */
export function assigned(m: ReadonlyMap<string, int>, k: string): int { let v = m.get(k); if (v === undefined) v = 6; return v; }
type P = { readonly a: int | null; readonly b?: uint8; readonly s?: string | null };
/** @ensures result === (p.b ?? 1) */
export function field(p: P): int { return p.b === undefined ? 1 : p.b; }
/** @ensures result === 1 */
export function absent(): int { return field({ a: null }); }
/** @ensures result === 1 */
export function explicit(): int { return field({ a: 3, b: undefined, s: null }); }
/** @ensures result === 5 */
export function given(): int { return field({ a: 3, b: 5, s: 'x' }); }
export function length(p: P): int { return p.s == null ? 0 : p.s.length; }
/** @ensures result.a === null || result.a === x
 * @ensures x < 0 || result.b === undefined */
export function make(x: int): { readonly a: int | null; readonly b?: uint8 } { if (x < 0) return { a: x, b: 3 }; return { a: null }; }
/** @ensures result === 4 */
export function use(): int { const r = make(3); return r.b === undefined ? 4 : 3; }
/** @ensures x > 0 || !result.ok */
export function tagged(x: int): { readonly ok: true; readonly v: int | null } | { readonly ok: false } {
  if (x > 0) return { ok: true, v: null };
  return { ok: false };
}`));

type Value = number | null | undefined;
const lists: Value[][] = [
  [],
  [null],
  [undefined],
  [0],
  [undefined, null, -0],
  [NaN, null, 1, null],
  [1, undefined, NaN, undefined],
];
const callbacks = ['x === null', 'x === undefined', 'x == null', 'x !== null', 'x === 0', 'i === 1', '(x ?? 5) > 0'];
const values = ['null', 'undefined', 'NaN', '-0', '1'];
const operations = [
  'xs.length',
  ...values.flatMap((v) => [`xs.includes(${v})`, `xs.indexOf(${v})`]),
  ...callbacks.flatMap((c) => ['find', 'findIndex', 'some', 'every'].map((m) => `xs.${m}((x, i) => ${c})`)),
];
const shown = (value: unknown) => (Object.is(value, -0) ? '-0' : String(value));
const same = (text: string, value: unknown) =>
  typeof value === 'boolean' ? `(${text}) === ${value}` : `Object.is(${text}, ${shown(value)})`;
const T = 'number | null | undefined';

test('array operations have the results of JavaScript', async () => {
  // A return type for each kind of result keeps the comparison exact.
  const functions = lists.map((list, k) => {
    const statements = operations.map((text, i) => {
      const value: unknown = new Function('xs', `return ${text};`)(list);
      const type = typeof value === 'boolean' ? 'boolean' : text.includes('.find(') ? T : 'int';
      return `const r${i}: ${type} = ${text}; assert(${same(`r${i}`, value)});`;
    });
    const pins = list.map((x, i) => ` && Object.is(xs[${i}], ${shown(x)})`).join('');
    return `/** @requires xs.length === ${list.length}${pins} */
export function f${k}(xs: readonly (${T})[]): int { ${statements.join('\n')} return 0; }`;
  });
  await verifies(functions.join('\n'));
}, 60_000);

const arrays = [
  'xs.slice(1)',
  'xs.slice(-2, 9)',
  '[...xs]',
  '[null, ...xs, undefined, ...xs.slice(1)]',
  'xs.map((x) => x ?? null)',
  'xs.map((x, i) => (i === 1 ? undefined : x))',
  'xs.filter((x) => x != null)',
  'xs.filter((x) => x === undefined)',
];
test('new arrays have the elements of JavaScript', async () => {
  const functions = lists.map((list, k) => {
    const statements = arrays.map((text, i) => {
      const result = new Function('xs', `return ${text};`)(list) as Value[];
      const checks = [
        `r${i}.length === ${result.length}`,
        ...result.map((x, j) => `Object.is(r${i}[${j}], ${shown(x)})`),
      ];
      return `const r${i}: readonly (${T})[] = ${text}; assert(${checks.join(' && ')});`;
    });
    const pins = list.map((x, i) => ` && Object.is(xs[${i}], ${shown(x)})`).join('');
    return `/** @requires xs.length === ${list.length}${pins} */
export function f${k}(xs: readonly (${T})[]): int { ${statements.join('\n')} return 0; }`;
  });
  await verifies(functions.join('\n'));
}, 60_000);

const N = '(number | null | undefined)[]';
const P = '{ readonly a: number | null; readonly b?: number }';
// Each function breaks its contract for the arguments, in the checker and in Node.
test.each<[what: string, params: string, returns: string, body: string, ensures: string, args: unknown[]]>([
  [
    'null for undefined',
    `xs: readonly ${N}`,
    T,
    'return xs.find((x) => x === null);',
    'result !== null || xs.length === 0',
    [[null]],
  ],
  [
    'a found undefined for no match',
    `xs: readonly ${N}`,
    'boolean',
    'return xs.find((x) => x == null) === undefined;',
    'result === !xs.some((x) => x == null)',
    [[undefined]],
  ],
  [
    'no undefined among the elements',
    `xs: readonly ${N}`,
    'boolean',
    'return xs.includes(undefined);',
    '!result',
    [[undefined]],
  ],
  [
    'null for an undefined that includes finds',
    `xs: readonly ${N}`,
    'boolean',
    'return xs.includes(undefined);',
    'result === xs.some((x) => x == null)',
    [[null]],
  ],
  [
    'indexOf that finds NaN',
    `xs: readonly ${N}`,
    'boolean',
    'return xs.indexOf(NaN) >= 0;',
    'result === xs.includes(NaN)',
    [[NaN]],
  ],
  [
    'every element',
    'xs: readonly (number | null)[]',
    'boolean',
    'return xs.every((x) => x === null || x > 0);',
    'result === xs.every((x) => x !== null && x > 0)',
    [[null]],
  ],
  [
    'an element for a fallback',
    `xs: readonly ${N}`,
    'number',
    'return xs.length === 1 ? xs[0] ?? 4 : 4;',
    'xs.length !== 1 || Object.is(result, xs[0])',
    [[undefined]],
  ],
  [
    'a slice of present values',
    'xs: readonly (number | null)[]',
    'readonly (number | null)[]',
    'return xs.slice(1);',
    'result.every((x) => x !== null)',
    [[1, null]],
  ],
  [
    'a spread of present values',
    'xs: readonly (number | null)[]',
    'readonly (number | null)[]',
    'return [1, ...xs];',
    'result.every((x) => x !== null)',
    [[null]],
  ],
  [
    'an absent key for an undefined value',
    'm: ReadonlyMap<string, number | undefined>',
    'boolean',
    "return m.get('a') === undefined;",
    "result === !m.has('a')",
    [new Map([['a', undefined]])],
  ],
  [
    'null for a missing key',
    'm: ReadonlyMap<string, number | null>',
    'boolean',
    "return m.get('a') === null;",
    "result || m.has('a')",
    [new Map()],
  ],
  [
    'a value for null',
    'm: ReadonlyMap<string, number | null>',
    'number',
    "return m.get('a') ?? 7;",
    "!m.has('a') || Object.is(result, m.get('a'))",
    [new Map([['a', null]])],
  ],
  ['a default for null', `p: ${P}`, 'number', 'return p.a ?? 1;', 'Object.is(result, p.a)', [{ a: null }]],
  [
    'an absent field for null',
    `p: { readonly b?: number | null }`,
    'boolean',
    'return p.b === undefined;',
    'result === (p.b == null)',
    [{ b: null }],
  ],
  ['a present field', `p: ${P}`, 'number | undefined', 'return p.b;', 'result !== undefined', [{ a: 1 }]],
  [
    'the value from before a branch whose arms agree',
    `xs: readonly ${N}`,
    T,
    `let r: ${T} = 1; if (xs.length > 1) r = undefined; else r = undefined; return r;`,
    'result === 1',
    [[]],
  ],
  ['a value in a result', 'x: number', P, 'return { a: null };', 'result.b !== undefined', [1]],
])('does not prove %s', async (_, params, returns, body, ensures, args) => {
  const report = await check(`/** @ensures ${ensures} */\nexport function f(${params}): ${returns} { ${body} }`);
  expect(report).toEqual({ verified: [], messages: ['Postcondition failed'] });
  const name = params.split(':')[0]!;
  const code = `const result = ((${name}) => { ${body} })(${name}); return ${ensures};`;
  expect(new Function(name, ts.transpile(code, { target: ts.ScriptTarget.ES2022 }))(...args)).toBe(false);
});

test('proves what TypeScript assumes about a value', async () => {
  // TypeScript keeps a check of xs[0] after a write to xs[i] and after a push. The value can be another one.
  const { verified, messages } = await check(`
export function stale(i: int): int {
  const xs: (int | null)[] = [1, 2];
  if (i < 0 || i > 1) return 0;
  if (xs[0] !== null) { xs[i] = null; return xs[0]; }
  return 0;
}
export function bang(xs: readonly (int | null)[]): int { return xs.length > 0 ? xs[0]! : 0; }
export function getBang(m: ReadonlyMap<string, int | null>, k: string): int { return m.get(k)!; }
export function missing(m: ReadonlyMap<string, int>, k: string): int { return m.get(k)!; }
function isInt(x: int | null | undefined): x is int { return true; }
export function claims(p: { readonly a?: int | null }): int { return isInt(p.a) ? p.a : 0; }
export function found(xs: readonly (int | null)[]): int { return xs.find((x) => x !== null)!; }
export function callback(xs: readonly (int | null)[]): readonly int[] { return xs.map((x) => x!); }
export function bytes(xs: readonly (int | null)[]): readonly (uint8 | null)[] { return xs.map((x) => x); }
export function bound(xs: readonly (int | null)[]): int | null { return xs[0]; }
/** @ensures x === undefined || result === (x === null) */
export function operand(x: bigint | null | undefined, y: bigint): boolean { return x === 1n / y; }`);
  expect(verified).toEqual(['isInt']);
  expect(messages).toEqual([
    'The value can be null',
    'The value can be null',
    'm.get(k) can be null or undefined',
    'Map key may be missing',
    'p.a can be null',
    'The value can be undefined',
    'x can be null',
    'Return type invariant failed: uint8[]',
    'Array index out of bounds',
    'Division by zero',
  ]);
});

test('void is the same as undefined in an element, a value and a field', async () => {
  const source = `
/** @ensures (result === undefined) === (xs.length === 0 || xs[0] === undefined) */
export function element(xs: readonly (int | void)[]): int | void { return xs.length > 0 ? xs[0] : undefined; }
/** @ensures forall(0, xs.length, (i) => (result[i] === undefined) === (xs[i] === undefined)) */
export function copy(xs: readonly (int | void)[]): readonly (int | void)[] { return xs.map((x) => x); }
/** @ensures m.has('k') || result */
export function value(m: ReadonlyMap<string, int | void>): boolean { return m.get('k') === undefined; }
/** @ensures result === (p.a ?? p.b ?? 2) */
export function field(p: { readonly a: int | void; b?: uint8 | void | null }): int { return p.a ?? p.b ?? 2; }
/** @ensures result === (a ?? 2) */
export function bound({ a }: { a: int | void }): int { return a ?? 2; }
/** @ensures result.a === n */
export function make(n: int | void): { readonly a: int | void } { return { a: n }; }
export function local(): int { const xs: (int | void)[] = [undefined, 1]; xs.push(undefined); return xs.length; }
/** @ensures result === 0 || xs.length > 0 */
export function present(xs: readonly (int | void)[]): int { return xs.length > 0 ? xs[0]! : 0; }
/** @ensures !result */
export function wrongElement(xs: readonly (int | void)[]): boolean { return xs.includes(undefined); }
/** @ensures result === !m.has('k') */
export function wrongValue(m: ReadonlyMap<string, int | void>): boolean { return m.get('k') === undefined; }
/** @ensures result !== undefined */
export function wrongField(p: { readonly a: int | void }): int | void { return p.a; }`;
  const report = {
    verified: ['element', 'copy', 'value', 'field', 'bound', 'make', 'local'],
    messages: ['The value can be undefined', ...Array(3).fill('Postcondition failed')],
  };
  expect(await check(source)).toEqual(report);
  expect(await check(source.replaceAll('void', 'undefined'))).toEqual(report);
  const set = await check('export function f(x: ReadonlySet<string | void>): int { return 0; }');
  expect(set).toEqual({ verified: ['f'], messages: [] });
  // The wrong contracts are also wrong in Node.
  const run = (name: string, ...args: unknown[]) =>
    new Function(
      ts.transpile(source.replaceAll('export ', ''), { target: ts.ScriptTarget.ES2022 }) + `return ${name};`,
    )()(...args);
  expect(run('wrongElement', [undefined])).toBe(true);
  expect(run('wrongValue', new Map([['k', undefined]]))).toBe(true);
  expect(run('wrongField', { a: undefined })).toBe(undefined);
  expect(run('present', [undefined])).toBe(undefined);
});

test('a numeric enum cannot stand beside a missing value', async () => {
  for (const [params, value] of [
    ['x: readonly (E | null)[]', '0'],
    ['x: ReadonlyMap<string, E.A | undefined>', '0'],
    ['x: { readonly e?: E }', 'x.e ?? 0'],
    ['x: { readonly e: E.A | null }', 'x.e ?? 0'],
    ['{ e = 0 }: { e?: E | null }', '0'],
  ]) {
    // The declaration is an error of its own, because it runs code.
    const { verified, messages } = await check(`declare enum E { A, B }
export function f(${params}): int { return ${value}; }`);
    expect(verified).toEqual([]);
    expect(messages.join('\n')).toContain('Numeric enums are unsupported');
  }
});

test('a pattern can bind a missing value, and a default replaces only undefined', async () => {
  const source = `
/** @ensures result === (b === undefined ? a : b) */
export function either({ a, b }: { a: int; b?: int }): int { return b ?? a; }
/** @ensures result === n */
export function omits(n: int): int { return either({ a: n }); }
/** @ensures result === b */
export function byte({ b = 3 }: { b?: uint8 | null }): int | null { return b; }
/** @ensures result === null */
export function passes(): int | null { return byte({ b: null }); }
/** @ensures result === (p.b === undefined ? 3 : p.b) */
export function chooses(p: { b?: uint8 | null }): int | null { return p.b === undefined ? byte({}) : byte({ b: p.b }); }`;
  await verifies(source, { inlineCalls: true });
  const { verified, messages } = await check(
    `${source}
/** @ensures result !== null */
export function wrongNull({ b = 3 }: { b?: int | null }): int | null { return b; }
/** @ensures b !== undefined */
export function wrongAbsent({ b }: { b?: int }): int { return 0; }
export function forwards(p: { b?: uint8 | null }): int | null { return byte(p); }
export function range({ b = 300 }: { b?: uint8 | null }): int { return 0; }
/** @ensures p.b === undefined */
export function changes(p: { b?: int }): int { p.b = undefined; return 0; }`,
    { inlineCalls: true },
  );
  expect(verified).toEqual(['either', 'omits', 'byte', 'passes', 'chooses', 'changes']);
  expect(messages.sort()).toEqual([
    'Postcondition failed',
    'Postcondition failed',
    'Type invariant failed: uint8',
    'p.b can be undefined',
  ]);
  const wrongNull = new Function('{ b = 3 }', 'return b;');
  expect(wrongNull({ b: null })).toBe(null);
  expect(wrongNull({})).toBe(3);
});

test('get and find give elements of new arrays without a declared type', async () => {
  const { verified, messages } = await check(
    `
/** @ensures result.length === 1 && result[0] === (m.has('a') ? m.get('a') : undefined) */
export function got(m: ReadonlyMap<string, int | null>): Values { const ys = [m.get('a')]; return ys; }
/** @ensures result.length === xs.length && result.every((y) => y === (m.has('a') ? m.get('a') : undefined)) */
export function mapped(xs: readonly int[], m: ReadonlyMap<string, int | null>): Values { const ys = xs.map((x) => m.get('a')); return ys; }
/** @ensures result.length === 3 && result[1] === null && result[2] === 4 */
export function changed(xs: Values): Values { const ys = [xs.find((x) => x !== 4)]; ys.push(null, 4); return ys; }
/** @ensures result[0] !== undefined */
export function wrongGet(m: ReadonlyMap<string, int | null>): Values { const ys = [m.get('a')]; return ys; }
/** @ensures result[0] !== undefined */
export function wrongFind(xs: Values): Values { const ys = [xs.find((x) => x === null)]; return ys; }
export function text(m: ReadonlyMap<string, int | null>): string { return 'x' + m.get('a'); }`.replaceAll(
      'Values',
      'readonly (int | null | undefined)[]',
    ),
  );
  expect(verified).toEqual(['got', 'mapped', 'changed']);
  expect(messages).toEqual([
    `Expected values for +, got string and number|null|undefined. ${first}`,
    'Postcondition failed',
    'Postcondition failed',
  ]);
});

test('an array of a type parameter holds null and undefined as values of the parameter', async () => {
  const { verified, messages } = await check(`
export function one<T>(x: T): readonly T[] { return [x]; }
/** @ensures result */
export function includes<U>(y: U | undefined): boolean { const ys = one(y); return ys.includes(y) || ys.length !== 1; }
/** @ensures !result */
export function wrong<U>(y: U | undefined): boolean { const ys = one(y); return ys.includes(undefined); }
export function nullables(x: int | null): int { const ys = one(x); return ys.length; }
export function beside<T>(xs: readonly T[], x: T): int { const ys = xs.map((y) => (y === x ? null : y)); return ys.length; }`);
  expect(verified).toEqual(['one', 'includes']);
  expect(messages).toEqual([
    'Arrays of a type parameter are unsupported in a call where the type can be null or undefined',
    'An array cannot combine a type parameter with null or undefined',
    'Postcondition failed',
  ]);
});

test('built JavaScript keeps the types of locals that can hold null or undefined', async () => {
  const source = `export function built(x: int): readonly (int | null | undefined)[]
  ensures result.length === 3 && result[0] === x && result[1] === undefined && result[2] === null;
{ const r: (int | null | undefined)[] = [x, undefined]; r.push(null); return r; }
export function several(x: int): int
  ensures result === x;
{
  const a: (int | null)[] = [x], b: (int | void)[] = [];
  a.push(null);
  b.push(undefined);
  let last: int | null = null;
  for (let i = 0, y: int | null = x; i < 1; i++) y = null;
  last = x;
  return last;
}`;
  const { outputs, diagnostics } = await compile([fixture(source, '.vts')], {});
  expect(diagnostics).toEqual([]);
  const { javascript: code } = outputs[0]!;
  await verifies(code, {}, '.js');
  expect((await load(code)).built(1)).toEqual([1, undefined, null]);
  const wrong = code.replace('r.push(null)', 'r.push(undefined)');
  expect(await check(wrong, {}, '.js')).toEqual({ verified: ['several'], messages: ['Postcondition failed'] });
});

test.each([
  ['x: { readonly a: number } | null | string', 'return 0;', 'Expected bigint, number, boolean or string beside null'],
  [
    'x: { readonly toString?: string }',
    'return x.toString === undefined ? 0 : 1;',
    'Every object has a member toString',
  ],
  ['x: readonly (readonly number[] | null)[]', 'return 0;', 'need the type directly, as in (number | null)[]'],
  ['x: readonly (number | null)[]', 'const y: readonly number[] = x as number[]; return y.length;', ''],
  ['x: int', 'const y = [null, x]; return y.length;', 'Declare the type of an array whose first element is null'],
  ['x: boolean', 'const y: (boolean | null)[] = [x]; y.push(null); return 0;', 'numeric, bigint or string type'],
])('rejects %s in %s', async (params, body, message) => {
  const { verified, messages } = await check(`export function f(${params}): number { ${body} }`);
  expect(verified).toEqual([]);
  expect(messages[0]).toContain(message);
});

test.each([
  ['readonly (number | null)[]', 'return x.length;', 'Arrays of number | null are unsupported here'],
  ['ReadonlyMap<string, number | undefined>', 'return x.size;', 'Expected a parameter with a supported JSDoc type'],
  ['{ readonly a?: number }', 'return x.a ?? 0;', 'Expected a parameter with a supported JSDoc type'],
  ['ReadonlyMap<string, number>', "return x.get('a') === undefined ? 1 : 0;", 'x.get(key) can be undefined'],
  [
    'number',
    '\n/** @type {(number | null)[]} */\nconst xs = [x, null]; return xs.length;',
    'Expected plain types of locals',
  ],
  [
    'number',
    '\n/** @type {Map<string, number | null>} */\nconst m = new Map(); return m.size;',
    'Expected plain types of locals',
  ],
])('a method takes no missing value: %# %s', async (type, body, message) => {
  const { verified, messages } = await check(
    `export class A {
/** @param {${type}} x
 * @returns {number}
 * @ensures result >= 0 */
m(x) { ${body} } }`,
    { isolated: true },
    '.js',
  );
  expect(verified).toEqual([]);
  expect(messages[0]).toContain(message);
});

test('a parameter object says the same with and without exactOptionalPropertyTypes', async () => {
  const text = `import type { int } from '@verifyscript/core';
type P = { readonly a?: int };
/** @ensures result === (p.a === undefined) */
export function f(p: P): boolean { return p.a === undefined; }
/** @ensures result === false */
export function wrong(p: P): boolean { return f(p); }
/** @ensures result === true */
export function absent(): boolean { return f({}); }`;
  for (const exactOptionalPropertyTypes of [true, false]) {
    const folder = join(dir, 'exact' + exactOptionalPropertyTypes);
    mkdirSync(folder);
    const compilerOptions = {
      target: 'es2022',
      module: 'nodenext',
      strict: true,
      types: [],
      exactOptionalPropertyTypes,
    };
    writeFileSync(join(folder, 'tsconfig.json'), JSON.stringify({ compilerOptions }));
    writeFileSync(join(folder, 'a.ts'), text);
    const project = loadProject([join(folder, 'a.ts')]);
    const report = await verify(project.files, project);
    expect(report.verified).toEqual(['f', 'absent']);
    expect(report.diagnostics).toMatchObject([{ message: 'Postcondition failed' }]);
  }
});

test('an argument keeps what the type of its value says', async () => {
  const { verified, messages } = await check(`
type Wide = { readonly a: number; readonly b?: number | null };
/** @ensures result === (p.b === undefined) */
export function wide(p: Wide): boolean { return p.b === undefined; }
/** @ensures result === false */
export function widens(p: { readonly a: number; readonly b: number }): boolean { return wide(p); }
export function hidden(p: { readonly a: number }): boolean { return wide(p); }
export function refined(p: { readonly u?: uint8 }): boolean { return p.u === undefined || p.u <= 255; }
export function breaks(x: int): boolean { return refined({ u: x }); }`);
  expect(verified).toEqual(['wide', 'widens', 'refined']);
  expect(messages).toEqual([
    'The type of the argument needs a field b of a supported type',
    'Precondition failed calling refined',
  ]);
});

test('a package function takes no undefined field, which can stand for a default', async () => {
  const folder = join(dir, 'package');
  mkdirSync(join(folder, 'node_modules/acme'), { recursive: true });
  writeFileSync(join(folder, 'package.json'), '{"name":"shop","type":"module"}');
  writeFileSync(
    join(folder, 'node_modules/acme/package.json'),
    '{"name":"acme","version":"1.0.0","type":"module","types":"./index.d.ts"}',
  );
  writeFileSync(
    join(folder, 'node_modules/acme/index.d.ts'),
    `/** @ensures p.size === undefined || result === p.size */
export declare function pad(p: { readonly size?: bigint; readonly fill?: bigint | null }): bigint;
/** @ensures size === undefined || result === size */
export declare function take({ size }: { readonly size?: bigint }): bigint;
/** @ensures size === undefined || result === size */
export declare function slot({ size }: { readonly size: bigint | void }): bigint;`,
  );
  const run = async (body: string, ensures: string) => {
    const file = join(folder, 'main.ts');
    writeFileSync(
      file,
      `import { pad, slot, take } from 'acme';\n/** @ensures ${ensures} */\nexport function f(x: bigint, y?: bigint): bigint { ${body} }`,
    );
    const { verified, diagnostics } = await verify([file]);
    return { verified, messages: diagnostics.map((d) => d.message) };
  };
  expect(await run('return pad({ size: x, fill: null });', 'result === x')).toEqual({ verified: ['f'], messages: [] });
  expect(await run('return pad({ size: x, fill: null });', 'result > x')).toEqual({
    verified: [],
    messages: ['Postcondition failed'],
  });
  for (const name of ['take', 'slot'])
    expect(await run(`return ${name}({ size: x });`, 'result === x')).toEqual({ verified: ['f'], messages: [] });
  const omitted = 'does not show whether the field size has a default. Pass a value that is not undefined';
  for (const [body, message] of [
    ['return pad({ fill: null });', omitted],
    ['return pad({ size: y, fill: null });', 'got bigint|undefined'],
    ['return take({});', omitted],
    ['return take({ size: y });', 'got bigint|undefined'],
    ['return slot({ size: undefined });', 'got undefined'],
  ] as const) {
    const { verified, messages } = await run(body, 'true');
    expect(verified).toEqual([]);
    expect(messages[0]).toContain(message);
  }
});

test('a tested field of a record goes to a package function by name', async () => {
  const folder = join(dir, 'narrowed');
  mkdirSync(join(folder, 'node_modules/acme'), { recursive: true });
  writeFileSync(join(folder, 'package.json'), '{"name":"shop","type":"module"}');
  writeFileSync(
    join(folder, 'node_modules/acme/package.json'),
    '{"name":"acme","version":"1.0.0","type":"module","types":"./index.d.ts"}',
  );
  writeFileSync(
    join(folder, 'node_modules/acme/index.d.ts'),
    `/** @ensures p.b === undefined || result === p.b */
export declare function named(p: { readonly b?: bigint }): bigint;
/** @ensures p.b === undefined || p.b === null || result === p.b */
export declare function both(p: { readonly b?: bigint | null; readonly c?: bigint }): bigint;
/** @ensures true */
export declare function changes(p: { b?: bigint }): bigint;`,
  );
  type O = { b?: bigint | null; c?: bigint };
  const run = async (body: string, contract = '@ensures true', type = 'b?: bigint; c?: bigint') => {
    const file = join(folder, 'main.ts');
    const text = `/** ${contract} */\nexport function f(o: { ${type} }): bigint { ${body} }`;
    writeFileSync(file, `import { both, changes, named } from 'acme';\n${text}`);
    const { diagnostics } = await verify([file]);
    return diagnostics.map((d) => d.message);
  };
  const node = (body: string, o: O) => {
    // Each function of the package would replace a field that is undefined by its default.
    const acme = `const named = ({ b = -1n }) => b; const both = ({ b = -1n, c = -2n }) => (c === -2n ? c : b ?? 0n);`;
    return new Function('o', acme + body)(o) as bigint;
  };

  expect(await run('return named(o);', '@requires o.b !== undefined && o.b > 0n\n * @ensures result === o.b')).toEqual(
    [],
  );
  expect(await run('if (o.b === undefined) return 0n; return named(o);', '@ensures result === (o.b ?? 0n)')).toEqual(
    [],
  );
  expect(await run('return o.b !== undefined && o.b > 5n ? named(o) : 0n;')).toEqual([]);
  const nullable = 'b?: bigint | null; c?: bigint';
  expect(
    await run('return both(o);', '@requires o.b !== undefined && o.c !== undefined\n * @ensures true', nullable),
  ).toEqual([]);

  // With this argument, the package function would use a default in place of the field.
  for (const [body, o, message, type] of [
    ['return named(o);', {}, 'o.b can be undefined'],
    ['return named(o);', { b: undefined }, 'o.b can be undefined'],
    ['if (o.b !== undefined) return 0n; return named(o);', {}, 'o.b can be undefined'],
    ['return o.b !== undefined || o.c !== undefined ? named(o) : 0n;', { c: 1n }, 'o.b can be undefined'],
    ['if (o.b === undefined) return 0n; return both(o);', { b: 1n }, 'o.c can be undefined'],
    ['if (o.b === null || o.c === undefined) return 0n; return both(o);', { c: 1n }, 'o.b can be undefined', nullable],
  ] as const) {
    expect(await run(body, undefined, type)).toEqual([message]);
    expect(node(body, o)).toBeLessThan(0n);
  }

  // Clearing the field invalidates the guard before calling the package.
  expect(node('if (o.b === undefined) return 0n; o.b = undefined; return named(o);', { b: 1n })).toBe(-1n);
  for (const [change, message] of [
    ['o.b = undefined;', 'Unverified callee acme.named'],
    ['delete o.b;', 'Object parameter o.b is changed here'],
  ])
    expect((await run(`if (o.b === undefined) return 0n; ${change} return named(o);`)).join()).toContain(message);
  expect((await run('if (o.b === undefined) return 0n; return changes(o);')).join()).toContain(
    'it can change the field p.b',
  );
});

const tags = (params: string, returns: string, ensures: string) =>
  `/**\n${params} * @returns {${returns}}\n * @ensures ${ensures}\n */\n`;
const javascript = (right: boolean) =>
  tags(
    ' * @param {readonly (int | null)[]} xs\n',
    'int | null | undefined',
    right ? 'result !== null' : 'result != null',
  ) +
  'export function a(xs) { return xs.find((x) => x !== null); }\n' +
  tags(' * @param {ReadonlyMap<string, int>} m\n', 'boolean', right ? "result === !m.has('k')" : '!result') +
  "export function b(m) { return m.get('k') === undefined; }\n" +
  tags(' * @param {{ readonly v?: int | null }} p\n', 'int', right ? 'result === (p.v ?? 2)' : 'result === p.v') +
  'export function c(p) { return p.v ?? 2; }\n';
test.each<Options>([{}, { isolated: true }, { numericMode: 'safe-integer' }, { inlineCalls: true }])(
  'checks JSDoc types with %o',
  async (options) => {
    expect(await check(javascript(true), options, '.js')).toEqual({ verified: ['a', 'b', 'c'], messages: [] });
    const { verified, messages } = await check(javascript(false), options, '.js');
    expect(verified).toEqual([]);
    expect(messages).toEqual(Array(3).fill('Postcondition failed'));
  },
);

const native = `type P = { readonly a: int | null; readonly b?: int };
export function field(p: P): int | null
  requires p.b === undefined || p.b > 0;
  ensures result === (p.b ?? p.a);
{ return p.b ?? p.a; }
export function element(xs: readonly (int | null)[], i: int): int | null
  requires 0 <= i && i < xs.length && xs.includes(null);
  ensures result === xs[i];
{ return xs[i]; }
export function copy(xs: readonly (int | null)[]): readonly (int | null)[]
  ensures result.length === xs.length && forall(0, xs.length, (i) => result[i] === xs[i]);
{ return [...xs]; }`;
const map = `export function value(m: ReadonlyMap<string, int | undefined>): int | undefined
  requires m.has('k');
  ensures result === m.get('k');
{ return m.get('k'); }
export function nothing(p: { a: int | void }, xs: readonly (int | void)[]): readonly (int | void)[]
  ensures result.length === 2 && result[0] === p.a;
{ return [p.a, undefined]; }`;
test('checked exports accept what the type admits', async () => {
  const { outputs, diagnostics } = await compile([fixture(native, '.vts')], { checkedExports: true });
  expect(diagnostics).toEqual([]);
  const { field, element } = await load(outputs[0]!.javascript);
  expect(field({ a: null })).toBe(null);
  expect(field({ a: 4, b: undefined })).toBe(4);
  expect(field({ a: null, b: 2 })).toBe(2);
  expect(() => field({ a: 1, b: 0 })).toThrow('precondition failed');
  const inherited = Object.assign(Object.create({ b: 2 }), { a: 1 });
  const getter = {
    a: 1,
    get b() {
      throw new Error('should not read');
    },
  };
  for (const p of [{}, { a: undefined }, { a: 1, b: null }, { a: 1, b: 0.5 }, { a: '1' }, inherited, getter, null])
    expect(() => field(p)).toThrow('invalid argument p');
  expect(element([1, null], 1)).toBe(null);
  expect(() => element([1], 0)).toThrow('precondition failed');
  const hole: unknown[] = [null];
  hole.length = 2;
  for (const xs of [[null, undefined], hole, [null, 0.5]]) expect(() => element(xs, 0)).toThrow('invalid argument xs');
});

test('built JavaScript and declarations keep the contract', async () => {
  const { outputs, diagnostics } = await compile([fixture(native + '\n' + map, '.vts')], {});
  expect(diagnostics).toEqual([]);
  const { javascript: code, declarations } = outputs[0]!;
  await verifies(code, {}, '.js');
  const wrong = code.replace('return p.b ?? p.a', 'return p.a').replace("return m.get('k')", 'return undefined');
  expect(await check(wrong, {}, '.js')).toEqual({
    verified: ['element', 'copy', 'nothing'],
    messages: ['Postcondition failed', 'Postcondition failed'],
  });
  // TypeScript accepts the declarations.
  const file = join(dir, 'built.d.ts');
  writeFileSync(file, declarations);
  const program = ts.createProgram([file], {
    strict: true,
    target: ts.ScriptTarget.ES2022,
    types: [],
    skipLibCheck: false,
  });
  expect(program.getSemanticDiagnostics(program.getSourceFile(file)).map((d) => d.messageText)).toEqual([]);
});

// A specification call is replaced by its definition, where a read would lose what TypeScript knows about the name.
test.each([
  ['xs: readonly (int | null)[]', 'xs.length > 0 && half(xs[0], 0.25)'],
  ['p: { readonly a?: float64 }', 'half(p.a, 0.25)'],
  ['m: ReadonlyMap<string, float64>', "half(m.get('k'), 0.25)"],
])('has no JSDoc form for %s in %s', async (params, clause) => {
  const code = `spec function half(x: float64 | null | undefined, y: float64): boolean { return x == null || x !== y; }
export function f(${params}): int requires ${clause}; { return 0; }`;
  expect((await compile([fixture(code, '.vts')], {})).diagnostics).toMatchObject([
    { message: 'An argument that can be null or undefined has a JSDoc form only as a name' },
  ]);
});

test('a package with built declarations keeps the types of its fields', async () => {
  const { outputs } = await compile([fixture(native, '.vts')], {});
  const folder = join(dir, 'built');
  mkdirSync(join(folder, 'node_modules/acme'), { recursive: true });
  writeFileSync(join(folder, 'package.json'), '{"name":"shop","type":"module"}');
  writeFileSync(
    join(folder, 'node_modules/acme/package.json'),
    '{"name":"acme","version":"1.0.0","type":"module","types":"./index.d.ts"}',
  );
  writeFileSync(join(folder, 'node_modules/acme/index.d.ts'), outputs[0]!.declarations);
  const file = join(folder, 'main.ts');
  writeFileSync(
    file,
    `import type { int } from '@verifyscript/core';
import { copy, field } from 'acme';
/** @ensures result === 3 */
export function present(x: int | null): int | null { return field({ a: x, b: 3 }); }
/** @ensures result === x */
export function wrong(x: int | null): int | null { return field({ a: x, b: 3 }); }
export function fraction(x: number): int | null { return field({ a: x, b: 3 }); }
/** @ensures result === xs.length */
export function length(xs: readonly (int | null)[]): int { const ys = copy(xs); return ys.length; }`,
  );
  const { verified, diagnostics } = await verify([file]);
  expect(verified).toEqual(['present', 'length']);
  expect(diagnostics.map((d) => d.message)).toEqual([
    'Postcondition failed',
    'Conversion to int requires a safe integer',
  ]);
});

test('generated tests pass missing values', async () => {
  const file = fixture(
    tags(' * @param {readonly (int | null)[]} xs\n', 'int', 'result === 0') +
      'export function f(xs) { return xs.length > 0 && xs[0] === null ? 1 : 0; }',
    '.js',
  );
  const output = join(dir, 'generated.test.mjs');
  const { tests } = await verifyWithTests([file], output);
  expect(tests).toContain('null');
  writeFileSync(output, tests!);
  const run = spawnSync(process.execPath, ['--test', output], { encoding: 'utf8' });
  expect(run.status).toBe(1);
  expect(run.stdout).toContain('AssertionError');
});

test('an explicit test distinguishes a missing array element from an in-bounds read', async () => {
  await verifies(`
/** @ensures xs.length > 0 || result === 0 */
export function first(xs: readonly number[]): number {
  const x = xs[0];
  if (x === undefined) return 0;
  return x;
}
/** @ensures result === (xs.length === 0) */
export function missing(xs: readonly string[]): boolean { return undefined === xs[0]; }
/** @ensures result === (i >= 0 && i < xs.length) */
export function present(xs: readonly bigint[], i: int): boolean { return xs[i] !== undefined; }
/** @ensures result === 3n */
export function before(xs: readonly bigint[]): bigint { return xs[-1] ?? 3n; }
/** @ensures result === 'none' */
export function fraction(xs: readonly string[]): string { return xs[1.5] ?? 'none'; }
/** @ensures xs.length > 0 || result === 1 */
export function fallback(xs: readonly (int | null | undefined)[]): int { return xs[0] ?? 1; }
/** @ensures xs.length > 0 || result */
export function empty(xs: readonly boolean[]): boolean { return !xs[0]; }
`);
});

test('a missing, present or undefined element still refutes false claims', async () => {
  expect(
    await check(`
/** @ensures result */
export function always(xs: readonly int[]): boolean { return xs[0] !== undefined; }
/** @requires xs.length > 0
 * @ensures result */
export function defined(xs: readonly (int | undefined)[]): boolean { return xs[0] !== undefined; }
/** @ensures result === 1 */
export function one(xs: readonly int[]): int { return xs[0] ?? 1; }
export function unguarded(xs: readonly int[]): int { return xs[0]; }
`),
  ).toEqual({ verified: [], messages: [...Array(3).fill('Postcondition failed'), 'Array index out of bounds'] });
});

test('a logical OR gives a fallback for a missing or falsy array element', async () => {
  await verifies(
    `
/** The English ordinals of Day.js.
 * @param {int} n
 * @returns {string}
 * @requires 0 <= n && n <= 9
 * @ensures result === (n === 1 ? "st" : "th") */
export function suffix(n) {
  const labels = ["th", "st"];
  return labels[n] || labels[0];
}`,
    { isolated: true },
    '.js',
  );
  await verifies(`
/** @ensures result === (xs.length > 0 && xs[0] !== '' ? xs[0] : 'none') */
export function first(xs: readonly string[]): string { return xs[0] || 'none'; }
/** @ensures result === (i === 1 ? 2 : 9) */
export function changed(i: number): number { const xs = [1]; xs.push(2); xs[0] = 0; return xs[i] || 9; }
/** @ensures result !== '' */
export function held(xs: readonly (string | null)[], i: int): string { const x = xs[i]; return x || 'none'; }
/** @ensures result === (xs[i] || 1n) */
export function clause(xs: readonly bigint[], i: int): bigint { return (xs[i]) || 1n; }
/** @requires 0 <= n && n <= 99
 * @ensures result === 'st' || result === 'th' */
export function ordinal(n: int): string { const s = ['th', 'st']; return s[n - 20] || s[n] || s[0]; }
/** @requires 0 <= n && n <= 99
 * @ensures result === (n === 1 || n === 21 ? 7 : 5) */
export function twice(n: int): number { const s = [5, 7]; return s[n - 20] || s[n] || s[0]; }
/** @ensures result === (x !== null ? x : xs.length > 1 ? xs[1] : 5n) */
export function chain(x: bigint | null, xs: readonly bigint[]): bigint { return x ?? xs[1] ?? 5n; }
`);
});

test('a fallback for an array element agrees with Node', async () => {
  const lines: string[] = [];
  for (const table of ["['a', '']", '[0, 5]', '[0n, 7n]'])
    for (const index of ['-1', '-0', '0.5', '1', '2', 'NaN', '-Infinity'])
      for (const operator of ['||', '??']) {
        const fallback = table.includes("'") ? "'none'" : table.includes('n') ? '9n' : '9';
        // oxlint-disable-next-line no-new-func
        const value = new Function(`return ${table}[${index}] ${operator} ${fallback}`)() as string | number | bigint;
        const shown = typeof value === 'bigint' ? `${value}n` : typeof value === 'string' ? `'${value}'` : value;
        const add = (name: string, test: string) =>
          lines.push(`/** @requires ${index === 'NaN' ? 'Number.isNaN(i)' : `i === ${index}`}
 * @ensures result ${test} ${shown} */
export function ${name}${lines.length}(i: number) { const xs = ${table}; return xs[i] ${operator} ${fallback}; }`);
        add('right', '===');
        add('wrong', '!==');
      }
  const { verified, messages } = await check(lines.join('\n'));
  expect(verified).toEqual(lines.flatMap((_, k) => (k % 2 ? [] : [`right${k}`])));
  expect(messages).toEqual(Array(lines.length / 2).fill('Postcondition failed'));
}, 300_000);

test('a fallback leaves the bounds check on every other array read', async () => {
  const report = await check(`
/** @requires 0 <= n && n <= 9
 * @ensures result === (n === 1 ? 'st' : 'nd') */
export function wrong(n: int): string { const labels = ['th', 'st']; return labels[n] || labels[0]; }
/** @requires 0 <= n && n <= 9 */
export function second(n: int): string { const labels = ['th', 'st']; return labels[n] || labels[n + 1]; }
export function right(xs: readonly string[], s: string): string { return s || xs[0]; }
export function last(xs: readonly string[]): string { return xs[0] || xs[1] || xs[2]; }
export function not(xs: readonly boolean[], b: boolean): boolean { return !(b || xs[0]); }
export function plain(xs: readonly string[]): string { return xs[0]; }
export function test(xs: readonly boolean[]): boolean { return xs[0] || false; }
export function later(xs: readonly string[]): int { const x = xs[0]; const y = x || 'none'; return x.length + y.length; }
`);
  const bounds = 'Array index out of bounds';
  expect(report).toEqual({
    verified: [],
    messages: ['Postcondition failed', bounds, bounds, bounds, bounds, bounds, bounds, 'x can be undefined'],
  });
});

const timeUnit = (body: string) => `
/** The helper of date-fns.
 * @ensures !Number.isNaN(result)
 * @ensures implies(value === '', Object.is(result, 0)) */
export function subject(value: string): number { return ${body}; }`;
const parsed = "(value && parseFloat(value.replace(',', '.')))";

test('a second fallback drops the empty string that the first operand leaves', async () => {
  await verifies(timeUnit(`${parsed} || 0`));
  await verifies(`
/** @ensures Object.is(result, s === '' || n === 0 || Number.isNaN(n) ? 0 : n) */
export function text(s: string, n: number): number { return (s && n) || 0; }
/** @ensures Object.is(result, b && n !== 0 && !Number.isNaN(n) ? n : 0) */
export function flag(b: boolean, n: number): number { return (b && n) || 0; }
/** @ensures result === (n !== 0 && !Number.isNaN(n) && s !== '' ? s : 'none') */
export function name(n: number, s: string): string { return (n && s) || 'none'; }
/** @ensures ((s && n) || 0) === result */
export function clause(s: string, n: int): number { return s === '' ? 0 : n; }
`);
  // oxlint-disable-next-line no-new-func
  const run = new Function('value', `return ${parsed} || 0`) as (value: string) => number;
  expect(['', 'bad', '-0', '1,5', 'Infinity'].map(run)).toEqual([0, 0, 0, 1.5, Infinity]);
  // The results of Node, and one wrong claim for each fallback.
  const { verified, messages } = await check(`
/** @ensures result !== 0 */
export function dropped(s: string, n: number): number { return (s && n) || 0; }
/** @ensures !Number.isNaN(result) */
export function kept(s: string, n: number): number { return (s && n) || NaN; }`);
  expect({ verified, messages }).toEqual({ verified: [], messages: Array(2).fill('Postcondition failed') });
});

test('the empty string escapes without the second fallback', async () => {
  const { verified, messages } = await check(timeUnit(parsed));
  expect(verified).toEqual([]);
  expect(messages[0]).toMatch(/not assignable to type 'number'/);
  // TypeScript accepts any for a number.
  const any = await check(`
/** @ensures true */
export function f(value: any, n: number): number { return value && n; }`);
  expect(any).toMatchObject({
    verified: [],
    messages: [expect.stringContaining('a value that can have another type')],
  });
});
