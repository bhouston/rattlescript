import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { afterAll, expect, test } from 'vitest';
import { expectProofPair } from './proof-pair.js';
import { compile, verify, verifyWithTests, type Options } from '../packages/core/src/verify.js';

// Values of type unknown and any (#390).
const dir = resolve(mkdtempSync('unknown-values-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let count = 0;
const compilerOptions = { lib: ['lib.es2022.d.ts', 'lib.dom.d.ts'], types: [] };
function fixture(text: string, extension = '.ts') {
  const file = join(dir, `case${count++}${extension}`);
  writeFileSync(file, text);
  return file;
}
async function check(text: string, extension?: string, options: Options = {}) {
  const { verified, diagnostics } = await verify([fixture(text, extension)], { compilerOptions, ...options });
  return { verified, diagnostics, messages: diagnostics.map((d) => d.message) };
}
async function verifies(text: string, extension?: string, options?: Options) {
  const names = [...text.matchAll(/^\s*(?:export )?function (\w+)/gm)].map((m) => m[1]);
  const { verified, messages } = await check(text, extension, options);
  expect({ verified: verified.toSorted(), messages }).toEqual({ verified: names.toSorted(), messages: [] });
}

test('verifies functions that test and narrow a value of any type', () =>
  verifies(`
/** @ensures result === (typeof value === 'number') */
export function isNumber(value: unknown): value is number { return typeof value === 'number'; }
/** @ensures result === (x === null || x === undefined) */
export function isNil(x: unknown): x is null | undefined { return x == null; }
/** @ensures result === (value instanceof Date) */
export function isDate(value: unknown): value is Date { return value instanceof Date; }
/** @ensures implies(x === null, !result) */
export function isBlob(x: unknown): x is Blob {
  if (typeof Blob === 'undefined') { return false; }
  return x instanceof Blob;
}
/** @ensures implies(result, Number.isInteger(value)) */
export function isLength(value?: any): boolean { return Number.isSafeInteger(value) && (value as number) >= 0; }
/** @ensures implies(typeof value === 'object', !result || value === null) */
export function isPrimitive(value: unknown): value is null | undefined | string | number | boolean | symbol | bigint {
  return value == null || (typeof value !== 'object' && typeof value !== 'function');
}
/** @ensures Object.is(result, x) */
export function id(x: unknown): unknown { return x; }
/** @ensures result */
export function same(x: any): boolean { return Object.is(id(x), x); }
/** @ensures result >= 0 || Number.isNaN(result) || result === -1 */
export function abs(x: unknown): number { return isNumber(x) ? Math.abs(x) : -1; }
/** @ensures result === (value === other || (Number.isNaN(value) && Number.isNaN(other))) */
export function eq(value: any, other: any): boolean {
  return value === other || (Number.isNaN(value) && Number.isNaN(other));
}
/** @ensures typeof x === 'string' ? result === x.length : result === 0 */
export function size(x: any): number { if (typeof x === 'string') return x.length; return 0; }
/** @ensures implies(typeof x === 'bigint', result === x + 1n) */
export function next(x: unknown): bigint { return typeof x === 'bigint' ? x + 1n : 0n; }
/** @ensures result === (x === true) */
export function flag(x: unknown): boolean { return typeof x === 'boolean' && x; }
/** @ensures result === null || result === x */
export function text(x: unknown): string | null { return typeof x === 'string' ? x : null; }
/** @ensures x == null ? result === 0 : Object.is(result, x) */
export function orZero(x: unknown): unknown { return x ?? 0; }
/** @ensures result === (typeof x === 'symbol' || typeof x === 'function' || typeof x === 'undefined') */
export function noJson(x: unknown): boolean {
  return 'symbol' === typeof x || typeof (x) == 'function' || !(typeof x !== 'undefined');
}
export function assertNumber(x: unknown): asserts x is number { if (typeof x !== 'number') throw new Error('No number'); }
/** @ensures Object.is(result, x) */
export function checked(x: unknown): number { assertNumber(x); return x; }
/** @requires typeof x === 'number'
 * @ensures Object.is(result, x) */
export function cast(x: unknown): number { return x as number; }
export function calls(x: any): number { return cast(3) + (typeof x === 'number' ? cast(x) : 0); }
/** @ensures result === 'a' || Object.is(result, x) */
export function local(x: unknown, n: number): unknown { let y = x; if (n > 0) { y = 'a'; } return y; }
/** @ensures result.length === xs.length */
export function captured(xs: readonly number[], x: unknown): readonly number[] {
  return xs.map((v) => (typeof x === 'number' ? x : v));
}
`));

test.each([
  ['.js', {}],
  ['.js', { isolated: true }],
  ['.js', { numericMode: 'float64' }],
] as [string, Options][])('verifies types in comments (%s, %o)', (extension, options) =>
  verifies(
    `
/**
 * @param {unknown} x
 * @returns {boolean}
 * @ensures result === (typeof x === 'number')
 */
export function a(x) { return typeof x === 'number'; }
/**
 * @param {*} x
 * @returns {number}
 * @ensures Object.is(result, typeof x === 'number' ? x : 0)
 */
export function b(x) { if (typeof x == 'number') return x; return 0; }
/**
 * @param {any} [x]
 * @returns {boolean}
 * @ensures result === (x instanceof Map || Array.isArray(x))
 */
export function c(x) { return x instanceof Map || Array.isArray(x); }
/**
 * @returns {boolean}
 * @ensures !result
 */
export function d() { return c(); }
/**
 * @param {any} x
 * @returns {number}
 * @requires typeof x === 'number'
 */
export function e(x) { return /** @type {number} */ (x); }
`,
    extension,
    options,
  ),
);

test('verifies and builds a .vts file', async () => {
  const file = fixture(
    `
export function isNumber(x: unknown): boolean
  ensures result === (typeof x === 'number');
{
  return typeof x === 'number';
}
`,
    '.vts',
  );
  const { outputs, diagnostics } = await compile([file], { checkedExports: true });
  expect(diagnostics).toEqual([]);
  expect(outputs[0]!.declarations).toContain('isNumber(x: unknown): boolean');
});

const isObject = (contract: string, keyword = 'var') => `
/**
 * @param {unknown} value
 * @returns {boolean}
 * @ensures ${contract}
 */
export function isObject(value) {
  ${keyword} type = typeof value;
  return value != null && (type == 'object' || type == 'function');
}`;
const objectOrFunction = "(typeof value === 'object' || typeof value === 'function')";
test.each(['const', 'let', 'var'])('verifies a comparison with a typeof that a %s keeps', async (keyword) => {
  for (const isolated of [false, true]) {
    await verifies(isObject(`result === (value !== null && ${objectOrFunction})`, keyword), '.js', { isolated });
    const { verified, diagnostics } = await check(isObject(`result === ${objectOrFunction}`, keyword), '.js', {
      isolated,
    });
    expect(verified).toEqual([]);
    expect(diagnostics.map((d) => [d.message, d.counterexample?.value])).toEqual([['Postcondition failed', 'null']]);
  }
});

test('a local keeps the typeof of the value at its declaration', async () => {
  await verifies(`
/** @ensures result === (typeof x === 'number') */
export function assigned(x: any): boolean { const type = typeof x; x = 'a'; return 'number' === type; }
/** @ensures result === (n > 0 ? typeof x === 'number' : typeof x !== 'string') */
export function branches(x: any, n: number): boolean {
  if (n > 0) { var type = typeof x; return type === 'number'; }
  else { var type = typeof x; return type !== 'string'; }
}
/** @ensures result === (typeof x === 'number') */
export function shadowed(x: any, y: string): boolean {
  const type = typeof x;
  { const type = typeof y; if (type !== 'string') return !y; }
  return type === 'number';
}
/** @ensures result === (typeof x === 'number' && typeof y === 'string') */
export function several(x: any, y: any): boolean {
  const a = typeof x, b = typeof (y);
  return a === 'number' && !(b != 'string');
}
/** @ensures result === (o.p !== undefined) */
export function field(o: { readonly p?: number }): boolean { const type = typeof o.p; return type === 'number'; }
/** @ensures !result */
export function element(): boolean {
  const xs: (number | null)[] = [null];
  const type = typeof xs[0];
  xs[0] = 1;
  return type === 'number';
}
/** @ensures result === 1 || typeof x === 'number' */
export function head(x: any): number {
  for (let i = 0, type = typeof x; i < 1; i++) { x = 1; if (type === 'number') return 2; }
  return 1;
}
/** @ensures result.length === xs.length */
export function captured(xs: readonly number[], x: any): readonly number[] {
  const type = typeof x;
  return xs.map((v) => (type === 'number' ? 1 : v));
}
`);
  const { verified, messages } = await check(`
/** @ensures result === (typeof x === 'string') */
export function assigned(x: any): boolean { const type = typeof x; x = 'a'; return type === 'string' || typeof x === 'string'; }
/** @ensures !result */
export function iterations(): boolean {
  let x: any = 'a';
  let last = false;
  for (let i = 0; i < 2; i++) { const type = typeof x; x = 1; last = type === 'number'; }
  return last;
}
/** @ensures !result */
export function element(): boolean {
  const xs: (number | null)[] = [1];
  const type = typeof xs[0];
  xs[0] = null;
  return type === 'number';
}
`);
  expect(verified).toEqual([]);
  expect(messages).toEqual(Array(3).fill(expect.stringMatching(/^Postcondition failed/)));
});

test('compiles a local that keeps typeof without a change', async () => {
  const file = fixture(
    `
export function f(x: unknown): boolean
  ensures result === (typeof x === 'object');
{
  const type = typeof x;
  return type === 'object';
}
`,
    '.vts',
  );
  const { outputs, diagnostics } = await compile([file]);
  expect(diagnostics).toEqual([]);
  expect(outputs[0]!.javascript).toContain("const type = typeof x;\n    return type === 'object';");
});

const untested = (op: string) =>
  `${op} is unsupported on a value of type unknown or any, or of a union such as string | number. Test its type first, as in typeof x === 'number'`;
const again = 'A local that keeps typeof cannot be assigned again';
test.each([
  ["let type = typeof x; type = 'number'; return type === 'number';", again],
  ["var type = typeof x; if (y === 1) { type = 'string'; } return type === 'number';", again],
  ["let type = typeof x; [type] = ['number']; return type === 'number';", again],
  ["let type = typeof x; return (type = 'number') === 'number';", 'Unsupported binary operator ='],
  ["let type = typeof x; [1].map((v) => { type = 'number'; return v; }); return type === 'number';", 'Unsupported'],
  ["var type = typeof x; var type = typeof x; return type === 'number';", 'The var type is declared again'],
  ["const r = type === 'number'; var type = typeof x; return r;", 'used before being assigned'],
  ["const r = type === 'number'; const type = typeof x; return r;", 'used before its declaration'],
  ["if (y === 1) { var type = typeof x; } return type === 'number';", 'used before being assigned'],
  ["const type = typeof x; return type === 'nothing';", 'no overlap'],
  ["const type = typeof x; return type === 'number' && x > 0;", untested('>')],
  ["const type = typeof Blob; return type === 'undefined';", "Unknown or unsupported variable 'Blob'"],
])('refuses a typeof that a local keeps: %s', async (body, message) => {
  const { verified, messages } = await check(`export function f(x: any, y: any): boolean { ${body} }`);
  expect(verified).toEqual([]);
  expect(messages.join()).toContain(message);
});

const several = [undefined, null, true, 0, NaN, 1n, 'x', Symbol('s'), () => 1, {}, [], new Date(0)];
// Each function has its claim for all values, and the other claim fails for the value.
test.each<[string, string, string, unknown]>([
  ['return typeof x;', "result.length > 5 && result !== 'null'", "result !== 'object'", null],
  ['const type = typeof x; return type;', 'result === typeof x', "result !== 'function'", () => 1],
  ['const type: string = typeof x; return type.slice(0, 1);', 'result.length === 1', "result !== 'n'", 1],
  [
    'let type; type = typeof x; return type;',
    "typeof x !== 'number' || result === 'number'",
    "result !== 'bigint'",
    1n,
  ],
  ['const type = typeof x; x = 1; return type;', 'result.length > 5', "result === 'number'", 'a'],
  ["return typeof x === 'object' ? 'null' : typeof x;", "result !== 'object'", "result !== 'null'", {}],
  ['return last(typeof x);', 'result === typeof x', "result !== 'undefined'", undefined],
  ['const type = typeof x; return `${type.length}`;', "result !== '5'", "result !== '7'", true],
  ["return typeof x === y ? 'a' : 'b';", "typeof x === y || result === 'b'", "result !== 'b'", 1],
  [
    "const type = typeof x; return type !== y ? 'a' : 'b';",
    "result === (typeof x === y ? 'b' : 'a')",
    "result !== 'a'",
    1,
  ],
])('uses the text of typeof in %s', async (body, claim, wrong, value) => {
  const code = (claims: string) => `/** @ensures result === s */
function last(s: string): string { return s; }
/** @ensures ${claims} */
export function f(x: unknown, y: string): string { ${body} }`;
  const good = await check(code(claim));
  expect(good.messages).toEqual([]);
  expect(good.verified).toEqual(['last', 'f']);
  const bad = await check(code(wrong));
  expect(bad.verified).toEqual(['last']);
  expect(bad.messages).toEqual(['Postcondition failed']);
  const { outputText } = ts.transpileModule(`return ((x, y) => { ${body} });`, {
    compilerOptions: { target: ts.ScriptTarget.ESNext },
  });
  const run = new Function('last', outputText)((s: string) => s) as (x: unknown, y: string) => string;
  const holds = (text: string) =>
    new Function('x', 'y', 'result', `return ${text};`) as (...args: unknown[]) => boolean;
  expect(holds(wrong)(value, 'a', run(value, 'a'))).toBe(false);
  expect(several.every((x) => holds(claim)(x, 'number', run(x, 'number')))).toBe(true);
});

test.each([
  ['!result', "typeof value === 'bigint' && value > 5n", '6n'],
  ['result', 'value === value', 'NaN'],
  ['!result', 'value instanceof Date', /^(function \d+|new Date\(\S+\))$/],
  ['!result', 'Array.isArray(value)', /^object \d+$/],
  ['!result', "typeof value === 'symbol'", /^symbol \d+$/],
  ['!result', "typeof value === 'function'", /^function \d+$/],
  ['!result', 'Object.is(value, -0)', '-0'],
  ['!result', "value === 'a'", '"a"'],
  ['!result', 'value === undefined', 'undefined'],
  ["result === (typeof value === 'object')", "typeof value === 'object' && value !== null", 'null'],
])('prints the value that breaks %s for %s', async (contract, body, value) => {
  const { verified, diagnostics } = await check(
    `/** @ensures ${contract} */ export function f(value: unknown): boolean { return ${body}; }`,
  );
  expect(verified).toEqual([]);
  expect(diagnostics).toHaveLength(1);
  expect(diagnostics[0]!.message).toBe('Postcondition failed');
  const shown = diagnostics[0]!.counterexample?.value ?? '';
  if (typeof value === 'string') expect(shown).toBe(value);
  else expect(shown).toMatch(value);
});

test.each([
  ['typeof a === typeof b', "a !== 1 || b !== 'x' || !result", true],
  ['typeof a === typeof b', "typeof a !== 'object' || result === (typeof b === 'object')", true],
  ['typeof a === typeof b', 'a !== b || result', true],
  ['typeof a !== typeof b', "result || (typeof a === 'string') === (typeof b === 'string')", true],
  ['typeof b === typeof a', 'b !== undefined || result === (a === undefined)', true],
  ['typeof a === typeof a', 'result', true],
  ['typeof a === typeof b', '!result || a === b', false],
  ['typeof a === typeof b', 'a !== null || b === null || !result', false],
  ['typeof a !== typeof b', '!result', false],
  ['typeof a === typeof b', "typeof a !== 'function' || !result", false],
])('compares two answers of typeof: %s with %s', async (value, post, ok) => {
  const code = (body: string) =>
    `/** @ensures ${post} */\nexport function f(a: unknown, b: unknown): boolean { ${body} }`;
  // A local keeps the answer for the value that it had.
  const locals = `const x = typeof a; const y = typeof b; return ${value.replaceAll('typeof a', 'x').replaceAll('typeof b', 'y')};`;
  for (const body of [`return ${value};`, ...(value.includes('b') ? [locals] : [])])
    expect((await check(code(body))).verified).toEqual(ok ? ['f'] : []);
  const claim = new Function('a', 'b', `const result = ${value}; return ${post};`) as (
    a: unknown,
    b: unknown,
  ) => boolean;
  expect(several.every((a) => several.every((b) => claim(a, b)))).toBe(ok);
});

const expected = (sort: string) =>
  `Expected ${sort}, got a value that can have another type. Test its type first, as in typeof x === 'number'`;
const compareTypeof = 'Compare typeof with one of its results';
test.each([
  ['number', 'return x + 1;', untested('+')],
  ['number', 'return 1 - x;', untested('-')],
  ['boolean', 'return x < 1;', untested('<')],
  ['boolean', 'return x == 1;', untested('==')],
  ['boolean', 'return x == y;', untested('==')],
  ['string', 'return x.toString();', 'Only toString() of a number, bigint, boolean or string is supported'],
  ['number', 'return x && 1;', expected('float64')],
  ['number', 'return x.size;', untested('A property or method')],
  ['number', 'return x[0];', untested('A property or method')],
  ['number', 'return x();', 'Only direct calls to verified functions are supported'],
  ['number', 'return x.f();', untested('A property or method')],
  ['number', 'return x;', expected('float64')],
  ['number', 'const n: number = x; return n;', expected('float64')],
  ['number', 'let n = 1; n = x; return n;', expected('number')],
  ['number', 'return takes(x);', expected('float64')],
  ['bigint', 'return BigInt(x);', untested('BigInt(x)')],
  ['number', 'return Math.abs(x);', expected('number')],
  ['number', 'const xs: number[] = [1]; xs.push(x); return 1;', expected('float64')],
  ['number', 'const xs: number[] = [1]; xs[0] = x; return 1;', expected('float64')],
  ['{ readonly a: number }', 'return { a: x };', expected('float64')],
  ['readonly number[]', 'return [x];', expected('float64')],
  ['string', 'return typeof Date;', compareTypeof],
  ['0 | 1', 'return x as 0 | 1;', 'x can be something other than number'],
  ['boolean', 'return x instanceof Own;', 'Own must be a supplied function declaration or constant'],
])('rejects %s: %s', async (result, body, message) => {
  const { verified, messages } = await check(`
function takes(n: number): number { return n; }
${body.includes('Own') ? 'export class Own {}' : ''}
export function f(x: any, y: any): ${result} { ${body} }`);
  expect(verified).not.toContain('f');
  expect(messages.at(-1)).toContain(message);
  expect(messages).toHaveLength(1);
});

test.each([
  ['x: readonly { readonly a: unknown }[]', 'x[0].a === 1', 'of the type unknown or any, or with only null'],
  ['x: readonly unknown[][]', 'x[0][0] === 1', 'only the length can be read'],
  ['x: ReadonlyMap<string, unknown>', 'x.size > 0', 'Map and Set keys and values of type unknown are unsupported'],
  ['x: unknown = 1', 'x === 1', 'A parameter of type unknown or any cannot have a default. Write x ?? value'],
])('rejects a parameter %s', async (parameter, body, message) => {
  const { verified, messages } = await check(`export function f(${parameter}): boolean { return ${body}; }`);
  expect(verified).toEqual([]);
  expect(messages.join()).toContain(message);
});

const isArrayLike = `
/** @ensures result === (Number.isSafeInteger(value) && (value as number) >= 0) */
export function isLength(value?: any): boolean { return Number.isSafeInteger(value) && (value as number) >= 0; }
export function isArrayLike(value: ((...args: any[]) => any) | null | undefined): value is never;
export function isArrayLike(value: any): value is { length: number };
/**
 * @ensures nothing: implies(value === null || value === undefined || typeof value === 'function', !result)
 * @ensures text: implies(typeof value === 'string', result)
 * @ensures exact: value == null || typeof value === 'function' || result === (Number.isSafeInteger(value.length) && (value.length as number) >= 0)
 */
export function isArrayLike(value?: any): boolean {
  return value != null && typeof value !== 'function' && isLength((value as ArrayLike<unknown>).length);
}`;

test('reads the length of a value of any type', async () => {
  await verifies(
    `${isArrayLike.replace(/^export function isArrayLike\(.*;$/gm, '')}
/** @ensures result >= 0 */
export function size(x: unknown): number { return isArrayLike(x) ? (x as any[]).length : 0; }
/** @ensures implies(typeof x === 'string', Object.is(result, x.length)) */
export function read(x: any): unknown { return x == null ? 0 : x.length; }
/** @ensures result === 3 */
export function three(): unknown { return read('abc'); }
/** @ensures implies(typeof x === 'boolean' || typeof x === 'number' || typeof x === 'symbol', result === undefined) */
export function none(x: any): unknown { return x == null ? undefined : x.length; }
/** @ensures result */
export function same(x: any, y: any): boolean { return x == null || x !== y || Object.is(x.length, y.length); }
/** @ensures result >= 0 || Number.isNaN(result) || result === -1 */
export function stored(x: any): number {
  if (x == null) return -1;
  const n = x.length;
  return typeof n === 'number' ? Math.abs(n) : -1;
}
/** @requires x != null && x.length === 3
 * @ensures result === 3 */
export function given(x: any): unknown { return x.length; }
`,
  );
  const { verified, messages } = await check(`${isArrayLike}
/** @ensures result >= 0 */
export function size(x: unknown): number { return isArrayLike(x) ? x.length : 0; }`);
  expect({ verified: verified.toSorted(), messages }).toEqual({
    // Rejecting a negative length does not rule out the structural type { length: number }.
    verified: ['isLength'],
    messages: ['Return type invariant failed: value is { length: number; }', 'Unverified callee isArrayLike'],
  });
});

test('reads the length and the elements of a value of any type after Array.isArray', async () => {
  await verifies(`
/** @ensures implies(!Array.isArray(x), result === 0)
 * @ensures Number.isInteger(result) && result >= 0 && result <= 4294967295 */
export function size(x: unknown): number { return Array.isArray(x) ? x.length : 0; }
/** @ensures result === (Array.isArray(x) && Array.isArray(x[0])) */
export function isNested(x: unknown): boolean { return Array.isArray(x) && Array.isArray(x[0]); }
export function first(x: unknown): number { return Array.isArray(x) && typeof x[0] === 'number' ? x[0] : 1; }
export function outer(x: unknown): number { return Array.isArray(x) ? size(x[0]) : 0; }
/** @ensures result */
export function same(x: any, y: any): boolean { return !(Array.isArray(x) && Array.isArray(y) && x === y) || Object.is(x[2], y[2]); }
`);
});

test.each([
  ['a positive length', 'Array.isArray(x) && x.length === 0', 'Postcondition failed'],
  ['an element', 'Array.isArray(x) && x[0] === undefined', 'Postcondition failed'],
  ['two elements', 'Array.isArray(x) && !Object.is(x[0], x[1])', 'Postcondition failed'],
  ['two arrays', 'Array.isArray(x) && Array.isArray(y) && !Object.is(x[0], y[0])', 'Postcondition failed'],
  ['an object that is no array', '(x as any[])[0] === 1', 'x can be something other than an array'],
  ['an element without a test', 'x[0] === 1', 'A property or method is unsupported'],
  ['an element as a number', 'Array.isArray(x) && x[0] > 0', 'Test its type first'],
])('does not prove more than is known after Array.isArray of %s', async (_, body, message) => {
  const { verified, messages } = await check(`
/** @ensures !result */
export function f(x: any, y: any): boolean { return ${body}; }`);
  expect(verified).toEqual([]);
  expect(messages.join()).toContain(message);
});

test('shows the length behind a failed claim about an unknown value', async () => {
  const { diagnostics } = await check(`
/** @ensures result >= 0 */
export function size(x: unknown): number {
  if (typeof x !== 'object' && typeof x !== 'function') return 0;
  if (x === null) return 0;
  const n = (x as { length?: unknown }).length;
  return typeof n === 'number' && !Number.isNaN(n) ? n : 0;
}`);
  expect(diagnostics).toMatchObject([{ message: 'Postcondition failed' }]);
  const example = diagnostics[0]!.counterexample!;
  expect(Number(example.$result)).toBeLessThan(0);
  expect(example['x.length']).toBe(example.$result);
});

test('shows only the lengths read on the failing path', async () => {
  const { diagnostics } = await check(`
/** @ensures !result */
export function read(x: any, y: any, skipped: any): boolean {
  if (x == null || y == null) return false;
  if (typeof x !== 'function') return skipped != null && skipped.length === 0 && false;
  const alias = y;
  return x.length === 2 && alias.length === 'bad';
}`);
  expect(diagnostics).toMatchObject([
    { message: 'Postcondition failed', counterexample: { 'x.length': '2', 'y.length': '"bad"' } },
  ]);
  expect(diagnostics[0]!.counterexample).not.toHaveProperty(['skipped.length']);
});

test('follows a length stored in a local and stops at a failed read', async () => {
  const { diagnostics } = await check(`
/** @ensures !result */
export function nested(x: any): boolean {
  if (x == null) return false;
  const child = x.length;
  return typeof child === 'function' && child.length === true;
}
/** @ensures result */
export function missing(y: any): boolean { return y.length === 0; }`);
  expect(diagnostics).toMatchObject([
    { message: 'Postcondition failed', counterexample: { 'x.length.length': 'true' } },
    { message: 'y can be null or undefined' },
  ]);
  expect(diagnostics[1]!.counterexample).not.toHaveProperty(['y.length']);
});

const notNumber = 'can be something other than number';
test.each([
  ['any length', 'x != null && typeof x.length === "number" && !Number.isInteger(x.length)', 'Postcondition failed'],
  ['a negative length', 'x != null && x.length === -5', 'Postcondition failed'],
  ['no length', 'x != null && x.length === undefined', 'Postcondition failed'],
  ['a text as the length', 'x != null && typeof x.length === "string"', 'Postcondition failed'],
  ['a function with a length', 'typeof x === "function" && x.length === 2', 'Postcondition failed'],
  ['two objects', 'x != null && y != null && !Object.is(x.length, y.length)', 'Postcondition failed'],
  ['null', 'x.length === 0', 'x can be null or undefined'],
  ['a cast', 'x != null && (x as ArrayLike<number>).length > 0', notNumber],
  ['a literal type', 'x != null && (x as { length: 5 }).length === 5', 'cannot prove that the length has this type'],
  ['another property', 'x != null && x.width === 0', 'A property or method is unsupported'],
  ['an optional chain', 'x?.length === 0', 'Optional chaining is unsupported'],
])('does not prove more than is known of %s', async (_, body, message) => {
  const { verified, messages } = await check(`
/** @ensures !result */
export function f(x: any, y: any): boolean { return ${body}; }`);
  expect(verified).toEqual([]);
  expect(messages).toEqual([expect.stringContaining(message)]);
});

test('checks a precondition about the length of a value of any type at run time', async () => {
  const file = fixture(`
/** @requires x != null && x.length === 3
 * @ensures result === 3 */
export function given(x: any): unknown { return x.length; }`);
  const { outputs, diagnostics } = await compile([file], { checkedExports: true, compilerOptions });
  expect(diagnostics).toEqual([]);
  const { given } = await import(
    /* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(outputs[0]!.javascript)
  );
  expect(given('abc')).toBe(3);
  for (const x of ['ab', null, 5, { length: 2 }]) expect(() => given(x)).toThrow('precondition failed');
});

test('does not use the claim that a value is impossible', async () => {
  const { verified, messages } = await check(`
/** @ensures true */
export function use(x: number | null): number {
  const none = (x: number | null): x is never => x === null;
  if (none(x)) return x;
  return 0;
}`);
  expect(verified).toEqual([]);
  expect(messages).toEqual(['Type invariant failed: never']);
});

test('does not trust a type predicate that is not proved', async () => {
  const { verified, messages } = await check(`
export function lies(x: unknown): x is number { return true; }
export function caller(x: unknown): number { return lies(x) ? x : 0; }
export function weak(x: unknown): asserts x is number {}
export function after(x: unknown): number { weak(x); return x; }
/** @ensures implies(result, x instanceof Date) */
export function date(x: unknown): x is Date { return x instanceof Date; }
/** @ensures implies(result, typeof x === 'number') */
export function wrong(x: unknown): boolean { return date(x); }
`);
  expect(verified).toEqual(['date']);
  expect(messages).toEqual([
    'Return type invariant failed: x is number',
    'Unverified callee lies',
    'Return type invariant failed: x is number',
    'Unverified callee weak',
    'Postcondition failed',
  ]);
});

test('counts instanceof and Array.isArray as calls that can throw', async () => {
  const { verified } = await check(`
/** @ensures result */
export function f(x: unknown): boolean { try { return x instanceof Date || true; } catch { return false; } }
/** @ensures result */
export function g(x: unknown): boolean { try { return Array.isArray(x) || true; } catch { return false; } }
`);
  expect(verified).toEqual([]);
});

test.each([
  'const C = Date; Object.defineProperty(C, Symbol.hasInstance, { value: () => true });',
  'for (const c of [Date]) Object.assign(c, { [Symbol.hasInstance]: () => true });',
  'const A = Array; /** @type {any} */ (A).isArray = () => true;',
])('rejects an isolated file that can replace the test: %s', async (patch) => {
  const source = `${patch}
/**
 * @param {unknown} x
 * @returns {boolean}
 * @ensures implies(x === null, !result)
 */
export function f(x) { return x instanceof Date || Array.isArray(x); }`;
  expect((await check(source, '.js', { isolated: true })).verified).toEqual([]);
});

test('writes a failing test for a value that source text can write', async () => {
  const file = fixture(`
/** @ensures !result */
export function f(x: any): boolean { return typeof x === 'bigint' && x === 6n; }
/** @ensures !result */
export function g(x: any): boolean { return typeof x === 'symbol'; }
`);
  const { tests } = await verifyWithTests([file], join(dir, 'unknown.test.mjs'));
  expect(tests).toContain('f(6n)');
  expect(tests).not.toContain('g(');
});

// Everything that JavaScript code can pass, except document.all and a revoked proxy.
const calls: string[] = [];
const record = (name: string) => () => {
  calls.push(name);
  throw new Error(name);
};
const numbers = [NaN, 0, -0, 1, -1, 1.5, 2 ** 53, Infinity, -Infinity];
const scalars = [...numbers, '', 'a', 'b', 'ab', '1', 0n, 1n, 2n, true, false];
const objects = [{}, [], [1], new Date(), new Number(1), new String('a'), Object.create(null), new Map()];
const functions = [() => 0, class C {}, new Proxy(() => 0, {})];
const values: unknown[] = [
  ...scalars,
  ...objects,
  ...functions,
  null,
  undefined,
  Symbol('s'),
  new Proxy({}, {}),
  new Proxy([], {}),
  Object.create(Date.prototype),
  Object.create(Function.prototype),
  Object.setPrototypeOf([], Date.prototype),
  {
    valueOf: record('valueOf'),
    toString: record('toString'),
    [Symbol.toPrimitive]: record('toPrimitive'),
    [Symbol.hasInstance]: record('hasInstance'),
  },
];
const literals = ['0', '-0', '1', '1.5', "''", "'a'", '0n', '1n', 'true', 'false', 'null', 'undefined'];
const typeNames = ['undefined', 'boolean', 'number', 'bigint', 'string', 'symbol', 'function', 'object'];

function generate(seed: number) {
  let state = seed;
  const next = (n: number) => {
    state = (Math.imul(state ^ (state >>> 15), 0x2c1b3c6d) + 0x9e3779b9) >>> 0;
    return Math.floor(((state ^ (state >>> 13)) >>> 0) % n);
  };
  const pick = <T>(items: readonly T[]) => items[next(items.length)]!;
  const atom = (names: readonly string[]): string => {
    const [x, y] = [pick(names), pick(names)];
    return pick([
      () => `typeof ${x} ${pick(['===', '!==', '==', '!='])} '${pick(typeNames)}'`,
      () => `'${pick(typeNames)}' === typeof ${x}`,
      () => `${x} ${pick(['===', '!=='])} ${pick(literals)}`,
      () => `${x} ${pick(['==', '!='])} ${pick(['null', 'undefined'])}`,
      () => `${x} ${pick(['===', '!=='])} ${y}`,
      () => `Object.is(${x}, ${pick([y, ...literals, 'NaN'])})`,
      () => `${x} instanceof ${pick(['Date', 'Object', 'Function', 'Number', 'Map'])}`,
      () => `Array.isArray(${x})`,
      () => `Number.${pick(['isNaN', 'isInteger', 'isFinite', 'isSafeInteger'])}(${x})`,
      () =>
        `(typeof ${x} === 'number' && ${pick([`${x} > 0`, `${x} + 1 > ${x}`, `${x} * 0 === 0`, `Math.abs(${x}) >= 1`])})`,
      () => `(typeof ${x} !== 'string' || ${pick([`${x}.length > 0`, `${x} + 'a' === 'aa'`, `${x} < 'b'`])})`,
      () => `(typeof ${x} === 'bigint' && ${pick([`${x} + 1n > 1n`, `${x} >> 1n === 0n`])})`,
      () => `(Number.isSafeInteger(${x}) && typeof ${x} === 'number' && BigInt(${x}) === 1n)`,
      () => `(typeof ${x} === 'boolean' && ${x})`,
    ])();
  };
  const condition = (names: readonly string[], depth = 2): string => {
    if (!depth || !next(3)) return atom(names);
    const part = () => condition(names, depth - 1);
    return pick([
      () => `(${part()} && ${part()})`,
      () => `(${part()} || ${part()})`,
      () => `!(${part()})`,
      () => `(${part()} ? ${part()} : ${part()})`,
    ])();
  };
  const inputs = ['x', 'y'];
  if (next(2)) {
    // A result that the contract repeats, often with a small change.
    const body = condition(inputs, 3);
    const changed = next(2)
      ? body
      : body.replace(pick([' === ', ' && ', ' || ', "'number'"]), (text) =>
          text === ' === ' ? ' !== ' : text === ' && ' ? ' || ' : text === ' || ' ? ' && ' : "'object'",
        );
    return { result: 'boolean', body: `return ${body};`, ensures: `result === (${changed})` };
  }
  const value = () => pick(['x', 'y', 'z', 'z', `id(${pick(['x', 'z'])})`, `(z ?? ${pick(literals)})`, ...literals]);
  const all = [...inputs, 'z'];
  const body = `let z = ${next(2) ? 'x' : 'id(y)'};
  if (${condition(all)}) { ${pick([() => `z = ${value()};`, () => `return ${value()};`])()} }
  ${next(2) ? `if (${condition(all)}) { return ${value()}; } else { z = ${value()}; }` : ''}
  return ${value()};`;
  const claims = [...inputs, 'result'];
  return {
    result: 'unknown',
    body,
    ensures: pick([
      () => condition(claims),
      () => `implies(${condition(inputs, 1)}, ${condition(claims, 1)})`,
      () => 'Object.is(result, x) || Object.is(result, y) || ' + condition(claims, 1),
    ])(),
  };
}

/** Keep the `typeof` of each variable in a local, except where it narrows the variable for the rest of its test. */
function storeTypeof(body: string, seed: number) {
  const declare = (name: string) => `${['const', 'let', 'var'][(seed % 9) / 3]} type_${name} = typeof ${name};`;
  return `${declare('x')} ${declare('y')}
  ${body
    .replaceAll(/(?<!\(|isSafeInteger\(\w\) && )typeof (\w)/g, 'type_$1')
    .replace(/^let z = .*;$/m, (line) => `${line} ${declare('z')}`)}`;
}

// UNKNOWN_PROGRAMS=5000 checks more of them.
const programs = Number(process.env.UNKNOWN_PROGRAMS ?? 120);
test(`agrees with Node on ${programs} random programs`, { timeout: 60_000 + programs * 500 }, async () => {
  const sources = new Map<string, ReturnType<typeof generate>>();
  for (let seed = 1; seed <= programs; seed++) {
    const generated = generate(seed);
    const program = seed % 3 ? generated : { ...generated, body: storeTypeof(generated.body, seed) };
    const type = seed % 2 ? 'unknown' : '*';
    const source = `
/**
 * @param {unknown} v
 * @returns {unknown}
 * @ensures Object.is(result, v)
 */
function id(v) { return v; }
/**
 * @param {${type}} x
 * @param {${type}} y
 * @returns {${program.result}}
 * @ensures ${program.ensures}
 */
export function f${seed}(x, y) {
  ${program.body}
}
`;
    sources.set(fixture(source, '.js'), program);
  }
  const { verified, diagnostics } = await verify([...sources.keys()], { queryResourceLimit: 500_000 });
  const wrong: string[] = [];
  const unproved: string[] = [];
  let seed = 0;
  let refuted = 0;
  for (const [file, { body, ensures }] of sources) {
    const helpers = 'const id = (v) => v; const implies = (a, b) => !a || b;';
    // oxlint-disable-next-line no-new-func
    const run = new Function(
      'x',
      'y',
      `${helpers} const result = ((x, y) => { ${body} })(x, y); return ${ensures};`,
    ) as (x: unknown, y: unknown) => boolean;
    const holds = (x: unknown, y: unknown) => {
      try {
        return run(x, y);
      } catch {
        return false;
      }
    };
    const right = values.every((x) => values.every((y) => holds(x, y)));
    const proved = verified.includes(`f${++seed}`);
    const messages = diagnostics.filter((d) => d.file === file).map((d) => d.message);
    if (proved && !right) wrong.push(ts.sys.readFile(file)!);
    if (messages.every((m) => m === 'Postcondition failed')) {
      if (!right) refuted++;
      else if (!proved) unproved.push(ts.sys.readFile(file)!);
    }
  }
  expect(wrong).toEqual([]);
  // The checker decides each contract here that it does not reject for its form or give up on.
  expect(unproved).toEqual([]);
  expect(Math.min(verified.length - 1, refuted)).toBeGreaterThan(programs / 5);
  // The checked forms run no code of the values.
  expect(calls).toEqual([]);
});

test('converts a value of any type to a number and to text', () =>
  verifies(`
/** @ensures implies(typeof x === 'number', Object.is(result, x))
 * @ensures implies(typeof x === 'boolean', result === (x ? 1 : 0))
 * @ensures implies(x === null, Object.is(result, 0))
 * @ensures implies(x === undefined, Number.isNaN(result)) */
export function toNumber(x: unknown): number { return Number(x); }
/** @ensures implies(typeof x === 'number', Object.is(result, x)) */
export function plus(x: any): number { return +x; }
/** @ensures implies(typeof x === 'string', result === x)
 * @ensures implies(typeof x === 'boolean', result === (x ? 'true' : 'false'))
 * @ensures implies(typeof x === 'number' && Number.isSafeInteger(x), result === String(x))
 * @ensures implies(typeof x === 'bigint', result === String(x))
 * @ensures implies(x === null, result === 'null')
 * @ensures implies(x === undefined, result === 'undefined') */
export function toText(x: unknown): string { return x + ''; }
/** @ensures implies(typeof x === 'string', result === 'a' + x) */
export function template(x: unknown): string { return \`a\${x}\`; }
/** @ensures implies(typeof x === 'number', Object.is(result, x)) */
export function throughCall(x: unknown): number { return toNumber(x); }
/** @ensures result === 1 */
export function caught(x: unknown): number { try { toNumber(x); return 1; } catch { return 1; } }
/** @ensures Object.is(result, n) */
export function besideArray(xs: readonly number[], n: number): number { return toNumber(n); }
/** @requires typeof x !== 'object' && typeof x !== 'function'
 * @ensures implies(typeof x === 'number', Object.is(result, x)) */
export function notAnObject(xs: readonly number[], x: unknown): number { return Number(x); }
/** @requires x != null && typeof x !== 'object' && typeof x !== 'function'
 * @ensures result */
export function sameLength(x: any): boolean { const n = x.length; const y = Number(x); return Object.is(n, x.length); }
/** @ensures x === 1 */
export function thrower(x: unknown): void { if (x !== 1) throw new TypeError(\`no \${x}\`); }
`));

const ownCode = 'x can be an object, whose own code runs in';
test.each([
  // An object can give another result each time, and a string any number.
  ['Object.is(Number(x), Number(x))', 'result', 'Postcondition failed'],
  ['String(x) === String(x)', 'result', 'Postcondition failed'],
  ['Number.isNaN(Number(x))', "implies(typeof x === 'string', result)", 'Postcondition failed'],
  // Number(1n) is 1, and +1n throws.
  ['Number(x) === 1', "implies(typeof x === 'bigint', !result)", 'Postcondition failed'],
  ["String(x) === '1'", "implies(typeof x === 'number', !result)", 'Postcondition failed'],
  // Its code can change what the function reads.
  ['Number(x) === xs.length', 'true', ownCode],
  ['toNumber(x) === xs.length', 'true', ownCode],
  ['nested(x) === xs.length', 'true', ownCode],
  ['`${x}` === `${xs[0]}`', 'true', ownCode],
  ['p.n === Number(x)', 'true', ownCode],
  ['x instanceof Date && Number(x) === 1', 'true', ownCode],
  ["typeof Blob === 'undefined' && Number(x) === 1", 'true', ownCode],
  // An object has the same length in the whole call, but not after its code has run.
  ['x != null && Object.is(x.length, Number(x) === 1 ? x.length : 0)', 'true', ownCode],
  ['x != null && Object.is(lengthOf(x), Number(x) === 1 ? lengthOf(x) : 0)', 'true', ownCode],
  ['x != null && Object.is(Number(x) === 1 ? trustedLength(x) : 0, 1)', 'true', ownCode],
  // The solver is slow with a string that is read before and after its conversion.
  [
    "x != null && typeof x !== 'string' && Object.is(trustedLength(x), Number(x) === 1 ? trustedLength(x) : 0)",
    'true',
    ownCode,
  ],
  ['Number(other()) === 1', 'true', 'The value can be an object, whose own code runs in'],
  ['toNumber(other()) === 1', 'true', 'The value can be an object, whose own code runs in'],
  ['size(d, x) === 1', 'true', ownCode],
  // Each element has its own conversion, and a contract needs one result.
  ['xs.every((n) => Number(x) === n)', 'true', 'Conversion to number requires'],
  ['true', 'Number(x) === 1', 'Conversion to number requires'],
  ['true', "String(x) !== ''", 'to string'],
])('refuses %s with %s', async (body, ensures, message) => {
  const { verified, messages } = await check(`
/** @ensures true */
export function toNumber(x: unknown): number { return Number(x); }
/** @ensures true */
export function nested(x: unknown): number { return toNumber(x); }
/** @trusted
 * @ensures true */
export function other(): unknown { return {}; }
/** @requires v != null
 * @ensures Object.is(result, v.length) */
export function lengthOf(v: any): unknown { return v.length; }
/** @trusted
 * @requires v != null
 * @ensures Object.is(result, v.length) */
export function trustedLength(v: any): unknown { return v.length; }
${body.startsWith('size') ? 'export function size(d: Date, x: unknown): number { const n = Number(x); return +d; }' : ''}
/** @ensures ${ensures} */
export function f(x: any${/xs/.test(body) ? ', xs: readonly number[]' : ''}${body.startsWith('p') ? ', p: { readonly n: number }' : ''}${body.startsWith('size') ? ', d: Date' : ''}): boolean { return ${body}; }`);
  expect(verified).not.toContain('f');
  expect(messages.join()).toContain(message);
});

test('a conversion can throw', async () => {
  const { verified, messages } = await check(`
/** @ensures result === 1 */
export function f(x: unknown): number { try { const n = Number(x); return 1; } catch { return 2; } }
/** @ensures result === 1 */
export function g(x: unknown): number { try { throw new Error(\`\${x}\`); } catch { return 1; } }`);
  expect({ verified, messages }).toEqual({ verified: ['g'], messages: ['Postcondition failed'] });
  const report = await verify(
    [fixture('/** @ensures true */\nexport function f(x: unknown): string { return `${x}`; }')],
    {
      compilerOptions,
    },
  );
  expect(report).toMatchObject({ verified: ['f'], mayThrow: ['f'] });
});

test('a conversion alone does not ask whether every input throws', async () => {
  const asked = async (text: string) => {
    const messages: string[] = [];
    const { verified } = await check(text, undefined, { onQuery: ({ message }) => messages.push(message) });
    expect(verified).toContain('f');
    return messages.some((message) => message.startsWith('Every permitted input throws'));
  };
  const text = (body: string) => `/** @ensures result >= 0 */
export function f(x: unknown): number {
  if (typeof x === 'object' || typeof x === 'function' || typeof x === 'symbol') return 0;
  if (typeof x === 'number' && !Number.isSafeInteger(x)) return 0;
  ${body}
  const k = x + '';
  return k.length;
}`;
  expect(await asked(text(`if (typeof x === 'bigint') return 0;`))).toBe(false);
  // The text of a bigint can be too long.
  expect(await asked(text(''))).toBe(true);
  expect(await asked(text(`if (typeof x === 'boolean') throw new Error('a');`))).toBe(true);
}, 120_000);

test('tries NaN for a value of several types when the solver finds no violation', async () => {
  const { diagnostics } = await check(
    `/** @trusted
 * @fresh
 * @ensures implies(x instanceof Date, Object.is(+result, +x))
 * @ensures implies(typeof x === 'number', Object.is(+result, +new Date(x))) */
export function toDate(x: Date | number | string): Date { return new Date(x); }
/** @fresh
 * @ensures Number.isNaN(+result) === (x instanceof Date && Number.isNaN(+x)) */
export function startOfYear(x: Date | number | string): Date {
  const date = toDate(x);
  date.setFullYear(date.getFullYear(), 0, 1);
  date.setHours(0, 0, 0, 0);
  return date;
}`,
    undefined,
    { queryResourceLimit: 300_000 },
  );
  expect(diagnostics).toMatchObject([{ message: 'Postcondition failed', counterexample: { x: 'NaN' } }]);
});

const primitive = "@requires value === null || (typeof value !== 'object' && typeof value !== 'function')";
const finite = "typeof value === 'number' && Number.isFinite(value)";
const toFinite = `
/** ${primitive}
 * @ensures implies(typeof value === 'number', Object.is(result, value))
 * @ensures implies(typeof value === 'symbol' || value === undefined, Number.isNaN(result))
 * @ensures implies(value === null, Object.is(result, 0)) */
export function toNumber(value: any): number {
  if (typeof value === 'symbol') return NaN;
  return Number(value);
}
/** ${primitive}
 * @ensures Number.isFinite(result)
 * @ensures implies(${finite}, Object.is(result, value))
 * @ensures implies(value === null || value === undefined || Number.isNaN(value), Object.is(result, 0))
 * @ensures implies(value === Infinity, result === Number.MAX_VALUE)
 * @ensures implies(value === -Infinity, result === -Number.MAX_VALUE) */
export function toFinite(value: any): number {
  if (!value) {
    return value === 0 ? value : 0;
  }

  value = toNumber(value);

  if (value === Infinity || value === -Infinity) {
    const sign = value < 0 ? -1 : 1;
    return sign * Number.MAX_VALUE;
  }

  return value === value ? (value as number) : 0;
}`;
// An integer that is the value or the value without its fraction is the value truncated toward zero.
const toInteger = (body = 'remainder ? finite - remainder : finite') => `
/** ${primitive}
 * @ensures Number.isInteger(result)
 * @ensures implies(typeof value === 'number' && Number.isSafeInteger(value), result === value)
 * @ensures implies(${finite}, Object.is(result, value) || Object.is(result, value - value % 1)) */
export function toInteger(value: any): number {
  const finite = toFinite(value);
  const remainder = finite % 1;

  return ${body};
}`;

test('toFinite and toInteger of es-toolkit keep the number of a value of type any', async () => {
  await verifies(toFinite + toInteger());
  const wrong = await check(toFinite + toInteger('finite'));
  expect(wrong).toMatchObject({ verified: ['toNumber', 'toFinite'], messages: ['Postcondition failed'] });
  const objects = await check(toFinite.replaceAll(primitive, ''));
  expect(objects).toMatchObject({
    verified: ['toNumber'],
    messages: [expect.stringContaining('value can be an object, whose own code runs in toNumber')],
  });
  const positive = await check(toFinite.replace('value === 0 ? value : 0', '0'));
  expect(positive).toMatchObject({ verified: ['toNumber'], messages: ['Postcondition failed'] });
  expect(positive.diagnostics[0]!.counterexample).toMatchObject({ value: '-0', $result: '0' });
});

test('strict equality gives a value of type any the type of the other operand', async () => {
  await verifies(`
/** ${primitive}
 * @ensures result === 0
 * @ensures implies(value === 0, Object.is(result, value)) */
export function fallback(value: any): number {
  if (!value) return value === 0 ? value : 0;
  return 0;
}
/** @ensures result === 'a' || result === 'b' */
export function text(x: any): string { if ('a' === x || x === 'b') { return x; } return 'a'; }
/** @ensures result === (x === n && n > 1) */
export function same(x: any, n: number): boolean { return x === n && x > 1; }
/** @ensures result === (x === 6n ? 7n : 0n) */
export function big(x: any): bigint { return x === 6n && true ? x + 1n : 0n; }
/** @ensures result === (x === 1) */
export function kept(x: any): boolean { if (x === 1) { const y = x; return y + 1 === 2; } return false; }
`);
  const wrong = await check(`
/** @ensures Object.is(result, 0) */
export function sign(x: any): number { return x === 0 ? x : 0; }
/** @ensures result === 'a' */
export function either(x: any): string { return x === 'a' || x === 'b' ? x : 'a'; }`);
  expect(wrong.verified).toEqual([]);
  expect(wrong.diagnostics).toMatchObject([
    { message: 'Postcondition failed', counterexample: { x: '-0', $result: '-0' } },
    { message: 'Postcondition failed', counterexample: { x: '"b"', $result: '"b"' } },
  ]);
});

test.each([
  ['number', 'return x === 0 ? 0 : x;', expected('float64')],
  ['number', 'return x !== 0 ? x : 0;', expected('float64')],
  ['number', 'if (x === 0 || y) return x; return 0;', expected('float64')],
  ['number', "if (x === 0 || x === 'a') return x; return 0;", expected('float64')],
  ['number', "if (x === 0) { x = 'a'; return x; } return 0;", expected('float64')],
  ['number', 'if (x === 0) return y; return 0;', expected('float64')],
  ['number', 'if (x === y) return x; return 0;', expected('float64')],
  ['number', 'if (x == 0) return x; return 0;', untested('==')],
  ['0 | 1', 'if (x === 5) return x; return 0;', 'Return type invariant failed: 0|1'],
])('does not take the type from another test: %s, %s', async (result, body, message) => {
  const { verified, messages } = await check(`export function f(x: any, y: any): ${result} { ${body} }`);
  expect({ verified, messages }).toEqual({ verified: [], messages: [expect.stringContaining(message)] });
});

// The type object (#1635). It has functions too, but not null.
const same = (claim: string) => `/**
 * @param {object} options
 * @returns {boolean}
 * @ensures ${claim}
 */
export function same(options) { return options === options; }`;
const passOn = `/** @ensures result === x */
export function id(x: object): object { return x; }`;
test.each([true, false])('compares and tests a value of the type object with isolated %s', async (isolated) => {
  await verifies(same('result && options !== null && options !== undefined'), '.js', { isolated });
  const { verified, diagnostics } = await check(same("typeof options === 'object'"), '.js', { isolated });
  expect(verified).toEqual([]);
  expect(diagnostics).toMatchObject([
    { message: 'Postcondition failed', counterexample: { options: expect.stringContaining('function') } },
  ]);
});
test('passes on a value of the type object', () =>
  verifies(`${passOn}
/** @ensures result === x */
export function again(x: object): object { return id(x); }
/** @ensures x === undefined ? result === other : result === x */
export function pick(other: object, x?: object): object { return x ?? other; }
/** @ensures x ? result === x : result === other */
export function or(other: object, x?: object | null): object { return x || other; }
/** @ensures implies(typeof x === 'function', result === x) */
export function tested(x: unknown, other: object): object {
  return typeof x === 'function' || (typeof x === 'object' && x !== null) ? id(x) : other;
}
/** @ensures result === (typeof x === 'string') */
export function text(x: object | string): boolean { return typeof x === 'string'; }
`));
test.each([
  ['export function f(x: any): object { return id(x); }', 'Precondition failed calling id'],
  ['export function f(x: any): object { return x; }', 'Return type invariant failed: object'],
  [
    'export function f(o: object, x: any): boolean { let y: object = o; y = x; return y === o; }',
    'Type invariant failed: object',
  ],
  ['/** @ensures x !== null */\nexport function f(x: object | null): number { return 1; }', 'Postcondition failed'],
  [
    '/** @ensures !result */\nexport function f(x: object, y: object): boolean { return x === y; }',
    'Postcondition failed',
  ],
  // TypeScript leaves functions out of the type.
  [
    "/** @ensures result === 1 */\nexport function f(x: object): number { return typeof x === 'function' ? 2 : 1; }",
    'Postcondition failed',
  ],
])('does not take every value for one of the type object: %s', async (source, message) => {
  const { verified, messages } = await check(`${passOn}\n${source}`);
  expect(verified).toEqual(['id']);
  expect(messages).toEqual([message]);
});
// A new object, an array or an object with declared fields for one of these parameters (#1874).
const takers = `interface P { a: number }
/** @ensures result === (typeof x === 'object') */
export function plain(x: object): boolean { return typeof x === 'object'; }
/** @ensures result === (x === y) */
export function eq(x: object, y: object): boolean { return x === y; }
/** @ensures result === x */
export function id(x: object): object { return x; }
/** @ensures result === (x === null) */
export function nil(x: unknown): boolean { return x === null; }
/** @requires n > 0
 * @ensures result > 0 */
export function positive(n: number): number { return n; }
`;
const callers = ['plain', 'eq', 'id', 'nil', 'positive'];
test.each([true, false])('passes an object for a value of the type object with isolated %s', async (isolated) => {
  await verifies(
    `${same('result')}
/**
 * @returns {boolean}
 * @ensures result
 */
export function f() { return same({ x: 1 }); }`,
    '.js',
    { isolated },
  );
});
test('passes new and declared objects for any value', () =>
  verifies(`${takers}
/** @ensures result */
export function made(n: number): boolean { return plain({ x: n, 'y-z': [n, 'a'], z: { b: true } }) && plain([]); }
export function names(p: P, xs: readonly number[], ps: readonly P[]): boolean { return eq(p, xs) || eq(ps, p); }
export function there(p?: P): object | undefined { return p ? id(p) : undefined; }
export function list(xs: readonly number[] | null): object | null { return xs !== null ? id(xs) : null; }
export function element(ps: readonly P[]): object | undefined { return ps.length > 0 ? id(ps[0]!) : undefined; }
/** @ensures !result */
export function notNull(xs: readonly string[]): boolean { return nil({ x: 1 }) || nil(xs); }
`));
test.each([
  ['/** @ensures !result */\nexport function f(): boolean { return plain({ x: 1 }); }', 'Postcondition failed'],
  // The proof knows neither that two names are one object nor that a new object is another one.
  ['/** @ensures result */\nexport function f(p: P): boolean { return eq(p, p); }', 'Postcondition failed'],
  ['/** @ensures !result */\nexport function f(p: P): boolean { return eq(p, p); }', 'Postcondition failed'],
  [
    '/** @ensures false */\nexport function f(p: P): boolean { return plain({ x: [p.a, { p }] }); }',
    'Postcondition failed',
  ],
  // A function can have the fields of P.
  ['/** @ensures result */\nexport function f(p: P): boolean { return plain(p); }', 'Postcondition failed'],
  ['export function f(p?: P): object { return id(p!); }', 'Precondition failed calling id'],
  ['export function f(xs?: readonly number[]): object { return id(xs!); }', 'Precondition failed calling id'],
  ['export function f(ps: readonly P[]): object { return id(ps[0]!); }', 'Precondition failed calling id'],
  [
    'export function f(n: number): boolean { return plain({ x: [positive(n)] }); }',
    'Precondition failed calling positive',
  ],
  ['export function f(xs: readonly number[]): boolean { return plain({ x: xs[3] }); }', 'Array index out of bounds'],
  ['export function f(): boolean { return plain({ valueOf() { return 1; } }); }', 'needs members such as x: 1'],
  ['export function f(): boolean { return plain({ get x() { return 1; } }); }', 'needs members such as x: 1'],
  [
    'export function f(): boolean { return plain({ valueOf: () => 1 }); }',
    'cannot have a spread, a hole or a function',
  ],
  [
    'export function f(xs: readonly number[]): boolean { return plain([...xs]); }',
    'cannot have a spread, a hole or a function',
  ],
])('proves what an object gives and refuses the rest: %s', async (source, message) => {
  const { verified, messages } = await check(`${takers}${source}`);
  expect(verified.filter((name) => name === 'f')).toEqual([]);
  expect(verified).toEqual(expect.arrayContaining(callers));
  expect(messages).toEqual([expect.stringContaining(message)]);
});
test('keeps reads of an undeclared field an error', async () => {
  const { messages } = await check(
    '/** @param {object} o\n * @returns {number} */\nexport function f(o) { return o.a; }',
    '.js',
  );
  expect(messages.join()).toContain("Property 'a' does not exist on type 'object'");
  const { verified, messages: changed } = await check(`
/** @ensures result === 1 */
export function f(o: object, p: { a: number }): number { p.a = 1; Object.assign(o, { a: 2 }); return p.a; }`);
  expect(verified).toEqual([]);
  expect(changed).toHaveLength(1);
});

// Fields of the type unknown and any (#1655).
const limitOf = (claim: string, type: string) => `/**
 * @param {{ limit?: ${type} }} options
 * @returns {number}
 * @ensures ${claim}
 */
export function limitOf(options) { return typeof options.limit === 'number' ? options.limit : 10; }`;
test.each([
  ['unknown', true],
  ['unknown', false],
  ['any', true],
  ['any', false],
])('narrows a field of the type %s with isolated %s', async (type, isolated) => {
  await verifies(limitOf("typeof options.limit === 'number' || result === 10", type), '.js', { isolated });
  const { verified, messages } = await check(limitOf('result === 10', type), '.js', { isolated });
  expect({ verified, messages }).toEqual({ verified: [], messages: ['Postcondition failed'] });
});
test('reads a field of any type in every form of a parameter', () =>
  verifies(`
class Settings { limit: any = 1; }
/** @ensures typeof c.limit === 'number' || result === 0 */
export function instance(c: Settings): number { return typeof c.limit === 'number' ? c.limit : 0; }
/** @ensures typeof a === 'number' || result === 0 */
export function pattern({ a }: { a: unknown }): number { return typeof a === 'number' ? a : 0; }
/** @ensures typeof o.p.q === 'string' ? result === o.p.q : result === '' */
export function nested(o: { p: { q: unknown } }): string { return typeof o.p.q === 'string' ? o.p.q : ''; }
/** @ensures implies(!o, result === 0) */
export function missing(o?: { q: unknown }): number { return o && typeof o.q === 'number' ? o.q : 0; }
/** @ensures o.a === undefined ? result === 3 : Object.is(result, o.a) || o.a === null */
export function fallback(o: { a?: unknown }): unknown { return o.a ?? 3; }
/** @ensures typeof o.a === 'number' ? Object.is(result, o.a) : result === 1 */
export function given(o: { a?: unknown }): number { return typeof o.a === 'number' ? o.a : 1; }
/** @ensures result === 6 */
export function calls(): number { return given({ a: 5 }) + given({ a: 'x' }) * given({}); }
/** @ensures implies(p.a === 3, result === 3) */
export function passes(p: { a: number | string }): number { return given(p); }
`));
const takes = `interface Any { a: any }
/** @ensures result === n */
export function takes(n: 0 | 1): number { return n; }
/** @ensures Object.is(result, o.a) */
export function field(o: { a: number }): number { return o.a; }`;
test.each([
  ['return o.a;', expected('float64')],
  ['return takes(o.a);', expected('float64')],
  ['const n: 0 | 1 = o.a; return n;', expected('float64')],
  ['return field(o);', 'The type of a is any, which TypeScript accepts for every other type'],
  ['const p: { a: 0 | 1 } = o; return p.a;', 'The type of a is any, which TypeScript accepts for every other type'],
  ['return o.a as number;', 'o.a can be something other than number'],
  // The write can also change the field that the test has read.
  ["if (typeof o.a !== 'number') return 0; o.a = 'x'; return o.a;", 'A field of type any is unsupported'],
  ["if (typeof o.a !== 'number') return 0; q.a = 'x'; return o.a;", 'A field of type any is unsupported'],
])('proves the type of a field of the type any: %s', async (body, message) => {
  const { verified, messages } = await check(`${takes}
export function f(o: Any, q: Any): number { ${body} }`);
  expect(verified).not.toContain('f');
  expect(messages.join()).toContain(message);
});
test('keeps a field of any type out of a trusted function, which could change an object in it', async () => {
  const { verified, messages } = await check(`
/** @trusted
 * @ensures result >= 0 */
export function f(o: { readonly a: unknown }): number { return 1; }`);
  expect(verified).toEqual([]);
  expect(messages.join()).toContain('A field of type unknown is unsupported');
});

test('typeof in a template gives the JavaScript type name', async () => {
  const source = `/** @param {string | number} thing
    * @returns {string}
    * @ensures target: result === (typeof thing === 'string' ? 'type string' : 'type number') */
    export function describe(thing) { return \`type \${typeof thing}\`; }`;
  await verifies(source, '.js', { isolated: true });
  const wrong = await check(source.replace('type number', 'type string'), '.js', { isolated: true });
  expect(wrong.diagnostics).toMatchObject([
    { line: 3, clause: 'target', message: 'Postcondition failed', counterexample: { thing: expect.any(String) } },
  ]);
  await verifies(`
    /** @ensures implies(x === null, result === 'object')
      * @ensures implies(x === undefined, result === 'undefined')
      * @ensures implies(typeof x === 'boolean', result === 'boolean')
      * @ensures implies(typeof x === 'symbol', result === 'symbol')
      * @ensures implies(typeof x === 'bigint', result === 'bigint')
      * @ensures implies(typeof x === 'function', result === 'function') */
    export function display(x: unknown): string { return \`\${(typeof x)}\`; }`);
});

const guard = ([parameter, claim, body]: [parameter: string, claim: string, body: string]) =>
  `/** @ensures true */\nexport function f${parameter}: ${claim} { ${body} }`;
const throws = (test: string) => `if (${test}) throw new Error('no');`;
const point = 'interface P { x: number }\n';

test.each<[string, string, string]>([
  ['(v: number | string)', 'v is number', "return typeof v === 'number';"],
  ['(v: number | null)', 'v is number', 'return v !== null;'],
  ['(v: any)', 'v is null | undefined', 'return v == null;'],
  ['(v: unknown)', "v is import('@verifyscript/core').float64", "return typeof v === 'number';"],
  ['(v: unknown)', 'v is boolean', "return typeof v === 'boolean';"],
  ['(v: unknown)', 'v is true', 'return v === true;'],
  ['(v: unknown)', 'v is object', "return (typeof v === 'object' && v !== null) || typeof v === 'function';"],
  ['(v: unknown)', 'v is Function', "return typeof v === 'function';"],
  ['(v: unknown)', 'v is (...args: any[]) => any', "return typeof v === 'function';"],
  ['(v: unknown)', 'v is any[]', 'return Array.isArray(v);'],
  ['(v: unknown)', 'v is Map<any, any>', 'return v instanceof Map;'],
  ['(v: unknown)', 'v is Uint8Array', 'return v instanceof Uint8Array;'],
  ['(v: unknown)', 'v is {}', 'return v !== null && v !== undefined;'],
  ['(v: number | P)', 'v is P', "return typeof v !== 'number';"],
  ['(v: P | null)', 'v is P', 'return v !== null;'],
  ['(v: string | number[])', 'v is number[]', "return typeof v !== 'string';"],
  ['(v: readonly number[] | undefined)', 'v is readonly number[]', 'return v !== undefined;'],
  ['<T>(v: T | null)', 'v is T', 'return v !== null;'],
  ['<T>(v: T | null | undefined)', 'v is T', 'return v != null;'],
  ['<T>(v: T | null | undefined)', 'v is T | null', 'return v !== undefined;'],
  ['(v: unknown)', 'asserts v is number', throws("typeof v !== 'number' || v < 0")],
  ['(v: string | undefined)', 'asserts v is string', throws('v === undefined')],
  ['(v: P | null)', 'asserts v is P', throws('v === null')],
  ['(v: string)', "asserts v is 'a'", throws("v !== 'a'")],
  ['(v: unknown)', 'asserts v', throws('!v')],
])('proves the type predicate of f%s: %s { %s }', async (...parts) => {
  expect(await check(point + guard(parts))).toMatchObject({ verified: ['f'], messages: [] });
});

// TypeScript narrows the argument in both branches, so each of these gives a caller a value of a wrong type.
const failed = 'Return type invariant failed: ';
const unproved = 'The checker cannot prove that the value has this type. Return a boolean instead';
test.each<[parameter: string, claim: string, body: string, message?: string]>([
  ['(v: number | string)', 'v is number', 'return v !== 0;'],
  ['(v: number | string)', 'v is string', 'return true;'],
  ['(v: number | boolean)', 'v is number', 'return v !== 0;'],
  ['(v: number | null)', 'v is number', 'return true;'],
  ['(v: number | undefined)', 'v is number', 'return v !== 0;'],
  ['(v: number | P)', 'v is number', 'return true;'],
  ['(v: number | P)', 'v is P', 'return true;'],
  ['(v: P | null)', 'v is P', 'return true;'],
  ['(v: any)', 'v is number', 'return v !== 0;'],
  ['(v: any)', 'v is number', "v = 1; return typeof v === 'number';"],
  ['(v: unknown)', 'v is Uint8Array', 'return v !== null;', failed + 'v is Uint8Array<ArrayBufferLike>'],
  ['(v: unknown)', 'v is {}', 'return v !== null;'],
  // The result is false for some values of the type.
  ['(v: unknown)', 'v is {}', "return typeof v === 'object' && v !== null;"],
  ['(v: unknown)', 'v is number', "return typeof v === 'number' && v > 0;"],
  ['(v: unknown)', 'v is object', "return typeof v === 'object' && v !== null;"],
  ['(v: unknown)', 'v is Date', 'return false;'],
  ['(v: number | string)', 'v is string | number', 'return v === 0;'],
  ['<T>(v: T | null)', 'v is T', 'return true;'],
  ['<T>(v: T | null | undefined)', 'v is T', 'return v !== null;'],
  ['<T>(v: T | null | undefined)', 'v is T | null', 'return v !== null;'],
  ['(v: readonly number[] | undefined)', 'v is readonly number[]', 'return true;'],
  ['(v: number | string)', 'asserts v is number', throws('v === 0')],
  ['(v: unknown)', 'asserts v is number', throws('v === 0')],
  ['(v: P | null)', 'asserts v is P', ''],
  ['(v: unknown)', 'asserts v', '', failed + 'asserts v'],
  ['(v: readonly number[] | null)', 'v is null', 'return true;', unproved],
  ['(v: readonly number[] | undefined)', 'asserts v', '', unproved],
  ['<T>(v: unknown)', 'v is T', 'return true;', unproved],
  // No test decides these types.
  ['(v: unknown)', 'v is ReadonlyMap<unknown, unknown>', 'return v instanceof Map;', unproved],
  ['(v: unknown)', 'v is Record<string, unknown>', "return typeof v === 'object' && v !== null;", unproved],
  [
    '(v: unknown)',
    'v is Record<string, any>',
    "return typeof v === 'object' && v !== null && !Array.isArray(v);",
    unproved,
  ],
  ['(v: unknown)', 'v is Record<string, unknown>', "return typeof v === 'object';", unproved],
  ['(v: unknown)', 'v is ReadonlySet<unknown>', 'return v instanceof Map;', unproved],
  ['(v: unknown)', 'v is P', 'return true;', unproved],
  ['(v: any)', 'v is string[]', 'return true;', unproved],
  ['(v: unknown)', 'v is Map<string, number>', 'return true;', unproved],
  ['(v: unknown)', 'asserts v is P', '', unproved],
  ['(v: unknown)', 'v is ReadonlySet<unknown>', 'return false;', unproved],
  ['(v: unknown)', 'v is `#${string}`', 'return true;', unproved],
  ['(v: unknown)', "v is import('@verifyscript/core').int", 'return Number.isInteger(v);', unproved],
  ['(v: string | P)', 'v is { x: 1 }', "return typeof v !== 'string';", unproved],
  ['(v: number = 1)', 'v is number', 'return true;', unproved],
])(
  'refuses the type predicate of f%s: %s { %s }',
  async (parameter, claim, body, message = failed + claim.replace('asserts ', '')) => {
    expect(await check(point + guard([parameter, claim, body]))).toMatchObject({ verified: [], messages: [message] });
  },
);

test('proves the type predicate of an overload', async () => {
  const program = (body: string) => `
export function f(v: number): v is never;
export function f(v: unknown): v is string;
/** @ensures true */
export function f(v: unknown): boolean { ${body} }`;
  expect(await check(program("return typeof v === 'string';"))).toMatchObject({ verified: ['f'], messages: [] });
  for (const [body, claim] of [
    ['return v !== 0;', 'v is never'],
    ["return typeof v === 'string' && v !== '';", 'v is string'],
  ] as const)
    expect(await check(program(body))).toMatchObject({ verified: [], messages: [failed + claim] });
});

test('a runtime filter can satisfy its boolean contract and fail its type predicate (#3111)', async () => {
  const { verified, messages } = await check(`
/** @ensures result === (typeof x === 'number' && !Number.isNaN(x)) */
export function numeric(x: unknown): boolean { return typeof x === 'number' && !Number.isNaN(x); }
/** @ensures result === (typeof x === 'number' && !Number.isNaN(x)) */
export function numericGuard(x: unknown): x is number { return typeof x === 'number' && !Number.isNaN(x); }
/** @ensures result === (typeof x === 'symbol' || x instanceof Symbol) */
export function symbolLike(x: unknown): boolean { return typeof x === 'symbol' || x instanceof Symbol; }
/** @ensures result === (typeof x === 'symbol' || x instanceof Symbol) */
export function symbolGuard(x: unknown): x is symbol { return typeof x === 'symbol' || x instanceof Symbol; }
`);
  expect(verified.toSorted()).toEqual(['numeric', 'symbolLike']);
  expect(messages.toSorted()).toEqual([
    'Return type invariant failed: x is number',
    'Return type invariant failed: x is symbol',
  ]);
});

test('guarded membership and a field of unknown type', () =>
  verifies(`
/** @ensures !result || input !== null */
export function hasName(input: unknown): boolean {
  return typeof input === 'object' && input !== null && 'name' in input && input.name === 'a';
}`));

test('membership alone does not determine a field value', async () => {
  const { messages } = await check(`
/** @ensures result */
export function hasName(input: unknown): boolean {
  return !(typeof input === 'object' && input !== null && 'name' in input) || input.name === 'a';
}`);
  expect(messages.join()).toContain('Postcondition failed');
});

test('membership needs an object even when typeof admits null', async () => {
  const { messages } = await check(`
/** @ensures true */
export function unsafe(input: any): boolean {
  return typeof input === 'object' && 'name' in input;
}`);
  expect(messages.join()).toContain('may not be an object');
});

test('unknown object keys and iterator reads', () =>
  verifies(`
/** @requires typeof value === 'object' && value !== null
 * @ensures true */
export function isEmpty(value: any, key: string): boolean { return value[key] === undefined; }
/** @ensures true */
export function count(value: any): number {
  if (typeof value !== 'object' || value === null) return 0;
  return Object.keys(value).length;
}
/** @ensures true */
export function isIterable(value: unknown): boolean {
  return value != null && typeof (value as { [Symbol.iterator]?: unknown })[Symbol.iterator] === 'function';
}`));
test('unknown object keys can have different values on successive reads', async () => {
  const { messages } = await check(`
/** @requires typeof value === 'object' && value !== null
 * @ensures result */
export function same(value: any,key: string): boolean { return Object.is(value[key],value[key]); }`);
  expect(messages.join()).toContain('Postcondition failed');
});

test('a typeof precondition cannot justify arithmetic after the parameter changes type', async () => {
  const report = await check(`/** @requires typeof value === 'number'
 * @ensures true */
export function half(value: any): number { value = 'bad'; return value / 2; }`);
  expect(report.verified).toEqual([]);
  expect(report.messages[0]).toMatch(/can be something other than number/);
});

test.each(['', "if (value === undefined) throw new TypeError('missing');"])(
  'diagnoses an unchecked record result after %s',
  async (guard) => {
    const report = await check(`type Command = { name: string };
/** @ensures ${guard ? 'value !== undefined' : 'Object.is(result, value)'} */
export function define(value: unknown): Command { ${guard} return value as Command; }`);
    expect(report.verified).toEqual([]);
    expect(report.messages).toEqual([expect.stringMatching(/Test the value and its fields/)]);
  },
);

test('diagnoses a dictionary assertion after an object test', async () => {
  const report = await check(`/** @ensures !result || value !== null */
export function flag(value: unknown): boolean {
  return typeof value === 'object' && value !== null && (value as Record<string, unknown>).flag === true;
}`);
  expect(report.verified).toEqual([]);
  expect(report.messages).toEqual([expect.stringMatching(/unknown object cast to a dictionary/)]);
});

test('a parameter reset to undefined after shifting arguments has no later reader', async () => {
  const code = `/** @ensures Object.is(result, other === undefined ? value : other) */
export function pick(value: number, other?: number): number {
  if (other === undefined) {
    other = value;
    value = undefined as any;
  }
  return other;
}`;
  await verifies(code);
  expect((await check(code.replace('Object.is', '!Object.is'))).messages).toEqual(['Postcondition failed']);
  expect((await check(code.replace('return other;', 'return value;'))).messages.join()).toContain(
    'as is supported only',
  );
});

const orderOf = (type: string, post: string) => `/**
 * @param {${type}} a
 * @param {${type}} b
 * @returns {${type}}
 * @ensures ${post}
 */
export function max(a, b) {
  return b > a ? b : a;
}`;
test('order of two numbers or strings chooses an operand', async () => {
  await verifies(orderOf('number | string', 'Object.is(result, a) || Object.is(result, b)'), '.js');
  const { diagnostics } = await check(orderOf('number | string', 'Object.is(result, a)'), '.js');
  expect(diagnostics).toMatchObject([{ message: 'Postcondition failed', counterexample: {} }]);
});
test('order of arbitrary values needs a type guard', async () => {
  const { diagnostics } = await check(orderOf('any', 'Object.is(result, a) || Object.is(result, b)'), '.js');
  expect(diagnostics[0]).toMatchObject({ message: expect.stringContaining('Ordering requires'), counterexample: {} });
});
test('ordering two texts is lexical, even for digits', async () => {
  await verifies(orderOf('number | string', "a !== '2' || b !== '10' || result === '2'"), '.js');
});
test('a postcondition guard cannot prevent a symbol comparison in the body', async () => {
  const { diagnostics } = await check(
    `/**
 * @param {any} value
 * @param {any} other
 * @returns {boolean}
 * @requires typeof value === 'symbol' && typeof other === 'number'
 * @ensures implies(typeof value === 'number' && typeof other === 'number', result === value <= other)
 */
 export function atMost(value, other) {
   return value <= other;
 }`,
    '.js',
  );
  expect(diagnostics[0]).toMatchObject({
    message: expect.stringContaining('Ordering requires'),
    counterexample: { value: expect.stringMatching(/symbol/i) },
  });
});
test('an input guard makes ordering arbitrary names safe', async () => {
  await verifies(
    `/**
 * @param {any} value
 * @param {any} other
 * @returns {boolean}
 * @requires typeof value === 'number' && typeof other === 'number'
 * @ensures implies(typeof value === 'number' && typeof other === 'number', result === value <= other)
 */
export function atMost(value, other) {
   return value <= other;
 }`,
    '.js',
  );
});
test('ordering a number and a text compares numbers', async () => {
  await verifies(orderOf('number | string', "a !== 2 || b !== '10' || result === '10'"), '.js');
});

test.each(['any[]', 'readonly any[]'])('proves a guard for %s if a project adds a member to arrays', async (type) => {
  const program = (body: string) => `
declare global { interface Array<T> { at(index: number): T | undefined } interface ReadonlyArray<T> { at(index: number): T | undefined } }
/** @ensures true */
export function f(v: unknown): v is ${type} { ${body} }`;
  expect(await check(program('return Array.isArray(v);'))).toMatchObject({ verified: ['f'], messages: [] });
  for (const body of ['return Array.isArray(v) && v.length > 0;', "return typeof v === 'object';"])
    expect(await check(program(body))).toMatchObject({ verified: [], messages: [failed + 'v is ' + type] });
  // Code of `o` runs in the conversion and can empty the array.
  const caller = await check(`${program('return Array.isArray(v);')}
/** @ensures result > 0 */
export function size(x: unknown, o: any): number { if (!f(x) || x.length === 0) return 1; const n = +o; return x.length; }`);
  expect(caller.verified).toEqual(['f']);
});

test('refuses a guard for a type of the project that has the name of an array', async () => {
  const own =
    'interface ReadonlyArray<T> { x: T }\n' +
    guard(['(v: unknown)', 'v is ReadonlyArray<any>', 'return Array.isArray(v);']);
  expect(await check('export {};\n' + own)).toMatchObject({ verified: [], messages: [unproved] });
});

test('null cannot match an unexposed marker class', async () => {
  const source = `class Marker {}
    /** @ensures target: value !== null || !result */
    export function subject(value: unknown): boolean { return value instanceof Marker; }`;
  await expectProofPair({
    source,
    property: 'value !== null || !result',
    replacement: 'value !== null || result',
    witness: { value: 'null' },
  });
  for (const change of ['export { Marker };', 'const alias = Marker;', 'Object.setPrototypeOf(Marker, {});'])
    expect((await check(source + '\n' + change)).verified).not.toContain('subject');
});
