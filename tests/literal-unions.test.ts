import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, describe, expect, test } from 'vitest';
import { expectProofPair } from './proof-pair.js';
import { compile, verify } from '../packages/core/src/verify.js';

// A type such as 'up' | 'down' is a precondition of a parameter, as int is (#612).
const root = mkdtempSync(join(tmpdir(), 'verifyscript-literals-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let count = 0;
function fixture(text: string, extension = '.ts') {
  const dir = join(root, 'p' + count++);
  mkdirSync(dir);
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
  const file = join(dir, 'a' + extension);
  writeFileSync(file, text);
  return file;
}
async function check(text: string, extension?: string) {
  const { verified, diagnostics } = await verify([fixture(text, extension)]);
  return { verified, messages: diagnostics.map((d) => d.message) };
}
const types = `
type Dir = 'up' | 'down';
/** @ensures result === (d === 'up' ? 1 : -1) */
export function step(d: Dir): number { if (d === 'up') return 1; if (d === 'down') return -1; return 0; }
export function bit(b: 0 | 1): number { return b; }
export function flip(d: Dir): Dir { return d === 'up' ? 'down' : 'up'; }
`;
const helpers = ['step', 'bit', 'flip'];

test('a result type alone does not hide the body from the callers', async () => {
  const cmp = `function cmp(a: number, b: number): -1 | 0 | 1 { return a < b ? -1 : a > b ? 1 : 0; }
/** @ensures result === (a OP b) */
export function less(a: number, b: number): boolean { return cmp(a, b) < 0; }`;
  expect(await check(cmp.replace('OP', '<'))).toEqual({ verified: ['cmp', 'less'], messages: [] });
  expect(await check(cmp.replace('OP', '<='))).toEqual({ verified: ['cmp'], messages: ['Postcondition failed'] });
});

test.each([
  ['d: Dir', "d === 'up' || d === 'down'"],
  ["d: 'a'", "d === 'a'"],
  ['b: 0 | 1', 'b === 0 || b === 1'],
  ['b: -1.5 | 1e21 | 1e-7', 'b >= -1.5 && b <= 1e21'],
  ['b: -1n | 1n', 'b === -1n || b === 1n'],
  ['b: true', 'b'],
  ['b: false | null', 'b === null || !b'],
  ['d?: Dir', "d === undefined || d === 'up' || d === 'down'"],
  ['d: Dir | null', "d === null || d === 'up' || d === 'down'"],
  ["d: Dir = 'up'", "d === 'up' || d === 'down'"],
  ['k: keyof typeof T', "k === 'x' || k === 'y'"],
  ['k: Exclude<keyof typeof T, "x">', "k === 'y'"],
  [
    `s: 'a|b' | 'q"|"z' | '\\\\' | '#1' | 'n'`,
    `s === 'a|b' || s === 'q"|"z' || s === '\\\\' || s === '#1' || s === 'n'`,
  ],
  ['o: { d: Dir; n: { b: 0 | 1 | null } }', "(o.d === 'up' || o.d === 'down') && (o.n.b === null || o.n.b < 2)"],
  ['{ d, n = 1 }: { d: Dir; n?: 0 | 1 }', "(d === 'up' || d === 'down') && n < 2"],
  ['xs: readonly Dir[]', "xs.length === 0 || xs[0] === 'up' || xs[0] === 'down'"],
  ['xs: (0 | 1)[]', 'xs.length === 0 || xs[0] < 2'],
  ['xs: readonly (0n | null)[]', 'xs.length === 0 || xs[0] === null || xs[0] === 0n'],
  ['xs: readonly { d: Dir }[]', "xs.length === 0 || xs[0].d === 'up' || xs[0].d === 'down'"],
])('a parameter %s has one of the values', async (parameter, condition) => {
  const text = (given: string) => `const T = { x: 1, y: 2 };${types}
/** @ensures result */
export function f(${parameter}): boolean { return ${given}; }`;
  expect(await check(text(condition))).toEqual({ verified: [...helpers, 'f'], messages: [] });
  expect(await check(text(`!(${condition})`))).toEqual({ verified: helpers, messages: ['Postcondition failed'] });
});

test.each([
  ['d: Dir, n: number', "return step(d) + step('up') + step(flip(d)) + step(n > 0 ? 'up' : d) + bit(n > 0 ? 1 : 0);"],
  ['s: string', "return s === 'up' ? step(s) : 0;"],
  ['n: number', 'return n === n ? bit(n && 1) : 0;'],
  ['n: number', 'const y = n && 1; return Number.isNaN(n) ? 0 : bit(y);'],
  // The parameter can change.
  ['d: Dir', 'd = flip(d); return step(d);'],
  ['d: Dir', 'for (let i = 0; i < 9; i++) d = flip(d); return step(d);'],
  ['xs: readonly Dir[]', 'let last: Dir | null = null; for (const x of xs) last = x; return last ? step(last) : 0;'],
  ['xs: readonly Dir[]', 'let t: number = 0; for (const x of xs) t = step(x); return t;'],
  ['rs: readonly { d: Dir }[]', 'return rs.length > 0 ? record(rs[0]) : 0;'],
  ['xs: readonly Dir[]', 'return elements(xs);'],
  ['d: Dir', 'return record({ d });'],
  // The constraint of a type parameter counts too.
  ['x: 0 | 1', 'return generic(x) + generic(1);'],
])('a caller proves the values: f(%s) { %s }', async (parameters, body) => {
  const { verified, messages } = await check(`${types}
function record(r: { d: Dir }): number { return step(r.d); }
function elements(xs: readonly Dir[]): number { return xs.length > 0 ? step(xs[0]) : 0; }
function generic<T extends 0 | 1>(x: T): number { return bit(x); }
export function f(${parameters}): number { ${body} }`);
  expect({ verified, messages }).toEqual({
    verified: expect.arrayContaining([...helpers, 'record', 'elements', 'generic', 'f']),
    messages: [],
  });
});

const call = (name: string) => 'Precondition failed calling ' + name;
const falsy = 'TypeScript leaves false values such as NaN out of the type of this value';
test.each([
  ['(n: number): number', 'return bit(n && 1);', call('bit')],
  ['(n: number): number', 'const y = n && 1; return bit(y);', call('bit')],
  [
    '(n: number): number',
    'const isText = (x: unknown): x is number => false; if (isText(n)) return 0; return bit(n);',
    call('bit'),
  ],
  ['(n: number): 0 | 1', 'return n && 1;', 'Return type invariant failed: 0|1'],
  ['(n: number): 0 | 1 | null', 'return n > 5 ? null : n && 1;', 'Return type invariant failed: 0|1'],
  ['(n: any): Dir', 'return n;', 'got a value that can have another type'],
  ['(n: any): number', 'return step(n);', 'got a value that can have another type'],
  ['(s: string): Dir', 'return s as Dir;', 'The value can be something other than "down" or "up"'],
  ['(n: number): 0 | 1', 'return n as 0 | 1;', 'The value can be something other than 0 or 1'],
  ['(b: boolean): true', 'return b as true;', 'The value can be something other than true'],
  ['(x: unknown): 0 | 1', 'return x as 0 | 1;', 'x can be something other than number'],
  ['(s: string): number', "return (s as Dir) === 'up' ? 1 : 0;", 'The value can be something other than'],
  ['(xs: readonly string[]): Dir[]', 'return xs.map((x) => x as Dir);', 'cannot prove that the value has this type'],
  ['(s: string | null): Dir | null', 'return s as Dir | null;', 'cannot prove that the value has this type'],
  ['(s: string): `a${string}`', 'return s as `a${string}`;', 'cannot prove that the value has this type'],
  // The solver knows nothing about the values of a map.
  ['(m: ReadonlyMap<string, 0 | 1>): number', "return bit(m.get('a') ?? 0);", call('bit')],
  // No type of a parameter or a result says that these are proved.
  ['(n: number): number', 'let b: 0 | 1 = 0; b = n && 1; return b;', falsy],
  ['(n: number): number', 'return record({ b: n && 1 });', falsy],
  ['(n: number)', 'return n && 1;', falsy],
  // An array is always true, but the number after it is not.
  ['(xs: readonly number[], n: number): number', 'return record({ b: xs && (n && 1) });', falsy],
  ['(xs: readonly number[], n: number): number', 'return record({ b: xs && n && 1 });', falsy],
  [
    '(xs: readonly number[], n: number): number',
    'if (xs) { const xs = n; return record({ b: xs && 1 }); } return 0;',
    falsy,
  ],
  ['(n: number): number', 'return generic(n && 1);', falsy],
  ['(xs: readonly number[]): readonly (0 | 1)[]', 'return xs.map((x) => x && 1);', falsy],
  // The value of the parameter at entry.
  ['(d: Dir): Dir', 'd = flip(d); return d;', ''],
])('rejects f%s { %s }', async (signature, body, message) => {
  const { verified, messages } = await check(`${types}
function record(r: { b: 0 | 1 }): number { return bit(r.b); }
function generic<T extends 0 | 1>(x: T): T { return x; }
${message ? '' : '/** @ensures result === d */'}
export function f${signature} { ${body} }`);
  expect(verified).not.toContain('f');
  expect(messages).toEqual([expect.stringContaining(message || 'Postcondition failed')]);
});

test.each([
  ["name === 'red-dark' || name === 'blue-dark'", 'name.startsWith(result)', ''],
  ["name === 'red-dark' || name === 'blue-dark'", "result === 'red'", 'Postcondition failed'],
  [
    "name === 'red-dark' || name === 'blue-dark' || name === 'green'",
    'name.startsWith(result)',
    'The value can be something other than "blue" or "red"',
  ],
])('a cast to literals is proved: requires %s, ensures %s', async (before, after, message) => {
  expect(
    await check(`/** @requires ${before}
 * @ensures ${after} */
export function base(name: string): 'red' | 'blue' { return name.split('-')[0] as 'red' | 'blue'; }`),
  ).toEqual(message ? { verified: [], messages: [message] } : { verified: ['base'], messages: [] });
});

test('a proved cast of a number, a boolean and an unknown value', async () => {
  expect(
    await check(`/** @requires n === 0 || n === 1
 * @ensures result === n */
export function a(n: number): 0 | 1 { return n as 0 | 1; }
/** @requires b */
export function b(b: boolean): true { return b as true; }
/** @requires x === 'a' || x === 0
 * @ensures result === x */
export function c(x: unknown): 'a' | 0 { return x as 'a' | 0; }
export function d(s: string): boolean { return (s === 'x' || s === 'y') && (s as 'x' | 'y') === 'x'; }`),
  ).toEqual({ verified: ['a', 'b', 'c', 'd'], messages: [] });
});

test('an array result has only the listed values', async () => {
  const { verified, messages } = await check(`
export function good(xs: readonly number[]): readonly (0 | 1)[] { return xs.map((x) => (x > 0 ? 1 : 0)); }
/** @ensures result.length === 1 */
export function bad(xs: readonly number[]): readonly (0 | 1)[] { return xs.map((x) => (x > 0 ? 1 : 0)); }`);
  expect({ verified, messages }).toEqual({ verified: ['good'], messages: ['Postcondition failed'] });
});

test('integers', async () => {
  const { verified, messages } = await check(`
/** @numeric int
 * @ensures result < 2 */
export function a(b: 0 | 1 | null): number { return b ?? 1; }
/** @numeric int */
export function b(n: number): number { return a(n && 1); }
/** @numeric int
 * @ensures result < 1 */
export function c(b: 0 | 1): number { return b; }
/** The type leaves out every integer but one, and the check assumes nothing.
 * @numeric int
 * @ensures result === 1 */
export function d(b: 0.5 | 1): number { return b; }`);
  expect({ verified, messages }).toEqual({
    verified: ['a', 'b'],
    messages: ['Postcondition failed', 'Postcondition failed'],
  });
});

test('types in comments, also for a class that calls the function', async () => {
  const { verified, messages } = await check(
    `
const T = { up: 1, down: 2 };
/** @typedef {'up' | 'down'} Dir */
/** @param {Dir} d
 * @returns {Dir} */
export function same(d) { return d; }
/** @param {'up' | 'down'} d
 * @returns {number}
 * @ensures result === 1 || result === 2 */
export function step(d) { return d === 'up' ? 1 : d === 'down' ? 2 : 3; }
/** @param {Array<0 | 1>} xs
 * @param {?keyof typeof T} [k]
 * @returns {0 | 1 | 2} */
export function key(xs, k) { return k === 'up' ? 1 : k === 'down' ? 2 : xs.length > 0 ? xs[0] : 0; }
export class A {
  /** @ensures this.side === 'left' */
  constructor() {
    /** @type {string} */
    this.side = 'left';
  }
  /** @param {('up'|'down')} d
   * @returns {number}
   * @ensures result === 1 || result === 2 */
  good(d) { return step(d); }
  /** @returns {number}
   * @ensures result === 3 */
  bad() { return step(/** @type {any} */ (this.side)); }
}`,
    '.js',
  );
  expect(messages).toEqual([call('step')]);
  expect(verified).toEqual(['same', 'step', 'key', 'A.constructor', 'A.good']);
});

describe('guards of checked exports', () => {
  test('test the values', async () => {
    const file = fixture(`${types}
export function some(b: 0.5 | 1): number { return b; }
export function big(b?: -1n | 1n | null): boolean { return b == null; }
export function field(o: { d: Dir }): number { return step(o.d); }
export function elements(xs: readonly Dir[]): number { return xs.length; }
export function records(rs: readonly { b: 0 | 1 | null }[]): number { return rs.length; }
export function bits(xs: readonly number[]): readonly (0 | 1)[] { return xs.map((x) => (x > 0 ? 1 : 0)); }
export function hash(s: '#return' | '#element'): '#return' | '#element' { return s; }`);
    const { outputs, diagnostics } = await compile([file], { checkedExports: true });
    expect(diagnostics).toEqual([]);
    const out = join(root, 'out.mjs');
    writeFileSync(out, outputs[0]!.javascript);
    const module = await import(/* @vite-ignore */ pathToFileURL(out).href);
    for (const [name, argument, wrong] of [
      ['step', 'up', 'left'],
      ['bit', -0, NaN],
      ['some', 0.5, 0.25],
      ['big', undefined, 0n],
      ['big', -1n, 2n],
      ['field', { d: 'down' }, { d: '' }],
      ['elements', ['up', 'down'], ['up', 'x']],
      ['records', [{ b: 0 }, { b: null }], [{ b: 0 }, { b: 2 }]],
      ['hash', '#return', 'return'],
    ] as const) {
      expect(() => module[name](argument)).not.toThrow();
      expect(() => module[name](wrong)).toThrow(name + ' precondition failed');
    }
    expect(module.bits([1, -1])).toEqual([1, 0]);
  });
});

test('angle bracket casts need the same literal proof as as-casts', async () => {
  await expectProofPair({
    source: `type Digit = 0 | 1 | 2;
    /** @requires value === 0 || value === 1 || value === 2
     * @ensures target: result === value */
    export function subject(value: number): Digit { return <Digit>value; }`,
    property: 'result === value',
    replacement: 'result !== 2',
    witness: { value: '2' },
  });
  expect(await check('export function f(n: number): 0 | 1 { return <0 | 1>n; }')).toEqual({
    verified: [],
    messages: ['The value can be something other than 0 or 1'],
  });
});
