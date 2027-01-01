import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-parameter-defaults-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let index = 0;
async function check(code: string) {
  const path = join(dir, `case${++index}.ts`);
  writeFileSync(path, code);
  const { verified, diagnostics } = await verify([path]);
  return { verified, messages: diagnostics.map((d) => d.message).join('\n') };
}

/** What `probe()` returns in Node. */
function run(code: string, ...args: unknown[]): unknown {
  const { outputText } = ts.transpileModule(code.replace(/^import .*$/gm, ''), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  });
  return new Function('args', outputText.replace(/^export /gm, '') + '\nreturn probe(...args);')(args);
}
const holds = (ensures: string, result: unknown) => new Function('result', `return ${ensures};`)(result) as boolean;

const int = "import type { int, uint8 } from '@verifyscript/core';\n";
const next =
  '/** @ensures Object.is(result, b) */\nfunction next(a: number, b: number = a + 1): number { return b; }\n';
const upTo = `/**
 * @requires 0 <= end && end <= xs.length
 * @ensures result === end
 */
function upTo(xs: readonly number[], end: int = xs.length): int { return end; }
`;
const count =
  '/** @ensures Object.is(result, n) */\nfunction count(xs?: readonly bigint[] | null, n = xs?.length ?? 7): number { return n; }\n';
const chain =
  '/** @ensures Object.is(result, c) */\nfunction chain(a: number = 1, b: number = a + 1, c: number = a + b): number { return c; }\n';
const pick =
  '/** @ensures Object.is(result, c) */\nfunction pick(a: number, b: boolean, c: number = b ? a : -a): number { return c; }\n';

// Each row: the helpers, the body of `probe`, its result type, a true guarantee and a false one.
const calls: [string, string, string, string, string, string][] = [
  [
    'a numeric predicate on a value from a repeatable call',
    '/** @ensures result === finite */\nfunction finiteByDefault(a: number, finite: boolean = Number.isFinite(a)): boolean { return finite; }\n',
    'return finiteByDefault(Math.abs(-4));',
    'boolean',
    'result',
    '!result',
  ],
  [
    'a numeric predicate with a missing argument',
    '/** @ensures result === safe */\nfunction valid(a: number, safe: boolean = Number.isSafeInteger(a)): boolean { return safe; }\n',
    'return valid(0.5, undefined);',
    'boolean',
    '!result',
    'result',
  ],
  [
    'an explicit argument in place of a predicate',
    '/** @ensures result === nan */\nfunction valid(a: number, nan: boolean = Number.isNaN(a)): boolean { return nan; }\n',
    'return valid(NaN, false);',
    'boolean',
    '!result',
    'result',
  ],
  [
    'an array element at an earlier index',
    '/** @requires 0 <= i && i < xs.length\n * @ensures result === b */\nfunction item(xs: readonly bigint[], i: int, b: bigint = xs[i]!): bigint { return b; }\n',
    'const data = [4n,5n]; const i:int = 0; return item(data,1);',
    'bigint',
    'result === 5n',
    'result === 4n',
  ],
  [
    'an array element at its current length minus one',
    '/** @requires xs.length > 0\n * @ensures result === b */\nfunction last(xs: readonly bigint[], b: bigint = xs[xs.length - 1]!): bigint { return b; }\n',
    'const data = [4n]; data.push(5n); return last(data);',
    'bigint',
    'result === 5n',
    'result === 4n',
  ],
  [
    'an arithmetic expression in the caller',
    next,
    'const x = 1; return next(x + 1);',
    'number',
    'result === 3',
    'result === 2',
  ],
  ['a parameter before it', next, 'return next(3);', 'number', 'result === 4', 'result === 3'],
  ['undefined as the argument', next, 'return next(3, undefined);', 'number', 'result === 4', 'result === 3'],
  ['an argument in its place', next, 'return next(3, 9);', 'number', 'result === 9', 'result === 4'],
  [
    'a local of the caller',
    next,
    'let x = 1;\n  x = x + 1;\n  return next(x);',
    'number',
    'result === 3',
    'result === 2',
  ],
  [
    'the length of an array that has changed',
    upTo,
    'const ys: number[] = [1, 2];\n  ys.push(3);\n  return upTo(ys);',
    'int',
    'result === 3',
    'result === 2',
  ],
  ['an absent array', count, 'return count();', 'number', 'result === 7', 'result === 0'],
  ['a null array', count, 'return count(null);', 'number', 'result === 7', 'result === 0'],
  ['a present array', count, 'const xs: bigint[] = [3n]; return count(xs);', 'number', 'result === 1', 'result === 7'],
  ['defaults that read defaults', chain, 'return chain();', 'number', 'result === 3', 'result === 2'],
  ['a default after a given value', chain, 'return chain(5);', 'number', 'result === 11', 'result === 3'],
  ['a default between given values', chain, 'return chain(2, undefined, 7);', 'number', 'result === 7', 'result === 5'],
  [
    'a string',
    '/** @ensures result === t */\nfunction same(s: string, t: string = s): string { return t; }\n',
    "return same('x');",
    'string',
    "result === 'x'",
    "result === 'y'",
  ],
  ['the sign of zero', pick, 'return pick(0, false);', 'number', 'Object.is(result, -0)', 'Object.is(result, 0)'],
];

