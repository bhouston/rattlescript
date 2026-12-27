import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { afterAll, describe, expect, test } from 'vitest';
import { compile, verify } from '../packages/core/src/verify.js';

// Arrays of unknown and any (#1031). An element can be any JavaScript value, also the array itself.
const dir = resolve(mkdtempSync('unknown-arrays-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let count = 0;
function save(text: string, extension = '.ts') {
  const file = join(dir, `case${count++}${extension}`);
  writeFileSync(file, text);
  return file;
}
async function check(text: string, extension?: string, isolated = false) {
  const { verified, diagnostics } = await verify([save(text, extension)], { isolated });
  return { verified, diagnostics, messages: diagnostics.map((d) => d.message) };
}
// oxlint-disable-next-line typescript/no-explicit-any -- evaluated fixtures are untyped JS
const load = (source: string): Promise<any> => import('data:text/javascript,' + encodeURIComponent(source));
/** The module without its contracts. */
const plain = (text: string) =>
  load(
    ts.transpileModule(text, {
      compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext },
    }).outputText,
  );
async function checked(file: string) {
  const { outputs, diagnostics } = await compile([file], { checkedExports: true });
  expect(diagnostics).toEqual([]);
  return load(outputs[0]!.javascript);
}

const self: unknown[] = [1];
self.push(self);
const shared = {};
const arrays: unknown[][] = [
  [],
  [NaN, 0],
  [-0],
  [0, NaN, NaN],
  [null, undefined],
  ['a', 1n, true],
  [shared, shared, [], () => 1, Symbol('s')],
  self,
];
const values = [NaN, 0, -0, null, undefined, 'a', 1n, true, shared, self];

const right = `
/** @ensures !result || exists(0, xs.length, (i) => xs[i] === x) */
export function has(xs: readonly unknown[], x: unknown): boolean {
  for (const y of xs) if (y === x) return true;
  return false;
}
/** @ensures result === xs.some((y) => y === x) */
export function found(xs: any[], x: any): boolean { return xs.indexOf(x) !== -1; }
/** @ensures result === xs.some((y) => y === x || (Number.isNaN(x) && Number.isNaN(y))) */
export function holds(xs: readonly any[], x: unknown): boolean { return xs.includes(x); }
/** @ensures result.length === xs.length + 1 && Object.is(result[xs.length], x)
 * @ensures forall(0, xs.length, (i) => Object.is(result[i], xs[i])) */
export function append(xs: any[], x: any): any[] { return [...xs, x]; }
/** @ensures result.every((x) => typeof x === 'number') && result.length <= xs.length */
export function numbers(xs: readonly unknown[]): unknown[] { return xs.filter((x) => typeof x === 'number'); }
/** @ensures result === undefined || Array.isArray(result) */
export function firstArray(xs: readonly unknown[]): unknown { return xs.find((x) => Array.isArray(x)); }
/** @ensures result.length === 2 && result[0] === null && Object.is(result[1], x) */
export function pair(xs: readonly unknown[], x: unknown): unknown[] {
  const made: unknown[] = ['a'];
  made[0] = null;
  made.push(x);
  return made;
}
/** @ensures result === (xs.length > 1 && xs[0] == null) */
export function missing(xs: readonly any[]): boolean { return xs.length > 1 && xs[0] == null; }
/** @ensures xs.length === 0 ? result === undefined : Object.is(result, xs[0]) */
export function head<T>(xs: readonly T[]): T | undefined { return xs.length === 0 ? undefined : xs[0]; }
/** @ensures xs.length === 0 ? result === undefined : Object.is(result, xs[0]) */
export function callsGeneric(xs: readonly unknown[]): unknown { return head(xs); }
/** @ensures xs.length === 0 ? result === undefined : Object.is(result, xs[0]) */
export function callsUnknown<T>(xs: readonly T[]): unknown { return callsGeneric(xs); }
`;
const names = [...right.matchAll(/function (\w+)/g)].map((match) => match[1]!);

test('verifies functions over arrays of any values, whose JavaScript gives what the contracts say', async () => {
  const { verified, messages } = await check(right);
  expect(messages).toEqual([]);
  expect(verified).toEqual(names);
  const module = await plain(right);
  for (const xs of arrays)
    for (const x of values) {
      expect(module.has(xs, x)).toBe(xs.some((y) => y === x));
      expect(module.found(xs, x)).toBe(xs.some((y) => y === x));
      expect(module.holds(xs, x)).toBe(xs.some((y) => y === x || (Number.isNaN(x) && Number.isNaN(y))));
      expect(module.append(xs, x)).toEqual([...xs, x]);
      expect(module.numbers(xs)).toEqual(xs.filter((y) => typeof y === 'number'));
      expect(module.firstArray(xs)).toBe(xs.find((y) => Array.isArray(y)));
      expect(module.pair(xs, x)).toEqual([null, x]);
      expect(module.missing(xs)).toBe(xs.length > 1 && (xs[0] ?? null) === null);
      expect(module.callsUnknown(xs)).toBe(xs[0]);
    }
});

test('--checked-exports accepts every element, and rejects a hole and a value that is no array', async () => {
  const module = await checked(
    save(`/** @ensures result === (xs.length > 0 && typeof xs[0] === 'number') */
export function f(xs: readonly unknown[]): boolean { return xs.length > 0 && typeof xs[0] === 'number'; }
/** @ensures result.length === xs.length && result.every((x, i) => Object.is(x, xs[i])) */
export function copy(xs: any[]): any[] { return [...xs]; }`),
  );
  for (const xs of arrays) {
    expect(module.f(xs)).toBe(typeof xs[0] === 'number');
    expect(module.copy(xs)).toEqual(xs);
  }
  // oxlint-disable-next-line no-sparse-arrays
  for (const wrong of [[, 1], { length: 1, 0: 1 }, null, 'a']) expect(() => module.f(wrong)).toThrow(TypeError);
});

const helpers = `
/** @ensures result === xs.length */
export function size(xs: readonly number[]): number { return xs.length; }
/** @ensures xs.length === 0 || Object.is(result, xs[0]) */
export function first(xs: readonly unknown[]): unknown { return xs.length === 0 ? null : xs[0]; }
/** @ensures result === (xs.length > 0 && xs[0] === null) */
export function nil(xs: readonly (number | null)[]): boolean { return xs.length > 0 && xs[0] === null; }
`;
const U = 'xs: readonly unknown[]';
const A = 'xs: readonly any[]';
const f = (params: string, body: string) =>
  `${helpers}/** @ensures result */\nexport function f${/\bT\b/.test(params) ? '<T>' : ''}(${params}): boolean { ${body} }`;

// Each claim is false for the given arguments, which only an array of unknown can hold.
test.each<[params: string, body: string, ...args: unknown[]]>([
  [U, 'return xs.every((x) => x === x);', [NaN]],
  [U, 'return xs.length === 0 || xs[0] === xs[0];', [NaN]],
  [U, 'return xs.includes(NaN) === (xs.indexOf(NaN) >= 0);', [NaN]],
  [`${U}, x: unknown`, 'return xs.includes(x) === xs.some((y) => Object.is(y, x));', [0], -0],
  [`${U}, x: unknown`, 'return xs.includes(x) === xs.some((y) => y === x);', [NaN], NaN],
  [U, "return xs.length === 0 || typeof xs[0] !== 'object' || xs[0] !== null;", [null]],
  [U, 'return !xs.some((x) => Array.isArray(x));', [[]]],
  [U, 'return xs.length < 2 || xs[0] !== xs[1];', [shared, shared]],
  [U, 'return xs.filter((x) => x != null).length === xs.length;', [null]],
  [U, 'return !xs.includes(undefined);', [undefined]],
  [A, 'return xs.length === 0 || !!xs[0];', [0]],
  ['x: unknown', 'const ys: unknown[] = [1]; ys[0] = x; return ys[0] === 1;', 2],
  ['x: unknown', 'const ys: unknown[] = []; ys.push(x); return ys[0] === x;', NaN],
  ['x: unknown, c: boolean', 'const ys: unknown[] = [x]; if (c) ys[0] = 5; return Object.is(ys[0], x);', 1, true],
  ['xs: readonly number[]', 'return xs.length === 0 || first(xs) === xs[0];', [NaN]],
  ['xs: readonly (number | null)[]', 'return xs.length === 0 || first(xs) !== null;', [null]],
  ['xs: readonly T[]', "return xs.length === 0 || typeof first(xs) !== 'string';", ['a']],
  ['xs: readonly T[]', 'const ys: readonly unknown[] = xs; return ys.every((y) => y === y);', [NaN]],
])('gives a counterexample for f(%s) { %s }', async (params, body, ...args) => {
  const text = f(params, body);
  const { verified, messages } = await check(text);
  expect(verified).not.toContain('f');
  expect(messages).toEqual(['Postcondition failed']);
  const module = await plain(text);
  expect(module.f(...args)).toBe(false);
});

const other = 'The value can be something other than number';
const mismatch = 'Expected readonly float64[], got unknown[]';
test.each([
  // TypeScript accepts these elements as any type.
  [A, 'return xs.length === 0 || xs[0] + 1 > 0;', '+ is unsupported on a value of type unknown or any'],
  [A, 'return xs.length === 0 || xs[0].foo;', 'A property or method is unsupported on a value of type unknown or any'],
  [A, 'return xs.length === 0 || xs[0]();', 'A property or method is unsupported on a value of type unknown or any'],
  [A, 'return xs.length === 0 || xs[0];', 'Expected boolean, got a value that can have another type'],
  [A, 'const ys: number[] = xs.slice(); return ys.length === 0 || ys[0] >= 0;', other],
  [U, 'return xs.length === 0 || (xs[0] as number) >= 0;', other],
  // Nor can the array stand for one with known elements.
  [A, 'const ys: readonly number[] = xs; return ys.length === 0;', mismatch],
  ['xs: any[]', 'return size(xs) === 0;', 'Expected the name of a float64[] array'],
  ['xs: any[]', 'return !nil(xs);', 'Expected the name of a (float64|null)[] array'],
  // Changes and other names of an array.
  ['xs: any[]', 'xs[0] = 1; return true;', 'Array parameter xs is changed here'],
  ['xs: any[]', 'xs.push(xs); return true;', 'Array parameter xs is changed here'],
  ['xs: any[]', 'const ys = xs; return ys.length >= 0;', 'or declare it as readonly any[]'],
  ['xs: any[]', 'const ys: unknown[] = []; ys.push(ys); return true;', 'Arrays support only .length and indexed reads'],
  [
    '',
    'const a: number[] = [1]; const b: readonly unknown[] = a; a.push(2); return b.length === 1;',
    'cannot be aliased',
  ],
  // Where no value of any type can be, its arrays cannot be either.
  ['xs: readonly unknown[][]', 'return true;', 'found an array of unknown'],
])('refuses f(%s) { %s }', async (params, body, message) => {
  const { verified, messages } = await check(f(params, body));
  expect(verified).not.toContain('f');
  expect(messages.join('\n')).toContain(message);
});

test('reads such an array in a field, and converts no other array to it', async () => {
  const { verified, messages } = await check(`
interface U { readonly xs: readonly unknown[] }
/** @requires o.xs.length > 0
 * @ensures Object.is(result, o.xs[0]) */
export function head(o: U): unknown { return o.xs[0]; }
/** @requires o.xs.length > 0
 * @ensures result === o.xs[0] */
export function same(o: U): unknown { return o.xs[0]; }
/** @requires o.xs.length > 0
 * @ensures true */
export function pass(o: { readonly xs: readonly number[] }): unknown { return head(o); }
`);
  expect(verified).toEqual(['head']);
  expect(messages).toHaveLength(2);
  expect(messages).toContain('Postcondition failed');
  expect(messages.join()).toContain('The elements of the argument need values of type unknown');
});

test('refuses a trusted function that can change such an array, and methods with one', async () => {
  const { verified, messages } = await check(`
/** @trusted
 * @ensures result === 0 */
export function grow(xs: unknown[]): number { xs.push(1); return 0; }
export class C {
  /** @ensures result === xs.length */
  size(xs: readonly unknown[]): number { return xs.length; }
}`);
  expect(verified).toEqual([]);
  expect(messages.join('\n')).toContain('Cannot trust grow: it can change the array xs');
  expect(messages.join('\n')).toContain('Arrays of unknown are unsupported here');
});

describe.each([false, true])('JSDoc types, isolated: %s', (isolated) => {
  test.each(['Array', 'any[]', 'Array<*>', '*[]', 'unknown[]', 'readonly any[]'])('{%s}', async (type) => {
    const text = (claim: string) => `/** @param {${type}} xs
 * @param {*} x
 * @returns {${type}}
 * @ensures ${claim} */
export function append(xs, x) { return [...xs, x]; }
/** @param {${type}} xs
 * @returns {boolean}
 * @ensures result === (xs.length > 0 && typeof xs[0] === 'number') */
export function starts(xs) { return xs.length > 0 && typeof xs[0] === 'number'; }
`;
    const good = await check(text('Object.is(result[xs.length], x)'), '.js', isolated);
    expect(good.messages).toEqual([]);
    expect(good.verified).toEqual(['append', 'starts']);
    const bad = await check(text('result[xs.length] === x'), '.js', isolated);
    expect(bad.messages).toEqual(['Postcondition failed']);
    expect(bad.verified).toEqual(['starts']);
  });

  test('{Array} is still no type for an array that changes, or of numbers', async () => {
    const { verified, messages } = await check(
      `/** @param {Array} xs
 * @returns {number}
 * @ensures true */
export function change(xs) { xs[0] = 1; return 0; }
/** @param {Array} xs
 * @returns {number}
 * @ensures true */
export function add(xs) { return xs.length === 0 ? 0 : xs[0] * 2; }
`,
      '.js',
      isolated,
    );
    expect(verified).toEqual([]);
    expect(messages).toEqual([
      expect.stringContaining('Array parameter xs is changed here'),
      expect.stringContaining('* is unsupported on a value of type unknown or any'),
    ]);
  });

  test('a method can read the length of an {Array}, but not write it', async () => {
    const text = (body: string, claim: string) => `/** @typedef {Array} Arr */
/** @returns {number}
 * @ensures result === 1 */
export function one() { return 1; }
export class C {
  constructor() {
    /** @type {number} */
    this.n = 0;
  }
  /** @param {Arr} xs
   * @param {number} n
   * @returns {number}
   * @ensures ${claim} */
  f(xs, n) { ${body} return xs.length; }
}
`;
    const good = await check(text('this.n = n;', 'Object.is(result, xs.length)'), '.js', isolated);
    expect(good.messages).toEqual([]);
    expect(good.verified).toContain('C.f');
    // `new C().f([], -0)` returns 0.
    const bad = await check(text('xs.length = n;', 'Object.is(result, n)'), '.js', isolated);
    expect(bad.verified).not.toContain('C.f');
    expect(bad.messages.join()).toContain('A write to the length of an array parameter is unsupported');
  });
});
