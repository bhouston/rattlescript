import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { compile, verify } from '../packages/core/src/verify.js';

const root = mkdtempSync(join(tmpdir(), 'verifyscript-index-signatures-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let count = 0;
function save(source: string, extension = '.ts') {
  const file = join(root, `m${count++}${extension}`);
  writeFileSync(file, source);
  return file;
}
async function check(source: string, extension?: string) {
  const { verified, diagnostics } = await verify([save(source, extension)]);
  return { verified, messages: diagnostics.map((d) => d.message) };
}

const types = `import { forall } from '@verifyscript/core';
type Text = Record<string, string>;
type Sides = { [key in 'a' | 'b']: string };
type License = { name: string; url?: string } & { [key: \`x-\${string}\`]: unknown };
interface Link { rel: string; [key: string]: unknown }
interface Page { title: string; attrs: { [key: string]: string } }
`;
const one = (param: string, body: string, post = 'true', result = 'string') =>
  check(`${types}/** @ensures ${post} */\nexport function f(${param}): ${result} { ${body} }`);

describe('reads of a literal key', () => {
  test.each([
    ["r: Pick<License, 'name'>", 'return r.name;', 'result === r.name'],
    ['r: Text', "return r.a ?? '';", "r.a === undefined ? result === '' : result === r['a']"],
    ['r: Text', "return r['a'] === undefined ? '' : r.a;", "r.a === undefined ? result === '' : result === r.a"],
    ['r: { [key: string]: string }', "if (r.a) return r.a; return 'x';", "result !== ''"],
    ['r: Text', "const a = r.a; if (a === undefined) return 'x'; return a;", 'r.a === undefined || result === r.a'],
    ['r: Text', "const { a } = r; return a ?? 'x';", "r.a !== undefined || result === 'x'"],
    ["{ a = 'x' }: Text", 'return a;', 'result === a'],
    ['r: Readonly<Text>', "return r.a ?? '';", 'r.a === undefined || result === r.a'],
    ["r: Record<'a' | 'b', string>", 'return r.a;', 'result === r.a'],
    ["r: { [key in 'a' | 'b']: string }", 'return r.a;', 'result === r.a'],
    ['r: Sides', 'return r.a;', 'result === r.a'],
    ['r: { readonly s: Sides }', 'return r.s.b;', 'result === r.s.b'],
    ['{ a }: Sides', 'return a;', 'result === a'],
    ['r: Partial<Sides>', "return r.a ?? 'x';", "r.a !== undefined || result === 'x'"],
    ["r: { [key in 'a']?: string }", "return r.a ?? 'x';", "r.a !== undefined || result === 'x'"],
    ['r: { [key in string]: string }', "return r.a ?? 'x';", "r.a !== undefined || result === 'x'"],
    ['l: Link', 'return l.rel;', 'result === l.rel'],
    ['l: Link', "return typeof l.b === 'string' ? l.b : '';", "typeof l.b === 'string' || result === ''"],
    ['p: Page', 'return p.attrs.id ?? p.title;', 'p.attrs.id !== undefined || result === p.title'],
    ['{ attrs: { id }, title }: Page', 'return id ?? title;', 'id !== undefined || result === title'],
    ['{ attrs }: Page', "return attrs.id ?? 'x';", "attrs.id !== undefined || result === 'x'"],
    ['r: Text | null', "return r?.a ?? '';", "r !== null || result === ''"],
    ['r: Text', "return typeof r.a === 'string' ? r.a : '';", "r.a === undefined ? result === '' : result === r.a"],
    ['r: Text', "if (typeof r.a !== 'string') return ''; return r.a;", "result === (r.a ?? '')"],
    ['r: Text', "return typeof r.a === 'undefined' ? 'x' : r.a;", "result === (r.a ?? 'x')"],
    [
      'r: Text',
      "const t = typeof r.a; return t === 'undefined' ? 'x' : 'y';",
      "(r.a === undefined) === (result === 'x')",
    ],
    [
      'r: Text',
      "const a = r.a; if (typeof a === 'string') return a; return a === undefined ? 'x' : 'y';",
      "result === (r.a ?? 'x')",
    ],
    ["r: Pick<Record<'a' | 'b', string>, 'a'>", 'return r.a;', 'result === r.a'],
    ["r: Omit<Record<'a' | 'b', string>, 'b'>", 'return r.a;', 'result === r.a'],
    ["r: Required<Partial<Record<'a', string>>>", 'return r.a;', 'result === r.a'],
    ["r: Pick<{ x: string; [key: string]: string }, 'a'>", 'return r.a;', 'result === r.a'],
    ["r: Omit<Text, 'b'>", "return r.a ?? 'x';", "r.a !== undefined || result === 'x'"],
  ])('%s with %s', async (param, body, post) => {
    expect(await one(param, body, post)).toEqual({ verified: ['f'], messages: [] });
    expect(await one(param, body, `!(${post})`)).toEqual({ verified: [], messages: ['Postcondition failed'] });
  });

  test.each([
    ['r: Text', 'return r.a;', 'r.a can be undefined'],
    ['r: Text', 'return r.a!;', 'r.a can be undefined'],
    ['r: Text', "return r.a === undefined ? '' : r.b;", 'r.b can be undefined'],
    ['r: Text', 'const { a } = r; return a;', 'a can be undefined'],
    ['{ a }: Text', 'return a;', 'a can be undefined'],
    ['p: Page', 'return p.attrs.id;', 'p.attrs.id can be undefined'],
    ["r: Partial<Record<'a', string>>", 'return r.a!;', 'r.a can be undefined'],
    ["r: Partial<Pick<Record<'a' | 'b', string>, 'a'>>", 'return r.a!;', 'r.a can be undefined'],
    ["r: Readonly<Partial<Record<'a', string>>>", 'return r.a!;', 'r.a can be undefined'],
    ["r: Omit<Text, 'b'>", 'return r.a;', 'r.a can be undefined'],
    ["r: { [key in 'a']?: string }", 'return r.a!;', 'r.a can be undefined'],
    ['r: { [key in string]: string }', 'return r.a;', 'r.a can be undefined'],
    ["r: { [key in 'a']: string | undefined }", 'return r.a!;', 'r.a can be undefined'],
    ["r: Required<Record<'a', string | undefined>>", 'return r.a!;', 'can be undefined'],
    ['r: Text', "return typeof r.a === 'string' ? r.b : '';", 'r.b can be undefined'],
    ['r: Text', "const a = r.a; if (typeof a === 'string') return a; return a;", 'a can be undefined'],
    ['l: Link', 'return l.b as string;', 'l.b can be something other than string'],
    ['r: Record<string, any>', 'return r.a;', 'Expected string, got a value that can have another type'],
  ])('%s needs a test before %s', async (param, body, message) => {
    const { verified, messages } = await one(param, body);
    expect(verified).toEqual([]);
    expect(messages).toEqual([expect.stringContaining(message)]);
  });

  test('a type with null or undefined of its own', async () => {
    const f = (type: string, post: string) =>
      one(`r: Record<string, ${type}>`, 'return r.a === undefined;', post, 'boolean');
    for (const type of ['string', 'string | null', 'string | undefined', 'string | null | undefined']) {
      expect(await f(type, 'result === (r.a === undefined)')).toEqual({ verified: ['f'], messages: [] });
      expect((await f(type, '!result')).messages).toEqual(['Postcondition failed']);
    }
    expect((await f('string | null', 'result === (r.a == null)')).messages).toEqual(['Postcondition failed']);
    expect((await one('r: Record<string, string | null>', "return r.a === null ? '' : r.a;")).messages).toEqual([
      'r.a can be undefined',
    ]);
  });

  const inherited = (key: string) => `Every object has a member ${key}, which a read gives where the key is missing`;
  test.each([
    ['r: Text', "return r.toString === undefined ? '' : 'x';", inherited('toString')],
    ['r: Text', "return r['constructor'] === undefined ? '' : 'x';", inherited('constructor')],
    ['r: Text', "const { valueOf: q } = r; return '';", inherited('valueOf')],
    ['{ valueOf: q }: Text', "return '';", inherited('valueOf')],
    ['r: Text', "return r.__proto__ ?? '';", 'The key "__proto__" is unsupported'],
    ['r: Text', "return r['a-b'] ?? '';", 'The key "a-b" is unsupported'],
    ['r: Text, k: string', "return r[k] ?? '';", 'Read record fields by name'],
    ['r: Text', "return Object.hasOwn(r, 'a') ? '' : 'x';", 'Unsupported library method ObjectConstructor.hasOwn'],
    ['r: Text', "r.a = 'x'; return '';", 'Object parameter r.a is changed here'],
    ['r: Text', "delete r.a; return '';", 'Object parameter r.a is changed here'],
    ['r: Text | null', "return r ? '' : 'x';", "TypeScript accepts values such as '' and 0"],
    ['r: { [key: number]: string }', "return (r as any).a ?? '';", 'Unsupported'],
    ['r: Record<string, { b: string }>', 'return r.a!.b;', 'r.a can be undefined'],
    ['r: Record<string, string[]>', 'return r.a![0]!;', 'r.a can be undefined'],
    ['l: { get a(): string; [key: string]: unknown }', 'return l.a;', 'Expected a data field'],
    ['l: { a(): string; [key: string]: unknown }', 'return l.a();', 'is a function of an object parameter'],
    ['r: Text[]', "return r[0]!.a ?? '';", 'Index signatures are unsupported here'],
  ])('rejects %s in %s', async (param, body, message) => {
    const { verified, messages } = await one(param, body);
    expect(verified).toEqual([]);
    expect(messages.join('\n')).toContain(message);
  });

  test('an unread key does not stop the function', async () => {
    const { verified, messages } = await check(`${types}export function f(r: Text): bigint { return 1n; }
export function g(r: Text): bigint { return f(r); }
export function h(p: Page): string { return p.title; }
export function i(): bigint { return f({ a: 'x' }) + f({}); }`);
    expect({ verified, messages }).toEqual({ verified: ['f', 'g', 'h', 'i'], messages: [] });
  });
});

describe('keys that are read elsewhere', () => {
  test.each([
    ['a contract', '@requires r.a !== undefined && r.a > 0n', 'return 1n;'],
    [
      'a callback',
      '@requires r.a !== undefined && r.a > 0n && xs.every((x) => r.b === undefined || x > r.b)',
      'return 1n;',
    ],
    [
      'a quantifier',
      '@requires r.a !== undefined && r.a > 0n && forall(0, xs.length, (i) => xs[i] > r.a!)',
      'return 1n;',
    ],
  ])('%s', async (_, clause, body) => {
    const { verified, messages } = await check(`${types}/** ${clause} */
export function f(r: Record<string, bigint>, xs: readonly bigint[]): bigint { ${body} }
export function good(xs: readonly bigint[]): bigint { return xs.length === 0 ? f({ a: 1n }, xs) : 0n; }
export function absent(xs: readonly bigint[]): bigint { return xs.length === 0 ? f({}, xs) : 0n; }
export function wrong(xs: readonly bigint[]): bigint { return xs.length === 0 ? f({ a: 0n }, xs) : 0n; }`);
    expect(verified).toEqual(['f', 'good']);
    expect(messages).toEqual(['Precondition failed calling f', 'Precondition failed calling f']);
  });
  test('a callback in the body', async () => {
    const f = (post: string) =>
      one(
        'r: Record<string, bigint>, xs: readonly bigint[]',
        'return xs.every((x) => x > (r.a ?? 0n));',
        post,
        'boolean',
      );
    expect((await f('xs.length > 0 || result')).verified).toEqual(['f']);
    expect((await f('result')).messages).toEqual(['Postcondition failed']);
  });

  // `f` reads a, and only the functions that it calls read the others.
  const cycle = (post: string) =>
    `/** @requires n >= 0n
 * @decreases n
 * @ensures ${post} */
export function f(r: Record<string, bigint>, n: bigint): bigint { return n === 0n ? (r.a ?? 1n) : g(r, n - 1n); }
/** @requires n >= 0n
 * @decreases n
 * @ensures r.a !== undefined || r.b !== undefined || result === 1n */
export function g(r: Record<string, bigint>, n: bigint): bigint { return n === 0n ? (r.b ?? 1n) : f(r, n - 1n); }`;
  test('functions that call each other', async () => {
    const good = cycle('r.a !== undefined || r.b !== undefined || result === 1n');
    expect(await check(good)).toEqual({ verified: ['f', 'g'], messages: [] });
    expect((await check(cycle('r.a !== undefined || result === 1n'))).messages).toContain('Postcondition failed');
  });
  test('a cycle that swaps two objects', async () => {
    const source = `interface Two { p: Record<string, bigint>; q: Record<string, bigint> }
/** @requires n >= 0n
 * @decreases n
 * @ensures t.p.x !== undefined || t.q.x !== undefined || result === 1n */
export function f(t: Two, n: bigint): bigint { return n === 0n ? (t.p.x ?? 1n) : f({ p: t.q, q: t.p }, n - 1n); }`;
    expect(await check(source)).toEqual({ verified: ['f'], messages: [] });
    expect((await check(source.replace(' || t.q.x !== undefined', ''))).messages).toEqual(['Postcondition failed']);
  });
  test('a recursive type', async () => {
    const { messages } = await check(`type T = { [key: string]: T };
export function f(t: T): bigint { return t.a === undefined ? 1n : f(t.a) + f(t.b!); }`);
    expect(messages).toEqual(['Recursive record types are unsupported']);
  });
});

const callee = `${types}/** @ensures r.a === undefined ? result === '' : result === r.a */
export function g(r: Text): string { return r.a ?? ''; }
/** @ensures p.attrs.a === undefined || result === p.attrs.a */
export function deep(p: Page): string { return g(p.attrs); }
/** @ensures typeof r.a === 'string' || result === '' */
export function open(r: Record<string, unknown>): string { return typeof r.a === 'string' ? r.a : ''; }
`;
const call = async (param: string, body: string, post = 'true') => {
  const { verified, messages } = await check(
    `${callee}/** @ensures ${post} */\nexport function f(${param}): string { ${body} }`,
  );
  return { ok: verified.includes('f'), messages };
};
describe('calls', () => {
  test.each([
    ['', "return g({ a: 'q', b: 'z' });", "result === 'q'"],
    ['', "return g({ b: 'z' });", "result === ''"],
    ['r: Text', 'return g(r);', 'r.a === undefined || result === r.a'],
    ['r: { a: string }', 'return g({ a: r.a });', 'result === r.a'],
    ['p: Page', 'return deep({ title: p.title, attrs: p.attrs });', 'p.attrs.a === undefined || result === p.attrs.a'],
    [
      'p: Page',
      "const { attrs } = p; return deep({ attrs, title: '' });",
      'p.attrs.a === undefined || result === p.attrs.a',
    ],
    ['r: Text', 'return open(r);', "r.a !== undefined || result === ''"],
    ['', 'return open({ a: 1n });', "result === ''"],
    [
      'r: Record<string, any>',
      "if (typeof r.a !== 'string') return ''; return g(r);",
      "typeof r.a === 'string' || result === ''",
    ],
  ])('%s with %s', async (param, body, post) => {
    expect(await call(param, body, post)).toEqual({ ok: true, messages: [] });
    expect(await call(param, body, `!(${post})`)).toEqual({ ok: false, messages: ['Postcondition failed'] });
  });

  const lacks = 'The type of the argument needs a field a of a supported type';
  test.each([
    // The object can have the key, although its type does not say so.
    ['r: { b: string }', 'return g(r);', lacks],
    ['r: { b: string; get a(): string }', 'return g(r);', lacks],
    ['r: { b: string; a(): string }', 'return open(r);', lacks],
    ['r: Record<string, any>', 'return g(r);', 'r.a can be something other than string or undefined'],
    ['r: Text', 'return g({ ...r });', 'Expected a named data field'],
    ['k: string', "return g({ [k]: 'x' });", 'Expected a named data field'],
    ['', "return g({ get a() { return 'x'; } });", 'Expected a named data field'],
    ['r: Text', 'return g({ __proto__: r } as unknown as Text);', 'Expected a record parameter'],
  ])('%s cannot pass with %s', async (param, body, message) => {
    const { ok, messages } = await call(param, body);
    expect(ok).toBe(false);
    expect(messages.join('\n')).toContain(message);
  });
});

// Without a key that the called function reads, no input stands for the object.
describe('an object that can be missing where the called function reads no key', () => {
  const source = (param: string, body: string) => `type Row = { a: string; at: { b: string } };
/** @ensures result === (r !== undefined) */
export function there(r: Record<string, string> | undefined): boolean { return r !== undefined; }
export function any(r: Record<string, string>): boolean { return true; }
/** @ensures result === (r !== undefined) */
export function row(r: { a: string } | undefined): boolean { return r !== undefined; }
/** @ensures result */
export function f(${param}): boolean { ${body} }`;
  const outside = 'Array index out of bounds';
  test.each([
    ['xs: readonly { a: string }[]', 'return there(xs[5]);', 'Postcondition failed'],
    ['xs: readonly { a: string }[]', 'return any(xs[5]!) && there({});', outside],
    ['xs: readonly { a: string }[]', 'return row(xs[5]);', 'Postcondition failed'],
    ['xs: readonly { a: string }[]', "return there(xs.find((x) => x.a === 'q'));", 'Postcondition failed'],
    ['xs: readonly Row[]', 'return there(xs[5]!.at);', outside],
    ['r: Row | null', 'return there(r!.at);', 'r can be null'],
    ['r: Record<string, string> | undefined', 'return any(r!) && there({});', 'r can be undefined'],
    ['r: Record<string, string> | undefined', 'return there(r);', 'Postcondition failed'],
  ])('%s fails with %s', async (param, body, message) => {
    expect(await check(source(param, body))).toEqual({ verified: ['there', 'any', 'row'], messages: [message] });
  });
  test.each([
    ['xs: readonly { a: string }[]', 'return xs.length > 5 ? there(xs[5]) && any(xs[5]!) : true;'],
    ['r: Row | null', 'return r === null || there(r.at);'],
    ['r: Record<string, string> | undefined', 'return r === undefined || (there(r) && any(r));'],
  ])('%s passes with %s', async (param, body) => {
    expect(await check(source(param, body))).toEqual({ verified: ['there', 'any', 'row', 'f'], messages: [] });
  });
});

describe('an argument that can be missing', () => {
  const source = (param: string, body: string, post: string) => `import type { int } from '@verifyscript/core';
interface User { id: bigint; name: string }
/** @ensures u === undefined ? result === 'none' : result === u.name */
export function label(u: User | undefined): string { return u === undefined ? 'none' : u.name; }
/** @ensures s === undefined ? result === 'x' : result === s */
export function so(s?: string): string { return s ?? 'x'; }
/** @ensures u === null ? result === 'null' : result === u.name */
export function orNull(u: User | null = null): string { return u === null ? 'null' : u.name; }
/** @ensures result === s */
export function given(s = 'd'): string { return s; }
/** @ensures result === u.name */
export function name(u: User): string { return u.name; }
/** @requires i >= 0
 * @ensures result >= 0 */
export function at(i: int): int { return i; }
/** @ensures result === i */
export function same(i: int): int { return i; }
/** @ensures result === x */
export function field({ x = 'd' }: { x?: string | null }): string | null { return x; }
/** @ensures result === p.u.name */
export function inner(p: { u: User }): string { return p.u.name; }
/** @ensures ${post} */
export function f(${param}): string { ${body} }`;
  const helpers = ['label', 'so', 'orNull', 'given', 'name', 'at', 'same', 'field', 'inner'];
  const us = 'us: readonly User[]';
  const r = 'r: Record<string, string>';
  test.each([
    [us, 'return label(us[0]);', "result === (us.length > 0 ? us[0].name : 'none')"],
    [us, 'return label(us.find((u) => u.id > 1n));', "us.some((u) => u.id > 1n) || result === 'none'"],
    [us, 'const u = us.find((x) => x.id > 1n); return label(u);', "us.some((x) => x.id > 1n) || result === 'none'"],
    [r, 'return so(r.a);', "result === (r.a ?? 'x')"],
    [r, "return Boolean(r.a) ? 'y' : 'n';", "(r.a === undefined || r.a === '') === (result === 'n')"],
    ['', 'return orNull(undefined);', "result === 'null'"],
    ['', 'return given(undefined);', "result === 'd'"],
    ['', 'return given((undefined));', "result === 'd'"],
    ['', "return field({ x: undefined }) ?? 'n';", "result === 'd'"],
    ['', "return field({ x: null }) ?? 'n';", "result === 'n'"],
    // A call gives a new value each time, so the index is evaluated once.
    [us, 'return label(us[at(7)]);', "us.length > 0 || result === 'none'"],
    [us, 'const s = label(us[at(7)]); return s;', "us.length > 0 || result === 'none'"],
    [`c: boolean, ${r}`, "return so(c ? r.a : 'k');", "result === (c ? (r.a ?? 'x') : 'k')"],
    [`c: boolean, ${r}`, "return (c ? undefined : r.a) ?? 'k';", "result === (c ? 'k' : (r.a ?? 'k'))"],
    [r, "return (r.a && 'x') || 'y';", "result === (r.a ? 'x' : 'y')"],
    [r, "const y: string | undefined = r.a; return y ?? 'x';", "result === (r.a ?? 'x')"],
    [r, 'const y: string | undefined = r.a; return so(y);', "result === (r.a ?? 'x')"],
    [
      `c: boolean, ${r}`,
      "let y: string | undefined = r.a; if (c) y = r.b; return y ?? 'x';",
      "result === ((c ? r.b : r.a) ?? 'x')",
    ],
    [
      'r: Record<string, string | null>',
      "const y = r.a; if (y === null) return 'n'; return so(y);",
      "result === (r.a === null ? 'n' : (r.a ?? 'x'))",
    ],
    // An argument that chooses between objects.
    [
      `c: boolean, ${us}`,
      'return label(c ? us[0] : undefined);',
      "result === (c && us.length > 0 ? us[0].name : 'none')",
    ],
    [us, 'return label(us[0] ?? undefined);', "result === (us.length > 0 ? us[0].name : 'none')"],
    [us, 'return label((us[at(7)] ?? undefined));', "us.length > 0 || result === 'none'"],
    ['u: User | undefined, d: User', 'return label(u ?? d);', 'result === (u === undefined ? d.name : u.name)'],
    ['u: User | null, d: User', 'return name(u ?? d);', 'result === (u === null ? d.name : u.name)'],
    ['a: User, b: User', "return name(a.name === 'x' ? b : a);", "result === (a.name === 'x' ? b.name : a.name)"],
    [
      'a: User, c: boolean, d: boolean',
      "return orNull(c ? a : d ? { id: 1n, name: 'l' } : null);",
      "result === (c ? a.name : d ? 'l' : 'null')",
    ],
    ['a: User, c: boolean', 'return orNull(c ? a : undefined);', "result === (c ? a.name : 'null')"],
    ['a: User, b: User, c: boolean', 'return inner({ u: c ? a : b });', 'result === (c ? a.name : b.name)'],
    [
      `${us}, i: int`,
      "if (i < 0 || i >= us.length) return ''; return inner({ u: us[same(i)]! });",
      "result === (i < 0 || i >= us.length ? '' : us[i].name)",
    ],
    // Nothing reads the local.
    [r, "const y = r.a; return 'k';", "result === 'k'"],
  ])('%s with %s', async (param, body, post) => {
    expect(await check(source(param, body, post))).toEqual({ verified: [...helpers, 'f'], messages: [] });
    expect(await check(source(param, body, `!(${post})`))).toEqual({
      verified: helpers,
      messages: ['Postcondition failed'],
    });
  });
  test.each([
    [us, 'return name(us[0]);', 'Array index out of bounds'],
    [us, 'return orNull(us[0]);', 'Array index out of bounds'],
    [r, 'return given(r.a);', 'r.a can be undefined'],
    [`c: boolean, ${r}`, "return c ? r.a : 'k';", 'r.a can be undefined'],
    [`c: boolean, ${r}`, "return given(c ? r.a : 'k');", 'r.a can be undefined'],
    [r, "return r.a && 'x';", 'r.a can be undefined'],
    [r, 'const y: string | undefined = r.a; return y;', 'y can be undefined'],
    [r, "const y: string = r.a; return 'k';", 'r.a can be undefined'],
    [r, "let y = 'k'; y = r.a; return y;", 'r.a can be undefined'],
    [us, 'return name(us[at(7)]);', 'Array index out of bounds'],
    [`c: boolean, d: User, ${us}`, 'return name(c ? us[0] : d);', 'Array index out of bounds'],
    [
      'u: User | undefined, v: User | undefined, c: boolean, d: User',
      'return name((c ? u : v) ?? d);',
      'Expected the name of an object or an element of an array to the left of ??',
    ],
  ])('%s needs a test before %s', async (param, body, message) => {
    expect(await check(source(param, body, 'true'))).toEqual({ verified: helpers, messages: [message] });
  });
});

test('JSDoc types', async () => {
  const source = (post: string) => `/** @param {Record<string, bigint>} r
 * @returns {bigint}
 * @ensures ${post} */
export function a(r) { return r.k ?? 0n; }
/** @param {Object<string, bigint>} r
 * @returns {bigint}
 * @ensures ${post} */
export function b(r) { return a(r); }
/** @param {{ [key: string]: bigint }} r
 * @returns {bigint}
 * @ensures ${post} */
export function c({ k = 0n }) { return k; }`;
  const good = source('r.k === undefined || result === r.k').replace(
    '* @ensures r.k === undefined || result === r.k */\nexport function c',
    '*/\nexport function c',
  );
  expect(await check(good, '.js')).toEqual({ verified: ['a', 'b', 'c'], messages: [] });
  const isolated = await verify([save(good.slice(0, good.indexOf('/** @param {{')), '.js')], { isolated: true });
  expect(isolated.verified).toEqual(['a', 'b']);
  expect((await check(good.replaceAll('r.k === undefined || ', ''), '.js')).messages).toHaveLength(2);
});

test('checked exports accept a missing key and run no getter', async () => {
  const { outputs, diagnostics } = await compile(
    [
      save(`${types.replace(/^import.*\n/, '')}/** @ensures r.a === undefined ? result === '' : result === r.a */
export function f(r: Text): string { return r.a ?? ''; }
export function open(l: Link): string { return typeof l.b === 'string' ? l.b : l.rel; }
export function deep(p: Page): string { return p.attrs.id ?? p.title; }
export function none(r: Text): bigint { return 1n; }`),
    ],
    { checkedExports: true },
  );
  expect(diagnostics).toEqual([]);
  const m = await import('data:text/javascript,' + encodeURIComponent(outputs[0]!.javascript));
  expect([m.f({}), m.f(Object.create(null)), m.f({ a: 'q', b: 3 }), m.f({ a: undefined })]).toEqual(['', '', 'q', '']);
  expect([m.open({ rel: 'r' }), m.open({ rel: 'r', b: 1 }), m.open({ rel: 'r', b: 'b' })]).toEqual(['r', 'r', 'b']);
  expect([m.deep({ title: 't', attrs: {} }), m.deep({ title: 't', attrs: { id: 'i' } })]).toEqual(['t', 'i']);
  let ran = 0;
  const getter = (name: string, rest = {}) =>
    Object.defineProperty(rest, name, { get: () => (ran++, 'x'), enumerable: true });
  // Nothing reads the other keys.
  expect([m.f(getter('b')), m.none(getter('a'))]).toEqual(['', 1n]);
  expect(() => m.f(getter('a'))).toThrow('invalid argument r.a');
  expect(() => m.f(Object.create({ a: 'z' }))).toThrow('invalid argument r.a');
  expect(() => m.f({ a: 1 })).toThrow('invalid argument r.a');
  expect(() => m.open(getter('b', { rel: 'r' }))).toThrow('invalid argument l.b');
  expect(() => m.deep({ title: 't', attrs: getter('id') })).toThrow('invalid argument p.attrs.id');
  expect(() => m.none(null)).toThrow('invalid argument r');
  expect(ran).toBe(0);
});

describe('values with several scalar types', () => {
  const calls = `type Values = Record<string, string | number>;
type Maybe = { [key: string]: string | number | null };
/** @ensures r.a !== undefined || result === 'none' */
function keyOf(r: Values): string | number { return r.a ?? 'none'; }
function first(x: string | number): number { return typeof x === 'string' ? 1 : 0; }
`;
  const f = async (param: string, result: string, body: string, post = 'true') => {
    const { verified, messages } = await check(
      `${calls}/** @ensures ${post} */\nexport function f(${param}): ${result} { ${body} }`,
    );
    return { verified: verified.includes('f'), messages };
  };
  test.each([
    [
      'r: Values',
      'string | number',
      "return r.a ?? 'x';",
      "r.a === undefined ? result === 'x' : Object.is(result, r.a)",
    ],
    ['r?: Values', 'string | number', "return r?.a ?? 'x';", "r !== undefined || result === 'x'"],
    [
      'r: Maybe',
      'number',
      'const a = r.a; if (a === null) return 7; if (a === undefined) return 8; return first(a);',
      'r.a === null ? result === 7 : r.a !== undefined || result === 8',
    ],
    // The text and the truth of the value.
    ['r: Values', 'boolean', 'return r.a ? true : false;', 'r.a !== undefined || !result'],
    ['r: Record<string, string | string[]>', 'boolean', "return r.a === '1';", "result === (r.a === '1')"],
    ['r: Record<string, string | string[]>', 'boolean', 'return Array.isArray(r.a);', 'r.a !== undefined || !result'],
    [
      'r: Record<string, string | boolean>',
      'string',
      "return `${r.a ?? 'x'}`;",
      "r.a === undefined ? result === 'x' : r.a !== true || result === 'true'",
    ],
    // Calls.
    ['', 'string | number', 'return keyOf({ b: 1 });', "result === 'none'"],
    ['r: Values', 'string | number', 'return keyOf(r);', "r.a !== undefined || result === 'none'"],
  ])('f(%s): %s { %s }', async (param, result, body, post) => {
    expect(await f(param, result, body, post)).toEqual({ verified: true, messages: [] });
    expect(await f(param, result, body, `!(${post})`)).toEqual({ verified: false, messages: ['Postcondition failed'] });
  });
  const kinds = 'r.a can be an object, whose own code runs in this conversion';
  test.each([
    // A missing key.
    ['r: Values', 'string | number', 'return r.a;', 'Return type invariant failed: number|string'],
    ['r: Values', 'string | number', 'return r.a!;', 'r.a can be null or undefined'],
    ['r: Values', 'number', 'return first(r.a);', 'Precondition failed calling first'],
    ['r: Values', 'number', "return typeof r.a === 'string' ? 1 : r.a;", 'r.a can be something other than number'],
    [
      'r: Values',
      'number',
      "const { a } = r; return typeof a === 'string' ? 1 : a;",
      'can be something other than number',
    ],
    ['{ a }: Values', 'string | number', 'return a;', 'Return type invariant failed: number|string'],
    [
      'r: Values',
      'string',
      "return typeof r.a === 'number' ? 'n' : `${r.a}`;",
      'r.a can be something other than string',
    ],
    // A value of null.
    ['r: Maybe', 'string | number', 'return r.a!;', 'r.a can be null or undefined'],
    ['r: Maybe', 'string | number', 'return r.a === null ? 0 : r.a;', 'Return type invariant failed: number|string'],
    // The wrong type.
    ['u: any', 'string | number', 'return keyOf({ a: u });', 'Precondition failed calling keyOf'],
    ['r: Record<string, unknown>', 'string', "return typeof r.a === 'number' ? 'n' : `${r.a}`;", kinds],
  ])('refuses f(%s): %s { %s }', async (param, result, body, message) => {
    const { verified, messages } = await f(param, result, body);
    expect(verified).toBe(false);
    expect(messages).toEqual([expect.stringContaining(message)]);
  });
  test.each([
    ['boolean', "typeof r.a === 'string' || typeof r.a === 'number'", 'result'],
    ['boolean', '!r.a', "!result || r.a === '' || r.a === 0"],
  ])('a missing key counts in a %s such as %s', async (result, value, post) => {
    expect(await f('r: Values', result, `return ${value};`, post)).toEqual({
      verified: false,
      messages: ['Postcondition failed'],
    });
  });
});

describe('an index with a call, and a test that chooses an object, run in their place', () => {
  const source = (body: string, requires = 'true') => `import type { int } from '@verifyscript/core';
interface U { n: int }
/** @requires y >= 0
 * @ensures result === y */
export function g(y: int): int { return y; }
/** @ensures y >= 0 && result === 0 */
export function z(y: int): int { if (y < 0) throw new RangeError('z'); return 0; }
/** @ensures y >= 0 */
export function t(y: int): boolean { if (y < 0) throw new RangeError('t'); return y === 0; }
/** @ensures result === n */
export function num(n: int, u: U): int { return n; }
/** @ensures result === p.k */
export function kk(p: { k: int; u: U }): int { return p.k; }
/** @ensures true */
export function two(a: U, b: U): void {}
/** @requires y >= 0 && ${requires}
 * @decreases y
 * @ensures result === 0 */
export function rec(y: int, us: readonly U[]): int {
  if (y === 5 || us.length === 0) return 0;
  ${body.includes('rec(') ? body : 'return 0;'}
}
/** @requires ${requires} */
export function f(y: int, us: readonly U[]): void {
  if (us.length === 0) return;
  ${body.includes('rec(') ? '' : body}
}`;
  const helpers = ['g', 'z', 't', 'num', 'kk', 'two'];
  const first =
    'JavaScript evaluates what is to the left of z(y) in this call first. Store z(y) in a const before the call';
  const testFirst = first.replaceAll('z(y)', 't(y)');
  // For a negative y, each body reaches a call or an array with a wrong value before `z` or `t` throws.
  test.each([
    ['num(g(y), us[z(y)]!);', first],
    ['num(y + 1, us[z(y)]!);', first],
    ['num(us[y]!.n, us[z(y)]!);', first],
    ['two(us[y]!, us[z(y)]!);', first],
    ['kk({ k: g(y), u: us[z(y)]! });', 'Precondition failed calling g'],
    ['num(us[y]!.n, us[0]!); z(y);', 'Array index out of bounds'],
    ['num(g(y), t(y) ? us[0]! : { n: 1 });', testFirst],
    ['two(us[y]!, t(y) ? us[0]! : { n: 1 });', testFirst],
    ['kk({ k: g(y), u: t(y) ? us[0]! : { n: 1 } });', testFirst],
    ['two(g(y) > 0 ? us[0]! : { n: 1 }, t(y) ? us[0]! : { n: 1 });', testFirst],
    ['num(g(y), us[z(y)] ?? { n: 1 });', first],
    ['kk({ k: g(y), u: us[z(y)] ?? { n: 1 } });', first.replaceAll('z(y)', 'us[z(y)]')],
    ['num(g(y), y >= 0 ? us[0]! : { n: 1 });', 'Precondition failed calling g'],
  ])('rejects %s', async (body, message) => {
    const { verified, messages } = await check(source(body));
    expect(verified).not.toContain('f');
    expect(messages).toContain(message);
  });
  test.each([
    ['us[z(y - 1)]!', 'z(y - 1)'],
    ['t(y - 1) ? us[0]! : { n: 1 }', 't(y - 1)'],
  ])('rejects a recursion that does not end, with %s', async (object, part) => {
    const { verified, messages } = await check(source(`return num(rec(y - 1, us), ${object});`));
    expect(verified).not.toContain('rec');
    expect(messages).toEqual([first.replaceAll('z(y)', part)]);
  });
  test.each([
    ['const i = z(y); num(g(y), us[i]!);'],
    ['num(y, us[z(y)]!);'],
    ['num(y > 0 ? 1 : 2, us[z(y)]!);'],
    ['two(us[z(y)]!, us[y - y]!);'],
    ['const i = z(y); if (y < us.length) two(us[y]!, us[i]!);'],
    ['kk({ k: g(y), u: us[z(y)]! });', 'y >= 0'],
    ['num(g(y), us[Math.min(0, y)]!);', 'y >= 0'],
    ['const i = z(y - 1); return num(rec(y - 1, us), us[i]!);'],
    ['const c = t(y); num(g(y), c ? us[0]! : { n: 1 });'],
    ['num(y, t(y) ? us[0]! : { n: 1 });'],
    ['two(t(y) ? us[0]! : { n: 1 }, us[y - y]!);'],
    ['two(t(y) ? us[0]! : { n: 1 }, y > 0 ? us[0]! : { n: g(y) });'],
    ['num(g(y), y > 0 ? us[0]! : { n: 1 });', 'y >= 0'],
    ['const c = t(y - 1); return num(rec(y - 1, us), c ? us[0]! : { n: 1 });'],
  ])('accepts %s', async (body, requires?: string) => {
    expect(await check(source(body, requires))).toEqual({ verified: [...helpers, 'rec', 'f'], messages: [] });
  });
});

test('inline readonly string results preserve the returned value', async () => {
  const result = '{ readonly send_to: string }';
  const post = 'result.send_to === id';
  expect(await one('id: string', 'return {send_to: id};', post, result)).toEqual({ verified: ['f'], messages: [] });
  expect(await one('id: string', "return {send_to: ''};", post, result)).toEqual({
    verified: [],
    messages: ['Postcondition failed'],
  });
});

test('an index runs once across the presence test and fields of an object argument', async () => {
  const source = `import type { int } from '@verifyscript/core';
interface User { readonly id: bigint; readonly name: string }
/** @ensures result >= 0 */
export function ix(): int { return 0; }
/** @ensures result === (p.a === undefined ? 'none' : p.a.name) */
export function two(p: { a: User | undefined }): string { return p.a === undefined ? 'none' : p.a.name; }
/** @ensures result.value === (u === undefined ? 'none' : u.name) */
export function box(u: User | undefined): { readonly value: string } { return { value: u === undefined ? 'none' : u.name }; }
/** @ensures result.length === 1 */
export function list(u: User | undefined): readonly string[] { return [u === undefined ? 'none' : u.name]; }
/** @ensures us.length > 0 || result === 'none' */
export function literal(us: readonly User[]): string { return two({ a: us[ix()] }); }
/** @ensures us.length > 0 || result === 'none' */
export function record(us: readonly User[]): string { const b = box(us[ix()]); return b.value; }
/** @ensures result.length === 1 */
export function array(us: readonly User[]): readonly string[] { return list(us[ix()]); }`;
  const helpers = ['ix', 'two', 'box', 'list'];
  expect(await check(source)).toEqual({ verified: [...helpers, 'literal', 'record', 'array'], messages: [] });
  expect(
    await check(
      source
        .replaceAll("us.length > 0 || result === 'none'", "result !== 'none'")
        .replace('result.length === 1 */\nexport function array', 'result.length === 0 */\nexport function array'),
    ),
  ).toEqual({ verified: helpers, messages: Array(3).fill('Postcondition failed') });
});

test('an index inside a literal follows the written order even when the fields are declared in reverse', async () => {
  const source = (fields: string) => `import type { int } from '@verifyscript/core';
interface U { n: int }
/** @requires y >= 0
 * @ensures result === y */
export function g(y: int): int { return y; }
/** @ensures y >= 0 && result === 0 */
export function z(y: int): int { if (y < 0) throw new RangeError(); return 0; }
/** @ensures result === p.k */
export function read(p: { u: U | undefined; k: int }): int { return p.k; }
/** @ensures result === y */
export function f(y: int, us: readonly U[]): int { return read({${fields}}); }`;
  expect(await check(source('k: g(y), u: us[z(y)]'))).toEqual({
    verified: ['g', 'z', 'read'],
    messages: ['Precondition failed calling g'],
  });
  expect(await check(source('u: us[z(y)], k: g(y)'))).toEqual({ verified: ['g', 'z', 'read', 'f'], messages: [] });
});

test('a readonly dictionary result exposes the keys of a fresh literal', async () => {
  const source = `/** @ensures result.name === text */
 export function fields(text: string): Readonly<Record<string, string>> {
  return {name:text};
 }`;
  expect(await check(source)).toEqual({ verified: ['fields'], messages: [] });
  expect((await check(source.replace('===', '!=='))).messages).toEqual(['Postcondition failed']);
  expect((await check(source.replace('name:text', '[text]:text'))).messages[0]).toContain(
    'Index signatures are unsupported',
  );
});