test.each(calls)('a default that reads parameters gives %s', async (_, helpers, body, type, right, wrong) => {
  const code = (ensures: string) =>
    `${int}${helpers}/** @ensures ${ensures} */\nexport function probe(): ${type} {\n  ${body}\n}\n`;
  const result = run(code(right));
  expect(holds(right, result)).toBe(true);
  expect(holds(wrong, result)).toBe(false);
  const good = await check(code(right));
  expect(good.verified, good.messages).toContain('probe');
  const refused = await check(code(wrong));
  expect(refused.verified).not.toContain('probe');
  expect(refused.messages).toContain('Postcondition failed');
});

test('a call of the function itself gets the default for its own arguments', async () => {
  const code = (ensures: string) => `${int}/**
 * @requires 0 <= n && n < 10
 * @requires 0 <= acc && acc < 1000
 * @decreases n
 * @ensures ${ensures}
 */
export function down(n: int, acc: int = n): int {
  if (n === 0) return acc;
  const m: int = n - 1;
  return down(m);
}
export function probe(): int { return down(1, 5); }
`;
  // The inner call is down(0, 0), so the result is 0 and not the 5 of the caller.
  expect(run(code('true'))).toBe(0);
  expect((await check(code('result === (n === 0 ? acc : 0)'))).verified).toContain('down');
  expect((await check(code('result === (n <= 1 ? acc : 0)'))).verified).not.toContain('down');
});

test('a requirement that names the parameter does not help the checks of its default', async () => {
  const code = (requires: string) => `${int}/**
${requires}
 * @ensures result <= 255
 */
export function above(a: uint8, b: uint8 = a + 1): uint8 { return b; }
export function probe(): number { return above(255); }
`;
  // Node gives 256 for the only argument 255, which meets b > a.
  expect(run(code(' * @requires b > a'))).toBe(256);
  const wrong = await check(code(' * @requires b > a'));
  expect(wrong.verified).toEqual([]);
  expect(wrong.messages).toContain('Type invariant failed: uint8');
  const late = await check(code(' * @requires b > a\n * @requires a < 255'));
  expect(late.verified).toEqual([]);
  const right = await check(code(' * @requires a < 255\n * @requires b > a'));
  expect(right.verified).toEqual(['above']);
  expect(right.messages).toContain('Precondition failed calling above');
  const safe = await check(
    `${int}/** @ensures Number.isSafeInteger(result) */\nexport function f(a: int, b: int = a + 1): int { return b; }\n`,
  );
  expect(safe.verified).toEqual([]);
  expect(safe.messages).toContain('Unsafe integer arithmetic');
});

