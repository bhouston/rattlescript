import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

// Types such as 0 | 1 exist only for TypeScript, and the contract of a package function relies on them (#599).
const dir = resolve(mkdtempSync('literal-claims-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const library = join(dir, 'node_modules/literals');
mkdirSync(library, { recursive: true });
writeFileSync(
  join(library, 'package.json'),
  '{"name":"literals","version":"1.0.0","type":"module","types":"index.d.ts"}',
);
// Each contract holds for the declared type and is false for some other value of the same sort.
writeFileSync(
  join(library, 'index.d.ts'),
  `
/** @ensures result >= 0 */
export declare function bit(x: 0 | 1): number;
/** @ensures result >= 0 */
export declare function bitOrNull(x: 0 | 1 | null): number;
/** @ensures result >= 0 */
export declare function mode(s: 'up' | 'down'): number;
/** @ensures result >= 0 */
export declare function hex(s: \`#\${string}\`): number;
/** @ensures result >= 0 */
export declare function yes(b: true): number;
/** @ensures result >= 0 */
export declare function record(r: { readonly a: 0 | 1 }): number;
`,
);
const imports = "import { bit, bitOrNull, mode, hex, yes, record } from 'literals';\n";
let count = 0;
function fixture(text: string, extension = '.ts') {
  const file = join(dir, `case${count++}${extension}`);
  writeFileSync(file, imports + text);
  return file;
}
async function check(text: string, extension?: string) {
  const { verified, diagnostics } = await verify([fixture(text, extension)]);
  return { verified, messages: diagnostics.map((d) => d.message) };
}

const anyValue = ', got a value that can have another type. Test its type first';
const unproved = 'The value can be something other than 0 or 1';
const cast = 'The checker cannot prove that the value has this type. Test the value instead';
const anyArray = 'The type of this array contains any';
const typeArgument = 'The type any cannot be a type argument';
const falsy = 'TypeScript leaves false values such as NaN out of the type of this value';
const anyField = 'is any, which TypeScript accepts for every other type';
const never = 'TypeScript finds that no value can get here';
const argument = 'Precondition failed calling literals.';
const result = 'Return type invariant failed: ';

/** Adds the wrong type predicates that some code calls. The check does not prove one of a function inside another. */
const wrong = (body: string) =>
  [
    'const isNumber = (x: unknown): x is number => false;',
    'const isFlag = (x: unknown): x is boolean => false;',
    'const isText = (x: unknown): x is string => true;',
    body,
  ]
    .filter((code) => code === body || body.includes(code.split(' ')[1] + '('))
    .join(' ');

test.each([
  // An argument, a result, a local, an assignment and a field.
  ['n: number', 'const a: any = n; return bit(a);', anyValue],
  ['n: number', 'const a: any = n; const b: 0 | 1 = a; return bit(b);', anyValue],
  ['n: number', 'let b: 0 | 1 = 0; const a: any = n; b = a; return bit(b);', anyValue],
  ['n: number', 'const a: any = n; return record({ a });', anyValue],
  ['n: number, c: boolean', 'const a: any = n; return bit(c ? a : 0);', anyValue],
  ['n: number', 'const a: any = n; return bit(a ?? 0);', anyValue],
  ['n: number', 'return bit(same<any>(n));', typeArgument],
  ['n: number', 'return pass<any>(n);', typeArgument],
  ['n: number', 'const m = new Map<string, 0 | 1>(); const a: any = n; m.set("a", a); return 0;', anyValue],
  ['x: any', "return typeof x === 'number' ? bit(x as 0 | 1) : 0;", unproved],
  ['n: number', 'const a: any = n; return bit(a as 0 | 1);', unproved],
  // The other types that say more than the sort.
  ['s: string', 'const a: any = s; return mode(a);', anyValue],
  ['s: string', 'const a: any = s; return hex(a);', anyValue],
  ['b: boolean', 'const a: any = b; return yes(a);', anyValue],
  // Callbacks.
  ['xs: readonly number[]', 'const ys = xs.map((v): any => v); return xs.length > 0 ? bit(ys[0]) : 0;', anyArray],
  ['xs: readonly number[]', 'const ys: readonly (0 | 1)[] = xs.map((v): any => v); return bit(ys[0]);', anyArray],
  ['xs: readonly number[]', 'const ys: readonly any[] = xs; return xs.length > 0 ? bit(ys[0]) : 0;', anyValue],
  ['xs: readonly number[]', 'const ys = rest<any>(xs); return ys.length > 0 ? bit(ys[0]) : 0;', typeArgument],
  ['n: number', 'const ys: any[] = [n]; return bit(ys[0]);', anyValue],
  ['xs: readonly number[]', 'return bit(xs.reduce((a: any, v: number) => a, 5.5));', anyValue],
  // Objects.
  ['rs: readonly A[]', 'if (rs.length === 0) return 0; const r: { a: any } = rs[0]; return record(r);', anyField],
  ['rs: readonly A[]', 'if (rs.length === 0) return 0; const r: any = rs[0]; return record(r);', anyField],
  ['rs: readonly A[]', 'if (rs.length === 0) return 0; const r: any = rs[0]; return bit(r.a);', argument],
  // A wrong predicate leaves the type never, which also disappears from a union.
  ['n: number', 'return isNumber(n) ? 0 : bit(n);', argument],
  ['n: number, c: boolean', 'if (isNumber(n)) return 0; const y = c ? n : 0; return bit(y);', argument],
  ['n: number', 'return isText(n) ? mode(n) : 0;', 'Expected string, got float64'],
  ['s: string', 'return isNumber(s) ? hex(s) : 0;', never],
  ['n: number', 'let y: 0 | 1 = 0; if (!isNumber(n)) { y = n; } return bit(y);', never],
  // NaN is false, and TypeScript gives n && 1 the type 0 | 1. The solver has to prove the type of an argument.
  ['n: number', 'return bit(n && 1);', argument],
  ['n: number', 'const y = n && 1; return bit(y);', argument],
  ['n: number', 'let b: 0 | 1 = 0; b = n && 1; return bit(b);', falsy],
  ['n: number, c: boolean', 'return bit(c ? (n && 1) : 0);', argument],
  ['n: number', 'return bit((n && 1) && 1);', argument],
  ['n: number | null', 'return bitOrNull(n && 1);', argument],
  ['n: number', 'const y = n && 1; if (y === 1) return 0; return record({ a: y });', falsy],
  ['n: number', 'const a = n && 1; return record({ a });', falsy],
  ['n: number, m: 0 | 1', 'const y = n && 0; return m !== y ? pass(m) : 0;', falsy],
  // Nor does TypeScript see that such a value can be false.
  ['s: Uppercase<string>', "return mode(s && 'up');", argument],
  ['s: Uppercase<string>', "return hex(s && '#a');", falsy],
  ['s: Lowercase<string>', "const y = s && 'up'; return mode(y);", argument],
  // A boolean variable gets the type of the value that it holds.
  ['b: boolean', 'let y: boolean = true; if (!isFlag(b)) { y = b; } return yes(y);', never],
  ['n: number', 'if (isNumber(n)) return 0; const y = n; return bit(y);', argument],
  ['n: number | null', 'return isNumber(n) ? 0 : bitOrNull(n);', 'The value can be something other than null'],
])('rejects f(%s) { %s }', async (parameters, body, message) => {
  const { verified, messages } = await check(`
interface A { readonly a: number }
function same<T>(x: T): T { return x; }
/** @ensures result >= 0 */
function pass<T extends 0 | 1>(x: T): number { return bit(x); }
function rest<T>(xs: readonly T[]): readonly T[] { return xs.slice(); }
/** @ensures result >= 0 */
export function f(${parameters}): number { ${wrong(body)} }`);
  expect(verified).not.toContain('f');
  expect(messages.join('\n')).toContain(message);
});

test.each([
  ['any', "@requires typeof x === 'number'", 'x'],
  ['unknown', "@requires typeof x === 'number'", 'x'],
  ['any', "@requires typeof x === 'number'", '/** @type {any} */ (x)'],
  ['number', '', 'x'],
  ['number', '', 'toAny(x)'],
  ['number', '', '/** @type {any} */ (x)'],
])('rejects a cast to 0 | 1 in a comment: %s %s %s', async (type, clause, value) => {
  const { verified, messages } = await check(
    `
/** @param {any} v
 * @returns {any} */
function toAny(v) { return v; }
/**
 * @param {${type}} x
 * @returns {number}
 * ${clause}
 * @ensures result >= 0
 */
export function argument(x) { return bit(/** @type {0 | 1} */ (${value})); }
/**
 * @param {${type}} x
 * @returns {0 | 1}
 * ${clause}
 */
export function result(x) { return /** @type {0 | 1} */ (${value}); }
`,
    '.js',
  );
  expect(verified).toEqual(['toAny']);
  expect(messages).toHaveLength(2);
  for (const message of messages) expect(message).toContain(cast);
});

const place = 'A variable whose type is a type parameter cannot be changed in place';
test.each([
  ['<T extends number>(t: T): 1', 'return t && 1;', result + '1'],
  ['<T extends string>(t: T): "a"', 'return t && "a";', result + '"a"'],
  ['<T extends bigint>(t: T): 1n', 'return t && 1n;', result + '1n'],
  ['<T extends boolean>(t: T): true', 'return t && true;', result + 'true'],
  ['<T extends number | null>(t: T): 1', 'return t && 1;', 'Expected float64, got float64|null'],
  ['<T extends A["a"]>(t: T): 1', 'return t && 1;', result + '1'],
  [
    '<T extends number>(ts: readonly T[]): 1',
    'if (ts.length === 0) return 1; const t = ts[0]; return t && 1;',
    result + '1',
  ],
  ['<T extends number>(t: T): 1', 'const y = t && 1; return y;', result + '1'],
  ['<T extends number>(t: T): true', 'return !!(t && 1);', result + 'true'],
  ['<T extends number>(t: T): number', 'const y: boolean = !!(t && 1); return yes(y);', falsy],
  ['<T extends boolean>(t: T): number', 'const y: boolean = t && true; return yes(y);', falsy],
  ['<T extends number>(t: T)', 'return t && 1;', falsy],
  ['<T extends number, U extends 0 | 1>(t: T, u: U): U', 'return t && u;', falsy],
  ['<T extends number>(t: T, m: number): number', 'const y = t && 1; return m === y ? bit(m) : 0;', falsy],
  ['<T extends number>(x: T): T', 'x++; return x;', place],
  ['<T extends bigint>(x: T): T', 'let y = x; --y; return y;', place],
  ['<T extends number>(x: T): T', 'let y: T | null = x; y++; return y;', place],
  ['<T extends number>(x: T): T', 'for (let y: T = x; ; y++) { if (y > 1) return y; }', place],
])('rejects f%s { %s }', async (signature, body, message) => {
  const { verified, messages } = await check(`
interface A { readonly a: number }
export function f${signature} { ${body} }`);
  expect({ verified, messages }).toEqual({ verified: [], messages: [expect.stringContaining(message)] });
});

test('accepts a value of a wrong literal type where nothing relies on that type', async () => {
  const { verified, messages } = await check(`
import type { int, uint8 } from '@verifyscript/core';
/** @ensures result === s */
export function a(s: 'up' | 'down'): string {
  if (s === 'up') return s;
  else if (s === 'down') return s;
  return s;
}
/** @ensures result === b */
export function b(b: boolean): boolean { if (b === true) return true; if (b === false) return false; return b; }
/** @ensures Object.is(result, n) */
export function c(n: number): number { if (n === null) return n; return n; }
/** @ensures implies(n === 5, result === 2) */
export function d(n: number): number { return (n && 1) * 2; }
/** @ensures result === (n !== 0 && !Number.isNaN(n)) */
export function e(n: number): boolean { return (n && 1) === 1; }
/** @ensures implies(n > 0, result === 1) */
export function g(n: number): number { const sign = n && (n > 0 ? 1 : -1); return sign; }
/** @ensures result >= 0 */
export function h(n: int): number { return bit(n && 1); }
/** @ensures result >= 0 */
export function i(n: uint8): number { return bit(n && 1); }
export function j<T extends number>(t: T, u: T): T { return t && u; }
export function k<T extends number>(t: T): number { let y: number = t && 1; y++; return y; }
`);
  expect({ verified, messages }).toEqual({
    verified: ['a', 'b', 'c', 'd', 'e', 'g', 'h', 'i', 'j', 'k'],
    messages: [],
  });
  const wrong = await check(`
/** @ensures result === 1 || result === 0 */
export function f(n: number): number { const sign = n && 1; return sign; }`);
  expect(wrong).toEqual({ verified: [], messages: ['Postcondition failed'] });
});

test('accepts a value that a test shows to be one of the literals', async () => {
  const { verified, messages } = await check(`
/** @ensures result >= 0 */
export function a(x: unknown): number { return x === 0 || x === 1 ? bit(x) : 0; }
/** @ensures result >= 0 */
export function b(x: number): number { return x === 0 || x === 1 ? bit(x) : 0; }
/** @ensures result >= 0 */
export function c(x: any): number { const y: unknown = x; return y === 'up' ? mode(y) : 0; }
function pass<T extends 0 | 1>(x: T): number { return bit(x); }
export function h(x: 0 | 1): number { return pass(x) + pass<0 | 1>(1); }
/** @ensures Number.isNaN(n) ? Number.isNaN(result) : result === (n === 0 ? 0 : 1) */
export function i(n: number): number { const y: number = n && 1; return n ? y : n && 1; }
/** @ensures result >= 0 */
export function j(b: 0 | 1): number { return bit(b && 1); }
/** @ensures result === 'a' */
export function d(): string { const x = 'a' as const; return x; }
/** @ensures result === 5 */
export function e(): 5 { return 5 as const; }
/** @ensures implies(s === 'up', result >= 0) */
export function g(s: 'up' | 'down'): number {
  if (s === 'up') return mode(s);
  if (s === 'down') return -1;
  throw new Error('No mode ' + s);
}
`);
  expect({ verified, messages }).toEqual({
    verified: ['a', 'b', 'c', 'pass', 'h', 'i', 'j', 'd', 'e', 'g'],
    messages: [],
  });
});

test('checks the contract of a function that returns a constant', async () => {
  const { verified, messages } = await check(`
/** @ensures result === 'b' */
export function f(): string { return 'a' as const; }`);
  expect({ verified, messages }).toEqual({ verified: [], messages: ['Postcondition failed'] });
});

test.each([
  ['A', '/** @type {Any} */ (r)', anyField],
  ['A', '/** @type {Bit} */ (/** @type {Any} */ (r))', cast],
  ['A', '/** @type {Bit} */ (r)', cast],
  ['Bit', '/** @type {Bit} */ (r)', undefined],
])('checks a cast of an object in a comment: %s, %s', async (type, value, message) => {
  const { verified, messages } = await check(
    `
/** @typedef {{ a: number }} A
 * @typedef {{ a: any }} Any
 * @typedef {{ a: 0 | 1 }} Bit */
/**
 * @param {${type}} r
 * @returns {number}
 * @ensures result >= 0
 */
export function f(r) { return record(${value}); }
`,
    '.js',
  );
  expect(verified).toEqual(message ? [] : ['f']);
  expect(messages).toEqual(message ? [expect.stringContaining(message)] : []);
});

const proved = `
/** @param {unknown} v
 * @returns {v is 'up' | 'down'} */
function listed(v) { return v === 'up' || v === 'down'; }`;
function generate(seed: number) {
  let state = seed;
  const next = (n: number) => {
    state = (Math.imul(state ^ (state >>> 15), 0x2c1b3c6d) + 0x9e3779b9) >>> 0;
    return Math.floor(((state ^ (state >>> 13)) >>> 0) % n);
  };
  const pick = <T>(items: readonly T[]) => items[next(items.length)]!;
  const [name, type, first, second] = pick([
    ['bit', '0 | 1', '0', '1'],
    ['mode', "'up' | 'down'", "'up'", "'down'"],
  ] as const);
  const base = name === 'bit' ? 'number' : 'string';
  const value = (names: readonly string[], depth = 2): string => {
    const inner = () => value(names, depth - 1);
    if (!depth || next(2)) return pick([...names, ...names, ...names, first, second]);
    return pick([
      () => `/** @type {${pick([type, type, 'any', 'unknown', 'number', 'string'])}} */ (${inner()})`,
      () => `${pick(['toAny', 'same', 'and', 'step', 'step', 'flip', 'flip'])}(${inner()})`,
      () => `(${guard(names)} ? ${inner()} : ${pick([first, second])})`,
      () => `(${inner()} ${pick(['??', '||', '&&'])} ${pick([first, second])})`,
    ])();
  };
  // Only the solver finds the values that the type of x && 1 leaves out.
  const falsy = !next(4);
  const guard = (names: readonly string[]): string => {
    const x = pick(names);
    if (falsy) return `typeof ${x} === '${base}'`;
    return pick([
      () => `(${x} === ${first} || ${x} === ${second})`,
      () => `(${x} === ${first} || ${x} === ${second})`,
      () => `${x} === ${pick([first, second])}`,
      () => `typeof ${x} === '${base}'`,
      () => `${pick(['', '!'])}lies(${x})`,
      () => `${pick(['', '!'])}${name === 'mode' ? 'listed' : 'lies'}(${x})`,
    ])();
  };
  const local = next(2)
    ? `${pick(['', `/** @type {${pick([type, 'any', 'unknown'])}} */\n  `])}const y = ${value(['x'])};`
    : '';
  const loop =
    local && !next(3)
      ? `/** @type {${type}} */
  let z = ${value(['x', 'y'])};
  for (let i = 0; i < 2; i++) { z = ${pick(['flip(z)', 'flip(y)', 'y'])}; }`
      : '';
  const names = loop ? ['y', 'z', 'z'] : local ? ['x', 'y', 'y'] : ['x'];
  const argument = pick([
    ...(falsy ? Array.from({ length: 9 }, () => () => `${pick(names)} && ${pick([first, second])}`) : []),
    () => value(names),
    () => value(names),
    () => `/** @type {${type}} */ (${pick([...names, 'toAny(x)'])})`,
    () => `and(${pick(names)})`,
    () => `step(${pick([first, second])})`,
  ])();
  return {
    parameter: pick(['unknown', 'unknown', 'any', 'any', base, type]),
    body: `if (${guard(['x'])}) {
  ${local}
  ${loop}
  if (${guard(names)}) { return ${pick([name, 'own'])}(${argument}); }
  }
  return 0;`,
    helpers: `${name === 'mode' ? proved : ''}
/** @param {${type}} v
 * @returns {number}
 * @ensures result >= 0 */
function own(v) { return v === ${first} || v === ${second} ? 1 : -1; }
/** @param {${type}} v
 * @returns {${type}} */
function flip(v) { ${pick(['', `v = v === ${first} ? ${second} : ${first}; `])}return v === ${first} ? ${second} : ${first}; }
/** @template {${base}} T
 * @param {T} t
 * @returns {${type}} */
function and(t) { ${pick([`return t && ${first};`, `const r = t && ${second}; return r;`, `return t ? ${first} : ${second};`])} }
/** @template {${base}} T
 * @param {T} t
 * @returns {T} */
function step(t) { ${pick(['return t;', 'const r = t; return r;', ...(name === 'bit' ? ['t++; return t;', 'let r = t; --r; return r;'] : [])])} }`,
  };
}

// LITERAL_PROGRAMS=5000 checks more of them.
const programs = Number(process.env.LITERAL_PROGRAMS ?? 240);
test(`agrees with JavaScript on ${programs} random programs`, { timeout: 60_000 + programs * 500 }, async () => {
  const sources = Array.from({ length: programs }, (_, i) => generate(i + 1));
  const files = sources.map(({ parameter, body, helpers }, i) =>
    fixture(
      `
/** @param {any} v
 * @returns {any} */
function toAny(v) { return v; }
/** @template T
 * @param {T} v
 * @returns {T} */
function same(v) { return v; }
/** @param {unknown} v
 * @returns {v is ${helpers.includes("'up'") ? 'string' : 'number'}} */
function lies(v) { return v === null; }${helpers}
/**
 * @param {${parameter}} x
 * @returns {number}
 * @ensures result >= 0
 */
export function f${i}(x) {
  ${body}
}
`,
      '.js',
    ),
  );
  const { verified } = await verify(files, { queryResourceLimit: 500_000 });
  const values = {
    number: [0, 1, 5, -1, 0.5, NaN],
    string: ['up', 'down', '', 'left'],
    other: [null, undefined, true, 1n, {}],
    '0 | 1': [0, 1],
    "'up' | 'down'": ['up', 'down'],
  };
  const run = `const bit = (x) => x === 0 || x === 1 ? 1 : -1; const mode = (s) => s === 'up' || s === 'down' ? 1 : -1;
    const toAny = (v) => v; const same = toAny; const lies = (v) => v === null;`;
  const wrong = sources.filter(({ parameter, body, helpers }, i) => {
    if (!verified.includes(`f${i}`)) return false;
    // oxlint-disable-next-line no-new-func
    const f = new Function('x', `${run} ${helpers} ${body}`) as (x: unknown) => number;
    const inputs = values[parameter as keyof typeof values] ?? [...values.number, ...values.string, ...values.other];
    return !inputs.every((x) => f(x) >= 0);
  });
  expect(wrong).toEqual([]);
  expect(verified.filter((name) => name.startsWith('f')).length).toBeGreaterThan(programs / 10);
});

const anchors = "type TextAnchor = 'start' | 'middle' | 'end' | 'inherit';\n";
const isAnchor = (test: string, clause = 'true', type = 'string | undefined') => `
/** @ensures ${clause} */
export function isAnchor(value: ${type}): value is TextAnchor { return ${test}; }`;
const three = "value === 'start' || value === 'middle' || value === 'end'";
const four = `${three} || value === 'inherit'`;

test('proves a type predicate that lists strings, and callers rely on it in both branches', async () => {
  const text = `${anchors}${isAnchor(four, `result === (${four})`)}
export function plain(value: unknown): value is TextAnchor { return ${four}; }
/** @ensures true */
export const arrow = (value: any): value is 'x|y' => value === 'x|y';
/** @ensures result === (value === undefined ? 'start' : value) */
export function anchor(value: TextAnchor | undefined): TextAnchor { return isAnchor(value) ? value : 'start'; }
/** @ensures value === 'left' ? result === 'left' : result === 'no' */
export function rest(value: TextAnchor | 'left'): 'left' | 'no' { return isAnchor(value) ? 'no' : value; }
/** @ensures result === undefined || !(${four.replaceAll('value', 'result')}) */
export function outside(value: string | undefined): string | undefined {
  if (!plain(value)) return value;
  return undefined;
}
/** @ensures result === (x === 'x|y' ? 'x|y' : '') */
export function any(x: any): string { return arrow(x) ? x : ''; }
/** @ensures result === 1 || result === 0 */
export function thrown(value: string): number { return checked(value) ? 1 : 0; }
/** @ensures true */
export function checked(value: string): value is 'a' { if (value !== 'a') throw new Error(value); return true; }
function isDir(s: string): s is 'up' | 'down' { return s === 'up' || s === 'down'; }
function inferred(s: string) { return s === 'up' || s === 'down'; }
/** @ensures result >= 0 */
export function known(s: string): number { return isDir(s) ? mode(s) : inferred(s) ? mode(s) : 0; }`;
  const names = ['isAnchor', 'plain', 'arrow', 'anchor', 'rest', 'outside', 'any', 'checked', 'thrown'];
  const { verified, messages } = await check(text);
  expect({ verified: verified.toSorted(), messages }).toEqual({
    verified: [...names, 'isDir', 'inferred', 'known'].toSorted(),
    messages: [],
  });
  const js = `/**
 * @param {string | undefined} value
 * @returns {value is 'start' | 'end'}
 */
export function isEnd(value) { return value === 'start' || value === 'end'; }`;
  expect(await check(js, '.js')).toEqual({ verified: ['isEnd'], messages: [] });
  expect((await check(js.replace(" || value === 'end'", ''), '.js')).messages).toEqual([
    'Return type invariant failed: value is "end"|"start"',
  ]);
});

test.each([
  [three, 'inherit', false],
  [`${four} || value === 'left'`, 'left', true],
  [`value !== undefined && (${four})  || value === undefined`, undefined, true],
  ["value !== undefined && value.trim() === 'start'", /start/, true],
])('rejects a type predicate whose body is %s', async (body, value, result) => {
  const { verified, diagnostics } = await verify([
    fixture(`${anchors}${isAnchor(body)}
/** @ensures true */
export function use(value: string): TextAnchor { return isAnchor(value) ? value : 'start'; }`),
  ]);
  expect(verified).toEqual([]);
  expect(diagnostics.map((d) => d.message)).toEqual([
    expect.stringMatching(
      /^(?:Return type invariant failed: value is "end"\|"inherit"\|"middle"\|"start"|Unverified callee isAnchor)$/,
    ),
    expect.stringMatching(
      /^(?:Return type invariant failed: value is "end"\|"inherit"\|"middle"\|"start"|Unverified callee isAnchor)$/,
    ),
  ]);
  const { counterexample } = diagnostics.find((d) => d.message.startsWith('Return'))!;
  expect(counterexample!.$result).toBe(String(result));
  if (value instanceof RegExp) expect(counterexample!.value).toMatch(value);
  else expect(counterexample!.value).toBe(value === undefined ? 'undefined' : JSON.stringify(value));
});

const returnBoolean = 'The checker cannot prove that the value has this type. Return a boolean instead';
test.each([
  ["export function g(x: string = 'a'): x is 'a' { return x === 'a'; }", returnBoolean],
  ['export function g(x: number): x is 0 | 1 { return x === 0 || x === 1; }', returnBoolean],
  [
    "export function g(x: string | undefined): x is 'a' | undefined { return !x || x === 'a'; }",
    result + 'x is "a" | undefined',
  ],
  ["export function g(x: string): x is `#${string}` { return x[0] === '#'; }", returnBoolean],
  ["export function g<T extends string>(x: T): x is T & 'a' { return x === 'a'; }", returnBoolean],
  ["export function g(x: string): boolean { const f = (y: string): y is 'a' => true; return f(x); }", returnBoolean],
  [
    "export function g(x: string): x is 'a';\nexport function g(x: string): boolean;\nexport function g(x: string): boolean { return true; }",
    returnBoolean,
  ],
  [
    "/** @trusted\n * @ensures true */\nexport function g(x: string): x is 'a' { return true; }",
    'type predicates are unsupported',
  ],
])('rejects the type predicate in %s', async (text, message) => {
  const { verified, messages } = await check(text);
  expect(verified).toEqual([]);
  expect(messages[0]).toContain(message);
});

test('proves both directions when a predicate narrows a known record field', async () => {
  const code = `interface Size { readonly width: number }
/** @ensures same: result === (size.width !== undefined) */
export function isSize(size: { readonly width: number | undefined }): size is Size {
  return size.width !== undefined;
}`;
  expect(await check(code)).toEqual({ verified: ['isSize'], messages: [] });
  for (const value of ['true', 'false']) {
    const wrong = code
      .replace('result === (size.width !== undefined)', 'true')
      .replace('return size.width !== undefined', 'return ' + value);
    expect(await check(wrong)).toEqual({ verified: [], messages: ['Return type invariant failed: size is Size'] });
  }
  expect(
    (await check(code.replace('readonly width: number }', 'readonly width: number; readonly height: number }')))
      .messages,
  ).toContain(returnBoolean);
});

test('checks a template guard contract without trusting the narrowing', async () => {
  const code = `type Percent = \`\${number}%\`;
/** @ensures short: implies(value.length < 2, !result) */
export function isPercent(value: string): value is Percent {
  return value.length > 1 && value.indexOf('%') === value.length - 1;
}
/** @ensures true */
export function use(s: string): boolean { return isPercent(s); }`;
  const good = await verify([fixture(code)]);
  expect(good.verified).toEqual([]);
  expect(good.diagnostics.map((d) => d.message)).toContain('Unverified callee isPercent');
  expect(good.diagnostics).toContainEqual(
    expect.objectContaining({ line: 4, message: expect.stringContaining('The written postconditions hold.') }),
  );

  const bad = await verify([fixture(code.replace('value.length < 2, !result', 'value.length === 0, result'))]);
  expect(bad.verified).toEqual([]);
  expect(bad.diagnostics).toContainEqual(
    expect.objectContaining({
      line: 3,
      message: expect.stringContaining('Postcondition failed'),
      counterexample: expect.objectContaining({ value: '""', $result: 'false' }),
    }),
  );
});
