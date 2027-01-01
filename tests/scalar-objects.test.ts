import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

// TypeScript lets a string, a number or another scalar have some object types (#3660).
const dir = resolve(mkdtempSync('scalar-objects-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let count = 0;
async function check(text: string, contractsOnly = false) {
  const file = join(dir, `case${count++}.ts`);
  writeFileSync(file, text);
  const compilerOptions = { lib: ['lib.es2022.d.ts'], types: [], strict: true };
  const { verified, diagnostics } = await verify([file], { compilerOptions, contractsOnly });
  return { verified, messages: diagnostics.map((d) => d.message) };
}

const isNumber = `
/** @ensures result === (typeof v === 'number') */
export function isNumber(v: unknown): boolean { return typeof v === 'number'; }
/** @ensures typeof result === 'number' */
export function first(v: object | number): number { return typeof v === 'object' || typeof v === 'function' ? 0 : v; }
export interface Fixed { toFixed(digits?: number): string }
export interface Long { length: number }
export interface Options { x?: number }
export interface Point { k: number; x?: number }
/** @ensures true */
export function same(v: Options): Options { return v; }
`;
// A string or a number can have each of these types.
const scalars = ['{ length: number }', '{ valueOf(): unknown }', 'Fixed', 'Long', 'Options', 'ArrayLike<string>'];
const functions = (type: string): [string, string][] => [
  ['a parameter', `f(v: ${type}): number { return first(v); }`],
  ['a nullable parameter', `f(v: ${type} | null): number { return v === null ? 0 : first(v); }`],
  ['a type parameter', `f<T extends ${type}>(v: T): number { return first(v); }`],
  ['a local of the type object', `f(v: ${type}): number { const o: object = v; return first(o); }`],
  ['a cast to object', `f(v: ${type}): number { return first(v as object); }`],
];
const fields = (type: string): [string, string][] => [
  ['a field', `f(v: { p: ${type} }): number { return first(v.p); }`],
  ['an array element', `f(v: readonly (${type})[]): number { const e = v[0]; return e === undefined ? 0 : first(e); }`],
  ['a destructured field', `f({ p }: { p: ${type} }): number { return first(p); }`],
  ['a local that is assigned', `f(v: ${type}): number { let o: ${type} = { length: 1 }; o = v; return first(o); }`],
];

test.each([...scalars.flatMap(functions), ...['{ length: number }', 'Long'].flatMap(fields)])(
  'does not take %s for an object: %s',
  async (_, code) => {
    const { verified, messages } = await check(
      `${isNumber}/** @ensures typeof result === 'number' */\nexport function ${code}`,
    );
    expect(verified.filter((name) => name.startsWith('f'))).toEqual(['first']);
    expect(messages).toContain('Precondition failed calling first');
  },
);

test('does not take the result of a function for an object', async () => {
  const { verified } = await check(
    `${isNumber}/** @ensures typeof result === 'number' */\nexport function f(v: Options): number { const o = same(v); return first(o); }`,
  );
  expect(verified).not.toContain('f');
});

test.each([
  ['a type with a required field', 'f(v: Point): boolean { return isNumber(v); }'],
  ['an array', 'f(v: readonly string[]): boolean { return isNumber(v); }'],
  ['a constant of the type object', 'f(v: Point): boolean { const o: object = v; return isNumber(o); }'],
  ['a new object', 'f(): boolean { const o: Options = { x: 1 }; return isNumber(o); }'],
  ['a field', 'f(v: { p: Point }): boolean { return isNumber(v.p); }'],
])('knows that %s is no number', async (_, code) => {
  const { verified, messages } = await check(`${isNumber}/** @ensures !result */\nexport function ${code}`);
  expect(messages).toEqual([]);
  expect(verified).toContain('f');
});

const types = `
interface Long { length: number }
interface Options { x?: number }
interface Point { k: number; x?: number }
class Empty {}
class Box { x?: number }
type Alias = { x?: number };
`;
const method = (type: string, body: string) => `${types}
export class C {
  private v: ${type} | null = null;
  private w: ${type} | null = null;
  set(v: ${type}): void { this.v = v; }
  /** @ensures result */
  f(${/\bn\b/.test(body) ? `n: ${type} | null` : ''}): boolean { ${body} }
}`;
const truth = expect.stringMatching(/^TypeScript accepts values such as '' and 0 for the type of this object/);
const itself = expect.stringMatching(/^TypeScript accepts NaN for the type of this object/);

const truths = [
  'return this.v === null || !!this.v;',
  'return this.v === null || (this.v ? true : false);',
  'if (this.v) return true; return this.v === null;',
  'return n === null || !!n;',
  'return Object.is(n || this.v, n ?? this.v);',
];
const open = ['Options', 'Empty', 'Box', 'Alias'];
test.each([...open, 'Long', '{ length: number }'].flatMap((type) => truths.slice(0, 2).map((body) => [type, body])))(
  'does not use %s as a condition in a method: %s',
  async (type, body) => {
    expect(await check(method(type!, body!))).toEqual({ verified: [], messages: [truth] });
  },
);
test.each(truths.slice(2))('does not use a nullable object as a condition: %s', async (body) => {
  const { verified, messages } = await check(method('Options', body));
  expect(verified).toEqual([]);
  expect(messages).toEqual([truth]);
});

test.each([
  ...open.map((type) => [type, 'this.w = this.v; return this.v === this.w;']),
  ...open.map((type) => [type, 'return n === n;']),
])('does not assume that %s equals itself: %s', async (type, body) => {
  const { verified, messages } = await check(method(type!, body!));
  expect(verified).toEqual([]);
  expect(messages).toEqual([itself]);
});

test('does not assume that an array element equals itself', async () => {
  const element = (type: string) => `
export interface Element ${type}
/** @ensures implies(a.length > 0, result === 0) */
export function f(a: readonly Element[]): number { return a.length > 0 ? a.indexOf(a[0]!) : 0; }
/** @ensures result */
export function g(a: readonly Element[]): boolean { return a[0] === a[0]; }`;
  expect(await check(element('{ x?: number }'))).toEqual({ verified: [], messages: [itself, itself] });
  // A string equals itself.
  expect(await check(element('{ length: number }'))).toEqual({ verified: ['f', 'g'], messages: [] });
});

test.each([
  ['Point', 'return this.v === null || !!this.v;'],
  ['Point', 'this.w = this.v; return this.v === this.w;'],
  ['Point', 'return n === null || !!n;'],
  ['{ k: number }', 'return this.v === null || !!this.v;'],
  ['Long', 'this.w = this.v; return this.v === this.w;'],
  ['Options', 'this.v = null; return this.v === null;'],
  ['Options', 'const v = this.v; return v === null || v.x === undefined || v.x !== undefined;'],
])('uses %s in a method: %s', async (type, body) => {
  expect(await check(method(type, body))).toEqual({ verified: ['C.f'], messages: [] });
});

test.each([
  'function call(v: Long) { return first(v); }',
  'function call<T extends Long>(v: T) { return first(v); }',
  'function call(v: Long) { const o: object = v; return first(o); }',
  'function call(v: Long) { const f = first; return f(v); }',
  'function call(v: Long) { return first(v as object); }',
  'function call(v: Long) { return first(v); } export const witness = call("abc");',
])('a scalar reaches an object parameter in unchecked code: %s', async (code) => {
  const { verified, messages } = await check(isNumber + code, true);
  expect(verified).not.toContain('first');
  expect(messages).toContainEqual(expect.stringContaining('can pass a scalar to first'));
});

test.each([
  'function call(v: Point) { return first(v); }',
  'function call(v: Fixed) { return first(v); }',
  'function call() { const v: Long = { length: 1 }; return first(v); }',
  'function call(v: number) { return first(v); }',
  'function call() { return first({}); }',
])('an unchecked argument fits the parameter: %s', async (code) => {
  const { verified, messages } = await check(isNumber + code, true);
  expect(verified, messages.join('\n')).toContain('first');
});

test('an unchecked call stops the proof of an object parameter alone', async () => {
  const { verified, messages } = await check(
    `
/** @ensures result */
export function real(v: object): boolean { return typeof v === 'object' || typeof v === 'function'; }
export function call(v: {length: number}) { return real(v); }`,
    true,
  );
  expect(verified).not.toContain('real');
  expect(messages).toContainEqual(expect.stringContaining('can pass a scalar to real'));
});