const constant = 'Parameter defaults must be closed constant expressions or use supported Math and Number calls';
test.each([
  [
    'a call',
    'function g(a: number): number { return a; }\nexport function probe(a: number, b: number = g(a)): number { return b; }',
    constant,
  ],
  [
    'an unguarded element',
    'export function probe(xs: readonly number[], b: number = xs[0]!): number { return b; }',
    'Array index out of bounds',
  ],
  ['the length of a string', 'export function probe(s: string, b: number = s.length): number { return b; }', constant],
  ['strings that it joins', 'export function probe(s: string, t: string = s + s): string { return t; }', constant],
  ['a Date', 'export function probe(d: Date, b: boolean = !d): boolean { return b; }', constant],
  ['an object', 'export function probe(p: { x: number }, b: boolean = !p): boolean { return b; }', constant],
  [
    'a value of a type parameter',
    'export function probe<T>(a: T, b: boolean = a === a): boolean { return b; }',
    constant,
  ],
  [
    'a shadowed Number predicate',
    'const Number = { isInteger: (_: number) => true };\nexport function probe(x: number, b: boolean = Number.isInteger(x)): boolean { return b; }',
    constant,
  ],
  [
    'a call hidden inside a numeric argument',
    `${next}export function probe(x: number): number { return next(Math.abs(next(x))); }`,
    'The default of b reads a. Pass b, or pass a name or a literal for a',
  ],
  [
    'an argument that runs a function',
    `${next}export function probe(x: number): number { return next(next(x)); }`,
    'The default of b reads a. Pass b, or pass a name or a literal for a',
  ],
])('refuses a default that reads %s', async (_, code, message) => {
  const { verified, messages } = await check(int + code + '\n');
  expect(verified).not.toContain('probe');
  expect(messages).toContain(message);
});

// The type of the parameter is on the constant, so the check of the default has to read it from there.
const typed = int + 'type F = (a: uint8, b?: uint8) => number;\n';
test.each([
  ['', false],
  ['@requires b > a\n * ', false],
  ['@requires a < 255\n * ', true],
])('a default of a function whose type is on the constant has to fit that type (%j)', async (requires, right) => {
  const code = `${typed}/** ${requires}@ensures result <= 255 */\nexport const f: F = (a, b = a + 1) => b;\n`;
  expect(run(code + 'function probe() { return f(255 as uint8); }')).toBe(256);
  const { verified, messages } = await check(code);
  expect(verified).toEqual(right ? ['f'] : []);
  if (!right) expect(messages).toContain('Type invariant failed: uint8');
});

const replaced = (name: string, value: string) =>
  `${name} is never undefined here, because its default ${value} replaces undefined before the contract reads it`;
test.each([
  ["s: string | undefined = ''", "@ensures s !== undefined || result === 'anything'", replaced('s', "''")],
  ["s: string | undefined = ''", '@requires s === undefined', replaced('s', "''")],
  ["s: string | undefined = ''", "@ensures typeof s !== 'undefined'", replaced('s', "''")],
  ["s: string | undefined = ''", "@ensures 'undefined' === typeof (s) || true", replaced('s', "''")],
  ['s: string | null | undefined = null', '@ensures undefined !== s', replaced('s', 'null')],
  ['a: number, n: number = a + 1', '@requires n !== undefined', replaced('n', 'a + 1')],
  ['{ s = 1 }: { s?: number }', '@ensures s !== undefined', replaced('s', '1')],
  // These comparisons say something.
  ['s?: string', '@ensures s !== undefined || true', ''],
  ['{ s }: { s?: number } = {}', '@ensures s !== undefined || true', ''],
  ['s: string | null = null', '@ensures s !== null || true', ''],
  ["s: string | undefined = ''", "@ensures s !== '' || true", ''],
  ["s: string | undefined = ''", "@ensures typeof s === 'string'", ''],
  ['s: number = 1, t?: number', '@ensures t !== undefined || true', ''],
])('f(%s) with %s', async (parameters, clause, message) => {
  const { verified, messages } = await check(
    `/** ${clause} */\nexport function f(${parameters}): string { return ''; }`,
  );
  expect(messages).toBe(message);
  expect(verified).toEqual(message ? [] : ['f']);
});

// A default that can be undefined itself is refused, so a clause never asks about one.
test.each([
  ['s: string | undefined = undefined', constant],
  ['s: string | undefined = U', constant],
  ['s: string | undefined = void 0', constant],
  ['t?: number, s: number | undefined = t', 'Expected float64, got float64|undefined'],
  ['t?: number | null, s: number | null | undefined = t', 'Expected float64|null, got float64|null|undefined'],
  ['b: boolean, t?: number, s: number | undefined = b ? t : 1', 'Expected float64, got float64|undefined'],
  ['{ s = undefined }: { s?: number }', 'Defaults of a destructured parameter must be constant'],
  ['{ t, s = t }: { t?: number; s?: number }', 'Defaults of a destructured parameter must be constant'],
  ['t?: number, { s = t }: { s?: number } = {}', 'Defaults of a destructured parameter must be constant'],
])('rejects f(%s)', async (parameters, message) => {
  const { verified, messages } = await check(
    `const U = undefined;\n/** @ensures s !== undefined || true */\nexport function f(${parameters}): string { return ''; }`,
  );
  expect(messages).toContain(message);
  expect(messages).not.toContain('is never undefined here');
  expect(verified).toEqual([]);
});

