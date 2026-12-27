import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { afterAll, expect, test } from 'vitest';
import { compile, verify } from '../packages/core/src/verify.js';
import { evaluate } from './adversarial-helpers.js';

const dir = mkdtempSync(join(tmpdir(), 'rattlescript-generic-record-calls-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let index = 0;
async function check(code: string) {
  const path = join(dir, `case${++index}.ts`);
  writeFileSync(path, code);
  const { verified, diagnostics } = await verify([path]);
  return { verified, messages: diagnostics.map((d) => d.message).join('\n') };
}

const int = "import type { int, uint8 } from '@rattlescript/core';\n";
/** Generic functions, each of which is proved for every type. */
const library = `${int}
interface P { readonly x: number; readonly y: number }
interface Item { readonly id: int; readonly name: string }
interface Keyed { readonly key: string; readonly n: number }
/** @ensures Object.is(result, x) */
export function identity<T>(x: T): T { return x; }
/** @ensures result === (a === b) */
export function same<T extends object>(a: T, b: T): boolean { return a === b; }
/** @ensures result === a */
export function left<T extends { readonly id: int }>(a: T, b: T): T { return a; }
/** @ensures (result === a || result === b) && result.id <= a.id && result.id <= b.id */
export function least<T extends { readonly id: int }>(a: T, b: T): T { return a.id <= b.id ? a : b; }
/** @ensures result === -1 || (0 <= result && result < items.length && items[result]!.key === key) */
export function indexByKey<T extends { readonly key: string }>(items: readonly T[], key: string): int {
  /** @invariant 0 <= i && i <= items.length */
  for (let i = 0; i < items.length; i++) if (items[i]!.key === key) return i;
  return -1;
}
/**
 * @requires xs.length > 0
 * @ensures Object.is(result, xs[0])
 */
export function head<T>(xs: readonly T[]): T { return xs[0]!; }
/** @ensures xs.length === 0 ? result === undefined : Object.is(result, xs[0]) */
export function first<T>(xs: readonly T[]): T | undefined { return xs.length === 0 ? undefined : xs[0]; }
/** @ensures result.length === xs.length */
export function copy<T>(xs: readonly T[]): T[] { return xs.slice(); }
/** @ensures Number.isSafeInteger(result) */
export function wholeId<T extends { readonly id: int }>(x: T): number { return x.id; }
/** @ensures Object.is(result, x.id) */
export function anyId<T extends { readonly id: number }>(x: T): number { return x.id; }
/**
 * @requires uintRange(n, 10)
 * @ensures result === item.id
 */
export function inlined(item: Item, n: number): number { return identity(item).id; }
`;
const callees = [
  'identity',
  'same',
  'left',
  'least',
  'indexByKey',
  'head',
  'first',
  'copy',
  'wholeId',
  'anyId',
  'inlined',
];
const caller = (code: string, ensures: string, requires = 'true') =>
  `${library}/**\n * @requires ${requires}\n * @ensures ${ensures}\n */\nexport function ${code}\n`;
/** The function `f` as Node runs it. */
const run = (source: string) =>
  evaluate(ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText, 'f').f;

const [one, two] = [
  { x: 1, y: 2, id: 2, name: 'one' },
  { x: 1, y: 2, id: 1, name: 'two' },
];
const keyed = [
  { key: 'a', n: 1 },
  { key: 'b', n: 2 },
];

// Each row: the function, a contract that holds, a contract that does not, arguments for which the wrong one is false in
// Node, and a precondition.
test.each<
  [string, string, string, string, unknown[], ((result: never, ...args: never[]) => boolean) | undefined, string?]
>([
  [
    'a field of the object that the function returns',
    'f(p: P): number { return identity(p).x; }',
    'Object.is(result, p.x)',
    'Object.is(result, p.y)',
    [one],
    (result: number, p: typeof one) => Object.is(result, p.y),
  ],
  [
    'the fields of a result with a name',
    'f(p: P): number { const r = identity(p); return r.x - r.y; }',
    'Object.is(result, p.x - p.y)',
    'Object.is(result, p.y - p.x)',
    [one],
    (result: number, p: typeof one) => Object.is(result, p.y - p.x),
  ],
  [
    'a field that is NaN',
    'f(p: P): number { return identity(p).x; }',
    'Number.isNaN(result)',
    'result === 0',
    [{ x: NaN, y: 0 }],
    (result: number) => result === 0,
    'Number.isNaN(p.x)',
  ],
  [
    'one object twice',
    'f(p: P): boolean { return same(p, p); }',
    'result',
    '!result',
    [one],
    (result: boolean) => !result,
  ],
  [
    'two objects, where the same object has the same fields',
    'f(p: P, q: P): boolean { return same(p, q); }',
    'implies(result, Object.is(p.x, q.x) && Object.is(p.y, q.y))',
    'implies(Object.is(p.x, q.x) && Object.is(p.y, q.y), result)',
    [one, two],
    (result: boolean) => result,
  ],
  [
    'another field of a wider object, where the contract says which argument the result is',
    'f(a: Item, b: Item): string { return left(a, b).name; }',
    'result === a.name',
    'result === b.name',
    [one, two],
    (result: string, _: typeof one, b: typeof two) => result === b.name,
  ],
  [
    'another field of a wider object, where the result is either argument',
    'f(a: Item, b: Item): string { return least(a, b).name; }',
    'result === a.name || result === b.name',
    'result === a.name',
    [one, two],
    (result: string, a: typeof one) => result === a.name,
  ],
  [
    'a field that the constraint declares',
    'f(a: Item, b: Item): int { return least(a, b).id; }',
    'result <= a.id && result <= b.id',
    'result === a.id',
    [one, two],
    (result: number, a: typeof one) => result === a.id,
  ],
  [
    'a result that another call gets',
    'f(a: Item, b: Item): string { const r = identity(a); return left(identity(r), b).name; }',
    'result === a.name',
    'result === b.name',
    [one, two],
    (result: string, _: typeof one, b: typeof two) => result === b.name,
  ],
  [
    'a called function that runs its body in the caller',
    'f(a: Item, item: Item): number { const r = identity(a); return r.id === a.id ? inlined(item, 1) : 0; }',
    'result === item.id',
    'result === a.id',
    [one, two],
    (result: number, a: typeof one) => result === a.id,
  ],
  [
    'an array of objects',
    'f(items: readonly Keyed[], key: string): int { return indexByKey(items, key); }',
    'result === -1 || (0 <= result && result < items.length && items[result]!.key === key)',
    'result === -1 || (0 <= result && result < items.length && items[result]!.key !== key)',
    [keyed, 'b'],
    (result: number, items: typeof keyed, key: string) => result === -1 || items[result]!.key !== key,
  ],
  [
    'an object of an array of objects',
    'f(items: readonly Keyed[]): string { const h = head(items); return h.key; }',
    'result === items[0]!.key',
    'result === items[1]!.key',
    [keyed],
    (result: string, items: typeof keyed) => result === items[1]!.key,
    'items.length > 1',
  ],
  [
    'no object of an empty array',
    'f(items: readonly Keyed[]): boolean { return first(items) === undefined; }',
    'result === (items.length === 0)',
    'result',
    [keyed],
    (result: boolean) => result,
  ],
])('a call gives a type parameter %s', async (_, code, right, wrong, args, holds, requires) => {
  expect(await check(caller(code, right, requires))).toEqual({ verified: [...callees, 'f'], messages: '' });
  const twin = caller(code, wrong, requires);
  const { verified, messages } = await check(twin);
  expect(verified).toEqual(callees);
  expect(messages).toContain('Postcondition failed');
  const f = run(twin.replace(int, ''));
  expect((holds as (...all: unknown[]) => boolean)(f(...args), ...args)).toBe(false);
});

test('two objects with equal fields are not known to be one object, or two', async () => {
  for (const ensures of ['result', '!result']) {
    const wrong = caller(
      'f(p: P, q: P): boolean { return same(p, q); }',
      ensures,
      'Object.is(p.x, q.x) && Object.is(p.y, q.y)',
    );
    const { verified, messages } = await check(wrong);
    expect(verified).toEqual(callees);
    expect(messages).toContain('Postcondition failed');
    const f = run(wrong.replace(int, ''));
    expect(ensures === 'result' ? f(one, { ...one }) : !f(one, one)).toBe(false);
  }
});

test.each([
  ['its other argument', 'return b;'],
  ['a copy', 'return { ...a };'],
])('a function that returns %s with equal fields does not return its argument', async (_, body) => {
  const wrong = `${int}/**\n * @requires a.id === b.id\n * @ensures result === a\n */
export function f<T extends { readonly id: int }>(a: T, b: T): T { ${body} }\n`;
  const { verified, messages } = await check(wrong);
  expect(verified).toEqual([]);
  expect(messages).not.toBe('');
  const [a, b] = [{ id: 1 }, { id: 1 }];
  expect(run(wrong.replace(int, ''))(a, b)).not.toBe(a);
});

test('nothing follows from the two objects of an array for the result of a search', async () => {
  const { verified, messages } = await check(
    caller(
      'f(items: readonly Keyed[], key: string): int { return indexByKey(items, key); }',
      'result === 7',
      'items.length === 2 && items[0]!.key !== items[1]!.key',
    ),
  );
  expect(verified).toEqual(callees);
  expect(messages).toContain('Postcondition failed');
});

const one$ = (what: string, parameter: string, why: string) =>
  `${what} cannot be a value of the type parameter T of ${parameter}, because ${why}. Only an object with required fields of type number, int, bigint, boolean or string can be one: a parameter, or the result of such a call in a const`;
const fields = 'one of its fields is optional, an object or an array, or has a literal type or one such as uint8';

test.each([
  [
    'a new object',
    'f(): number { return identity({ x: 1, y: 2 }).x; }',
    one$('{ x: 1, y: 2 }', 'identity', 'it is not the name of a record parameter'),
  ],
  [
    'an element',
    'f(xs: readonly P[]): number { return xs.length > 0 ? identity(xs[0]!).x : 0; }',
    one$('xs[0]!', 'identity', 'it is not the name of a record parameter'),
  ],
  [
    'a name for an element',
    'f(xs: readonly P[]): number { if (xs.length === 0) return 0; const e = xs[0]!; return identity(e).x; }',
    one$('e', 'identity', 'it is an object of an array'),
  ],
  [
    'an object with an optional field',
    'f(p: { readonly x?: number }): number { return identity(p).x ?? 0; }',
    one$('p', 'identity', fields),
  ],
  [
    'an object with a field of a literal type',
    "f(p: { readonly kind: 'a' | 'b' }): string { return identity(p).kind; }",
    one$('p', 'identity', fields),
  ],
  [
    'an object with a field of a numeric type',
    'f(p: { readonly n: uint8 }): number { return identity(p).n; }',
    one$('p', 'identity', fields),
  ],
  [
    'an object with an object in a field',
    'f(p: { readonly at: P }): number { return identity(p).at.x; }',
    one$('p', 'identity', fields),
  ],
  [
    'a union with a tag',
    "f(s: { readonly kind: 'c'; readonly r: number } | { readonly kind: 's'; readonly side: number }): string { return identity(s).kind; }",
    one$('s', 'identity', fields),
  ],
  [
    'an object that can be null',
    'f(p: P | null): number { return p === null ? 0 : identity(p).x; }',
    one$('p', 'identity', 'it can be null or undefined'),
  ],
  [
    'an array of objects as one value',
    'f(ps: readonly P[]): number { return identity(ps).length; }',
    one$('ps', 'identity', 'it is an array of objects'),
  ],
  [
    'an array of objects that the function made',
    'f(ps: readonly P[]): boolean { const qs = ps.filter((p) => p.x > 0); return first(qs) === undefined; }',
    'The objects of qs cannot be values of the type parameter T of first, because the array is not a parameter. Only the objects of a parameter can be, if they have required fields of type number, int, bigint, boolean or string',
  ],
  [
    'a result that can be undefined, under a name',
    'f(ps: readonly P[]): number { const r = first(ps); return r === undefined ? 0 : r.x; }',
    'The result of this call is an object that a type parameter stands for, and it can be undefined. Only a result that is always an object is supported there',
  ],
  [
    'a field of a result that can be undefined',
    'f(ps: readonly P[]): number { return first(ps)!.x; }',
    'Cannot read x of the result of first, which is a value of its type parameter T. Only a required field of type number, int, bigint, boolean or string of a result that is always one object can be read',
  ],
  [
    'an element of an array of objects as one value',
    'f(ps: readonly P[]): number { return identity(ps)[0]!.x; }',
    one$('ps', 'identity', 'it is an array of objects'),
  ],
  [
    'a result that is an array',
    'f(ps: readonly P[]): number { return copy(ps).length; }',
    'copy returns an array of a type parameter that this call gives an object. Only a result that is one object, or no object, is supported there',
  ],
  [
    'a result in a let',
    'f(p: P): number { let r = identity(p); return r.x; }',
    'A name for an object that a type parameter stands for must be const',
  ],
  [
    'a comparison of the result',
    'f(p: P, q: P): boolean { const r = identity(p); return r === q; }',
    'Pass a record directly to a verified function or read its fields by name',
  ],
  [
    'a result that the function returns',
    'f(p: P): P { return identity(p); }',
    'Expected an element of an array of objects. To return a new object, declare the return type inline with readonly fields, as in { readonly x: number }',
  ],
  [
    'an object with an integer and one with a number in the same field',
    'f(a: { readonly id: int }, b: { readonly id: number }): number { return same(a, b) ? 1 : 0; }',
    'The arguments give the type parameter T of same objects of different types. Declare them with one type, or with the same fields of the same types',
  ],
  [
    'an object with more fields than the other',
    'f(a: Item, b: { readonly id: int }): number { return left(a, b).id; }',
    'The arguments give the type parameter T of left objects of different types. Declare them with one type, or with the same fields of the same types',
  ],
  [
    'an object whose field is a number where the type parameter declares an integer',
    'f(p: { readonly id: number }): number { return wholeId(p); }',
    'The type parameter T of wholeId declares the field id as int, but the object of this call declares it as number. Declare id with the same type in both',
  ],
  [
    'an object whose field is an integer where the type parameter declares a number',
    'f(p: { readonly id: int }): number { return anyId(p); }',
    'The type parameter T of anyId declares the field id as number, but the object of this call declares it as int. Declare id with the same type in both',
  ],
])('rejects %s for a type parameter', async (_, code, message) => {
  expect(await check(caller(code, 'true'))).toEqual({ verified: callees, messages: message });
});

test('an object with a number in a field would break what is known of one with an integer there', () => {
  const wrong = `/** @ensures result === a || result === b */
export function either<T extends object>(a: T, b: T): T { return b; }
export function f(a: { readonly v: number }, b: { readonly v: number }): number { return either(a, b).v; }`;
  expect(Number.isSafeInteger(run(wrong)({ v: 1 }, { v: 0.5 }))).toBe(false);
});

test('a number in a field that the type parameter declares as an integer would break the contract', () => {
  const wrong = caller('f(p: { readonly id: number }): number { return wholeId(p); }', 'Number.isSafeInteger(result)');
  expect(Number.isSafeInteger(run(wrong.replace(int, ''))({ id: 0.5 }))).toBe(false);
});

// The fields of an object for a type parameter are read once, so no function that gives one may change an object.
test.each([
  ['changes the object', 'f(p: { x: number }): number { const r = identity(p); p.x = 1; return r.x; }'],
  [
    'calls a function that changes an object',
    'f(p: { x: number }, q: { x: number }): number { const r = identity(p); set(q); return r.x; }',
  ],
])('rejects a function that gives a type parameter an object and %s', async (_, code) => {
  const { verified, messages } = await check(
    `${caller(code, 'Object.is(result, p.x)')}/** @ensures q.x === 1 */\nexport function set(q: { x: number }): void { q.x = 1; }\n`,
  );
  expect(verified).not.toContain('f');
  expect(messages).toContain('Unverified callee identity');
});

test('checked exports refuse a function that gives a type parameter an object', async () => {
  const path = join(dir, 'guarded.ts');
  writeFileSync(path, caller('f(p: P): number { return identity(p).x; }', 'Object.is(result, p.x)'));
  const { diagnostics, outputs } = await compile([path], { checkedExports: true });
  expect(outputs).toEqual([]);
  expect(diagnostics.map((d) => d.message)).toContain(
    'Checked exports cannot check the fields of a value of a type parameter. Declare the parameter with the object type itself',
  );
});