test('a default in a method and in an async function', async () => {
  const path = join(dir, 'replaced.js');
  writeFileSync(
    path,
    `export class C {
  /**
   * @param {number} [s]
   * @returns {number}
   * @ensures s !== undefined
   */
  f(s = 1) { return s; }
}
/**
 * @param {number} [s]
 * @returns {Promise<number>}
 * @ensures old(s) !== undefined
 */
export async function g(s = 1) { return s; }`,
  );
  const { verified, diagnostics } = await verify([path]);
  expect(verified).toEqual([]);
  expect(diagnostics.map((d) => d.message)).toEqual([replaced('s', '1'), replaced('s', '1')]);
});

test.each([
  ['number', 'v'],
  ['number | null', 'v'],
  ['string | number', 'v'],
  ['number', 'v === 2 ? undefined : v'],
])('a present or undefined argument %s from %s', async (type, argument) => {
  const text = (claim: string) => `/** @ensures Object.is(result, x) */
function g(x: ${type} = 4): ${type} { return x; }
/** @ensures ${claim} */
export function f(v: ${type} | undefined): ${type} { return g(${argument}); }`;
  const expected = `(${argument}) === undefined ? 4 : v`;
  expect(await check(text(`Object.is(result, ${expected})`))).toEqual({ verified: ['g', 'f'], messages: '' });
  expect((await check(text('Object.is(result, v)'))).messages).toContain('Postcondition failed');
});

test('a later default reads the earlier argument after its default', async () => {
  const text = `/** @ensures Object.is(result, y) */
function g(x: number = 4, y: number = x): number { return y; }
/** @ensures Object.is(result, v === undefined ? 4 : v) */
export function f(v: number | undefined): number { return g(v); }`;
  expect(await check(text)).toEqual({ verified: ['g', 'f'], messages: '' });
});

test('a possible default must meet the precondition', async () => {
  const text = (value: number) => `/** @requires x !== 0 */
function g(x: number = ${value}): number { return x; }
/** @requires v !== 0 */
export function f(v: number | undefined): number { return g(v); }`;
  expect((await check(text(0))).messages).toContain('Precondition failed calling g');
  expect((await check(text(1))).verified).toContain('f');
});

test('an array length default follows the presence flag of the caller', async () => {
  const code = (fallback: number) => `${count}/** @ensures result === (xs?.length ?? ${fallback}) */
export function probe(xs?: readonly bigint[] | null): number { return count(xs); }`;
  expect(await check(code(7))).toMatchObject({ messages: '' });
  expect((await check(code(0))).messages).toContain('Postcondition failed');
  expect(run(code(0))).toBe(7);
});

test('the index of a default must be in bounds before any requirement names that default', async () => {
  const body = (clauses: string) =>
    int +
    `/** ${clauses}
 * @ensures result === v */
function read(xs: readonly bigint[], v: bigint = xs[0]!): bigint { return v; }
export function probe(data:readonly bigint[]): bigint { return read(data); }`;
  const right = body('@requires xs.length > 0');
  expect(run(right, [])).toBe(undefined);
  const report = await check(right);
  expect(report.verified).toEqual(['read']);
  expect(report.messages).toMatch(/Array index out of bounds|Precondition failed calling read/);
  const wrong = await check(body('@requires v > 0n\n * @requires xs.length > 0'));
  expect(wrong.verified).toEqual([]);
  expect(wrong.messages).toContain('Array index out of bounds');
});

const read = `type O = { n?: number; s?: string };
/** @ensures Object.is(result, o.n ?? 7) */
function read(o: O = {}): number { return o.n ?? 7; }
/** @ensures Object.is(result, p.a) */
function given(p: { a: number; b: string } = { a: 3, b: 'x' }): number { return p.a; }
/** @requires p.a > 5
 * @ensures Object.is(result, p.a) */
function large(p: { a: number } = { a: 9 }): number { return p.a; }
`;
test.each([
  ['read()', 7],
  ['read(undefined)', 7],
  ['read({ n: 5 })', 5],
  ['given()', 3],
  ['large()', 9],
])('an object as the default: %s', async (call, value) => {
  const code = (result: number) =>
    `${read}/** @ensures result === ${result} */\nexport function probe(): number { return ${call}; }`;
  expect(run(code(value))).toBe(value);
  expect(await check(code(value))).toEqual({ verified: ['read', 'given', 'large', 'probe'], messages: '' });
  const { verified, messages } = await check(code(value + 1));
  expect(verified).toEqual(['read', 'given', 'large']);
  expect(messages).toContain('Postcondition failed');
});

const onlyKnown = 'Only a parameter that is one object with known fields can have an object as its default';
test.each([
  // The function also gets other objects than its default.
  ['o: { n?: number } = {}', 'o.n === undefined', 'Postcondition failed'],
  ['o: { n: number } = { n: 1 }', 'o.n === 1', 'Postcondition failed'],
  // The value of the default itself is checked.
  ['o: { n: uint8 } = { n: 300 }', 'o.n <= 255', 'Type invariant failed: uint8'],
  ['o: { n: number } = { n: Math.random() }', 'true', constant],
  ['a: number, o: { n: number } = { n: a }', 'true', constant],
  ['o: { n?: number } | null = {}', 'true', onlyKnown],
  ['o: unknown = {}', 'true', onlyKnown],
])('rejects f(%s) with the claim %s', async (parameters, claim, message) => {
  const { verified, messages } = await check(
    `${int}/** @ensures ${claim} */\nexport function f(${parameters}): void {}`,
  );
  expect(messages).toContain(message);
  expect(verified).toEqual([]);
});

test('the default of an object has to meet the precondition where a call leaves it out', async () => {
  const { verified, messages } = await check(
    `/** @requires (p.a ?? 0) > 5 */\nfunction f(p: { a?: number } = {}): void {}\nexport function g(): void { f(); }`,
  );
  expect(verified).not.toContain('g');
  expect(messages).toContain('Precondition failed calling f');
});

test('an object as the default in an isolated function', async () => {
  const path = join(dir, 'options.js');
  writeFileSync(
    path,
    `/**
 * @param {{ final?: boolean }} [options]
 * @returns {string}
 * @ensures implies(options.final === true, result === 'final')
 */
export function mode(options = {}) { return options.final ? 'final' : 'initial'; }`,
  );
  expect((await verify([path], { isolated: true })).verified).toEqual(['mode']);
});

const recordDefaults = `const FILTER = Object.freeze({minimum:3});
/** @param {number} x
 * @param {{ readonly minimum:number }} [filter]
 * @returns {boolean}
 * @ensures result === (x >= filter.minimum) */
export function passes(x,filter=FILTER) { return x >= filter.minimum; }
/** @param {{ readonly south:number, readonly north:number }} box
 * @param {number} [lat]
 * @returns {number}
 * @ensures Object.is(result,lat) */
export function middle(box, lat=(box.south+box.north)/2) {return lat;}`;

test.each([true, false])('frozen defaults and fields of earlier parameters, isolated %s', async (isolated) => {
  const path = join(dir, 'record' + isolated + '.js');
  writeFileSync(path, recordDefaults);
  expect(await verify([path], { isolated })).toEqual({ verified: ['passes', 'middle'], diagnostics: [] });
});

test('omitting record defaults uses the frozen value and the actual earlier fields', async () => {
  const path = join(dir, 'record-calls.js');
  const source =
    recordDefaults +
    `
/** @returns {boolean}
 * @ensures target: result */
export function probe(){return !passes(2) && passes(3) && middle({north:6,south:2}) === 4;}`;
  writeFileSync(path, source);
  expect(await verify([path])).toEqual({ verified: ['passes', 'middle', 'probe'], diagnostics: [] });
  writeFileSync(path, source.replace('target: result', 'target: !result'));
  expect((await verify([path])).diagnostics).toMatchObject([
    { line: 13, clause: 'target', message: 'Postcondition failed', counterexample: { $result: 'true' } },
  ]);
});

test('an earlier field with a call cannot be evaluated again for a default', async () => {
  const source = `/** @ensures result >= 0 */
  function g():number { return 1; }
  /** @ensures Object.is(result,n) */
  function f(box:{n:number}, n=box.n):number { return n; }
  /** @ensures true */
  export function probe():number { return f({n:g()}); }`;
  const report = await check(source);
  expect(report.verified).not.toContain('probe');
  expect(report.messages).toMatch(/default of n reads box/);
});
