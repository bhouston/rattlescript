import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { evaluate } from './adversarial-helpers.js';
import { afterAll, describe, expect, test } from 'vitest';
import { compile, verify } from '../packages/core/src/verify.js';

const root = mkdtempSync(join(tmpdir(), 'verifyscript-nullable-records-'));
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
// oxlint-disable-next-line typescript/no-explicit-any -- evaluated fixtures are untyped JS
async function load(source: string): Promise<any> {
  const { outputs, diagnostics } = await compile([save(source)], { checkedExports: true });
  expect(diagnostics).toEqual([]);
  return import('data:text/javascript,' + encodeURIComponent(outputs[0]!.javascript));
}

const types = `interface View { x: bigint; at: { y: bigint | null } }
interface Tags { x: bigint; tags: string[] }
type Maybe = View | null;
`;
const one = (param: string, body: string, post = 'true', result = 'bigint') =>
  check(`${types}/** @ensures ${post} */\nexport function f(${param}): ${result} { ${body} }`);

describe('tests and reads', () => {
  test.each([
    ['v: View | null', 'return v ? v.x : 0n;', 'v === null ? result === 0n : result === v.x'],
    ['v: View | undefined', 'if (v === undefined) return 0n; return v.x;', 'v === undefined || result === v.x'],
    ['v?: View', 'if (!v) return 0n; return v.x;', 'v === undefined ? result === 0n : result === v.x'],
    ['v: View | null | undefined', 'return v == null ? 0n : v.x;', 'v != null || result === 0n'],
    ['v: Maybe', 'return null !== v ? v.x : 0n;', 'v === null || result === v.x'],
    ['v: View | null = null', 'return v ? v.x : 0n;', 'v === null || result === v.x'],
    ['v: { x: bigint } | null', 'return v !== null && v.x > 0n ? v.x : 0n;', 'result >= 0n'],
    ['v: Readonly<View> | null', 'if (v) { const { x } = v; return x; } return 0n;', 'v === null || result === v.x'],
    ['v: View | null', 'if (!v) return 0n; const { at: { y } } = v; return y ?? 1n;', 'v !== null || result === 0n'],
    [
      'v: View | null, w: View | null',
      'if (v || w) return 1n; return 0n;',
      '(v === null && w === null) === (result === 0n)',
    ],
    [
      'v: View | null, xs: readonly bigint[]',
      'return v && xs.every((x) => x > v.x) ? 1n : 0n;',
      'v !== null || result === 0n',
    ],
  ])('%s with %s', async (param, body, post) => {
    expect(await one(param, body, post)).toEqual({ verified: ['f'], messages: [] });
    expect(await one(param, body, `!(${post})`)).toEqual({ verified: [], messages: ['Postcondition failed'] });
  });

  test.each([
    ['v: View | null', 'return v!.x;', 'v can be null'],
    ['v: View | null | undefined', 'return v === null ? 0n : v!.x;', 'v can be null or undefined'],
    ['v?: View', 'return v!.at.y ?? 0n;', 'v can be undefined'],
    ['v: View | null', 'const { x } = v!; return 0n;', 'v can be null'],
    ['v: View | null', 'const { at } = v!; return 0n;', 'v can be null'],
    ['v: View | null', 'const { y } = v!.at; return 0n;', 'v can be null'],
    ['v: View | null, xs: readonly bigint[]', 'return xs.every((x) => x > v!.x) ? 1n : 0n;', 'v can be null'],
  ])('%s cannot be read by %s', async (param, body, message) => {
    expect(await one(param, body)).toEqual({ verified: [], messages: [message] });
  });
  test('a contract cannot read a missing object', async () => {
    expect(await one('v: View | null', 'return v ? v.x : 0n;', 'result === v!.x')).toEqual({
      verified: [],
      messages: ['v can be null'],
    });
  });

  const whole = 'The object itself can only be compared with null or undefined, or be a condition';
  test.each([
    ['v: View | null, w: View | null', 'return v === w ? 1n : 0n;', whole],
    ['v: View | null, w: boolean | null', 'return v === w ? 1n : 0n;', whole],
    ['v: View | null', "return typeof v === 'object' ? 1n : 0n;", whole],
    ['v: View | null, w: View', 'const u = v ?? w; return 0n;', whole],
    ['v: View | null, w: View | null', 'const u = v || w; return 0n;', whole],
    ['v: View | null', 'v = null; return 0n;', 'Object parameter v is changed here'],
    // TypeScript accepts '' and 0 for these types.
    ['v: { length: number } | null', 'return v ? 1n : 0n;', "TypeScript accepts values such as '' and 0"],
    ['v: { a?: bigint } | null', 'return !v ? 1n : 0n;', "TypeScript accepts values such as '' and 0"],
    [
      'v: { length: number } | null',
      'return v && v.length > 1 ? 1n : 0n;',
      "TypeScript accepts values such as '' and 0",
    ],
    [
      'v: ({ a?: bigint } | null)[]',
      'return v.some((x) => !x) ? 1n : 0n;',
      "TypeScript accepts values such as '' and 0",
    ],
    ['v: { at: View | null }', 'return v.at!.x;', 'v.at can be null'],
    ['v: HTMLElement | null', 'return 0n;', 'HTMLElement'],
  ])('rejects %s in %s', async (param, body, message) => {
    const { verified, messages } = await one(param, body);
    expect(verified).toEqual([]);
    expect(messages.join('\n')).toContain(message);
  });
  test('a comparison with null is exact for a type with false values', async () => {
    const f = await one(
      'v: { length: number } | null',
      'return v !== null ? 1n : 0n;',
      '(v === null) === (result === 0n)',
    );
    expect(f).toEqual({ verified: ['f'], messages: [] });
  });
});

describe('optional chaining', () => {
  test.each([
    ['v: View | null', 'return v?.x;', 'v === null ? result === undefined : result === v.x'],
    ['v: View | null', 'return v?.at.y;', 'v !== null || (result === undefined && result !== null)'],
    ['v: View | null', 'return v?.at.y;', 'v === null || result === v.at.y'],
    ['v?: View | null', 'return v?.at!.y ?? 7n;', 'v != null || result === 7n'],
  ])('%s with %s', async (param, body, post) => {
    const result = 'bigint | null | undefined';
    expect(await one(param, body, post, result)).toEqual({ verified: ['f'], messages: [] });
    expect((await one(param, body, `!(${post})`, result)).messages).toEqual(['Postcondition failed']);
  });
  test('ends at parentheses', async () => {
    expect((await one('v: View | null', 'return (v?.at)!.y ?? 0n;')).messages).toEqual([
      expect.stringContaining('The object behind ?. has no name here'),
    ]);
  });
  test('reads what a missing key gives', async () => {
    const param = 'r: Record<string, bigint> | null';
    const f = (post: string) => one(param, 'return r?.a;', post, 'bigint | undefined');
    expect((await f('r === null ? result === undefined : result === r.a')).verified).toEqual(['f']);
    expect((await f('r === null || result !== undefined')).messages).toEqual(['Postcondition failed']);
  });
  test('reads an object that is always there directly', async () => {
    expect((await one('v: View', 'return v?.x;', 'result === v.x')).verified).toEqual(['f']);
  });
});

const callee = `${types}/** @ensures v == null ? result === 0n : result === v.x */
export function g(v?: View | null): bigint { return v ? v.x : 0n; }
/** @requires v === null || v.x > 0n
 * @ensures v === null || result > 0n */
export function positive(v: View | null): bigint { return v ? v.x : 1n; }
/** @ensures result === v.x */
export function plain(v: View): bigint { return v.x; }
export function other(o: { a: bigint; b?: string[] }): bigint { return o.a; }
`;
const call = async (param: string, body: string, post = 'true') => {
  const { verified, messages } = await check(
    `${callee}/** @ensures ${post} */\nexport function f(${param}): bigint { ${body} }`,
  );
  return { ok: verified.includes('f'), messages };
};
describe('calls', () => {
  test.each([
    ['', 'return g() + g(null) + g(undefined);', 'result === 0n'],
    ['', 'return g({ x: 7n, at: { y: null } });', 'result === 7n'],
    ['v: View', 'return g(v);', 'result === v.x'],
    ['v: View | null', 'return g(v);', 'v === null ? result === 0n : result === v.x'],
    ['v: View | null', 'return v ? plain(v) : 0n;', 'v === null || result === v.x'],
    [
      'v: View | null | undefined',
      'return v === undefined || (v && v.x <= 0n) ? 1n : positive(v);',
      'result > 0n || v === null',
    ],
    ['v: Tags | null', 'return v ? other({ a: 1n, b: v.tags }) : 0n;', 'result <= 1n'],
  ])('%s passes with %s', async (param, body, post) => {
    expect(await call(param, body, post)).toEqual({ ok: true, messages: [] });
  });
  test.each([
    ['', 'return g(null);', 'Postcondition failed', 'result === 1n'],
    ['', 'return g({ x: 7n, at: { y: null } });', 'Postcondition failed', 'result === 0n'],
    ['v: View | null', 'return g(v);', 'Postcondition failed', 'result === 0n'],
    ['v: View | null', 'return positive(v);', 'Precondition failed calling positive'],
    ['v: View | null', 'return plain(v!);', 'v can be null'],
    ['v?: View | null', 'return positive(v!);', 'v can be null or undefined'],
    // The object is read, although the called function does not use the field.
    ['v: View | null', 'return other2({ a: 1n, c: v!.at });', 'v can be null'],
    ['v: { at: View } | null', 'return g(v?.at);', 'The object behind ?. has no name here'],
  ])('%s fails with %s', async (param, body, message, post = 'true') => {
    const { verified, messages } = await check(
      `${callee}function other2(o: { a: bigint; c?: { y: bigint | null } }): bigint { return o.a; }
/** @ensures ${post} */\nexport function f(${param}): bigint { ${body} }`,
    );
    expect(verified).not.toContain('f');
    expect(messages.join('\n')).toContain(message);
  });
});

// The parameters need the fields that the called function reads, also through a choice.
test.each([
  ['c ? n : m', '(c && n.z ? result === n.z.x : true) && (!c && !m.z ? result === 0n : true)'],
  ['n ?? m', '(n && n.z ? result === n.z.x : true) && (!n && !m.z ? result === 0n : true)'],
])('passes the fields that can be missing of %s', async (arg, post) => {
  const run = (ensures: string) =>
    check(`interface N { z: { x: bigint } | null }
/** @ensures result === (n.z ? n.z.x : 0n) */
function at(n: N): bigint { return n.z ? n.z.x : 0n; }
/** @ensures ${ensures} */
export function f(c: boolean, n: N${arg === 'n ?? m' ? ' | null' : ''}, m: N): bigint { return at(${arg}); }`);
  expect(await run(post)).toEqual({
    verified: ['at', 'f'],
    messages: [],
  });
  const wrong = await run('m.z ? result === m.z.x : true');
  expect(wrong).toEqual({ verified: ['at'], messages: ['Postcondition failed'] });
});

test('JSDoc types', async () => {
  const source = (value: string) => `/** @typedef {{ x: bigint }} View */
/** @param {?View} v
 * @returns {bigint}
 * @ensures v === null || result === v.x */
export function a(v) { return v ? v.x : 0n; }
/** @param {View} [v]
 * @returns {bigint}
 * @ensures v === undefined || result === v.x */
export function b(v) { return v ? v.x : 0n; }
/** @param {View | null} [v]
 * @returns {bigint} */
export function c(v = null) { return ${value}; }`;
  expect(await check(source('a(v)'), '.js')).toEqual({ verified: ['a', 'b', 'c'], messages: [] });
  expect((await check(source('/** @type {any} */ (v).x'), '.js')).verified).toEqual(['a', 'b']);
});

test('a counterexample shows whether there is an object, and its fields only then', async () => {
  const report = await verify([
    save(`${types}/** @ensures result > 0n */
export function none(v: View | null): bigint { return v ? 1n : 0n; }
/** @ensures result < 5n */
export function some(v: View | null): bigint { return v ? v.x : 0n; }`),
  ]);
  const [none, some] = report.diagnostics.map((d) => d.counterexample!);
  expect(none).toEqual({ v: 'null', $result: '0' });
  expect(some).toMatchObject({ v: '{…}' });
  expect(some!['v.x']).toBe(some!.$result);
});

test('checked exports accept a missing object and run no getter', async () => {
  const { f, h, copy } =
    await load(`${types}/** @ensures v === null ? result === 0n : result === v.x + (v.at.y ?? 0n) */
export function f(v: View | null): bigint { return v ? v.x + (v.at.y ?? 0n) : 0n; }
/** @ensures v === null || v === undefined || result === v.x */
export function h(v?: View | null): bigint | undefined { return v?.x; }
export function other(o: { a: bigint; b?: string[] }): bigint { return o.a; }
export function copy(v: Tags | null): bigint { return v ? other({ a: v.x, b: v.tags }) : 0n; }`);
  const view = { x: 2n, at: { y: 3n } };
  expect([f(null), f(view), h(), h(null), h(view)]).toEqual([0n, 5n, undefined, undefined, 2n]);
  expect([copy(null), copy({ x: 1n, tags: [] })]).toEqual([0n, 1n]);
  expect(() => f(undefined)).toThrow('invalid argument v');
  expect(() => f('')).toThrow('invalid argument v');
  expect(() => f({ x: 1n, at: null })).toThrow('invalid argument v.at');
  let ran = 0;
  const getter = (name: string, rest: object) =>
    Object.defineProperty(rest, name, { get: () => (ran++, 1n), enumerable: true });
  expect(() => f(getter('x', { at: { y: null } }))).toThrow('invalid argument v.x');
  expect(() => copy(getter('tags', { x: 1n }))).toThrow('invalid argument v.tags');
  expect(ran).toBe(0);
});

describe('a field with several scalar types', () => {
  const props = `interface Props { gap: string | number; pad?: 'auto' | number | null; n: number }
/** @ensures p != null || result === 'none' */
function gapOf(p: Props | null): string | number { return p ? p.gap : 'none'; }
/** @requires !p || typeof p.gap === 'string' */
function named(p?: Props): number { return p ? 1 : 0; }
`;
  const f = async (param: string, result: string, body: string, post = 'true') => {
    const { verified, messages } = await check(
      `${props}/** @ensures ${post} */\nexport function f(${param}): ${result} { ${body} }`,
    );
    return { verified: verified.includes('f'), messages };
  };
  test.each([
    ['p?: Props', 'string | number', "return p ? p.gap : 'x';", 'p ? Object.is(result, p.gap) : result === "x"'],
    ['p?: Props', 'string | number', "return p?.gap ?? 'x';", "p !== undefined || result === 'x'"],
    ['p: Props | null', 'string | number', "return p ? (p.pad ?? 'none') : 0;", 'p !== null || result === 0'],
    // The text and the truth of the value.
    ['p?: Props', 'boolean', 'return p?.gap ? true : false;', 'p !== undefined || !result'],
    [
      'p: { v: string | boolean } | null',
      'string',
      "return p ? `${p.v}` : 'x';",
      "p === null ? result === 'x' : p.v !== true || result === 'true'",
    ],
    // Calls.
    ['', 'string | number', 'return gapOf(null);', "result === 'none'"],
    ['q: Props | null', 'string | number', 'return gapOf(q);', "q !== null || result === 'none'"],
    ['q: Props | null', 'number', "return q && typeof q.gap === 'string' ? named(q) : named();", 'result >= 0'],
  ])('f(%s): %s { %s }', async (param, result, body, post) => {
    expect(await f(param, result, body, post)).toEqual({ verified: true, messages: [] });
    expect(await f(param, result, body, `!(${post})`)).toEqual({ verified: false, messages: ['Postcondition failed'] });
  });
  const kinds = 'u can be an object, whose own code runs in this conversion';
  test.each([
    ['p?: Props', 'string | number', 'return p!.gap;', 'p can be undefined'],
    ['p?: Props', 'number', 'return named(p);', 'Precondition failed calling named'],
    ['p?: Props', 'number', "return typeof p?.gap === 'string' ? 1 : p!.n;", 'p can be undefined'],
    ['u: any', 'string | number', 'return gapOf({ gap: u as string | number, n: 1 });', 'Precondition failed calling'],
    ['p: Props, u: any', 'string', "return typeof u === 'number' ? 'n' : `${u}`;", kinds],
  ])('refuses f(%s): %s { %s }', async (param, result, body, message) => {
    const { verified, messages } = await f(param, result, body);
    expect(verified).toBe(false);
    expect(messages).toEqual([expect.stringContaining(message)]);
  });
  test('checked exports test the type of the field only if there is an object', async () => {
    const { gapOf } = await load(props.replace('function gapOf', 'export function gapOf'));
    expect([gapOf(null), gapOf({ gap: 1, n: 2 }), gapOf({ gap: 'a', n: 2 })]).toEqual(['none', 1, 'a']);
    expect(() => gapOf({ gap: true, n: 2 })).toThrow(TypeError);
  });
});

test('null and undefined can show that an input satisfies the preconditions', async () => {
  const f = (type: string, requires: string) =>
    check(`/** @requires ${requires} */\nexport function f(o: ${type}): number { return 1; }`);
  const record = '{ q: number; p: string }';
  for (const [type, requires] of [
    [`${record} | null`, 'o === null || o.p.length <= 2'],
    ['string | undefined', 'o === undefined || o.length <= 2'],
    // Neither of them is permitted here.
    [`${record} | null | undefined`, 'o !== null && o !== undefined && o.p.length <= 2'],
  ] as const)
    expect(await f(type, requires)).toEqual({ verified: ['f'], messages: [] });
  expect(await f(`${record} | null`, 'o !== null && o.q > 1 && o.q < 1')).toEqual({
    verified: [],
    messages: ['Unsatisfiable preconditions'],
  });
});

test('a frozen fallback does not guarantee purity of a supplied formatter', async () => {
  const code = `interface Locale {
  readonly formatDistance: (count: number) => string;
}

const english: Locale = Object.freeze({
  formatDistance: (count: number): string => (count === 1 ? 'day' : 'days'),
});

/** @ensures implies(count === 0, result === '') */
export function describe(count: number, locale?: Locale): string {
  const used = locale ?? english;
  return count === 0 ? '' : used.formatDistance(count);
}
`;
  const { describe: run } = evaluate(
    ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText,
    'describe',
  );
  const supplied = {
    formatDistance() {
      throw new Error('formatter failed');
    },
  };
  expect(run(0, supplied)).toBe('');
  expect(() => run(1, supplied)).toThrow('formatter failed');
  const report = await check(code);
  expect(report.verified).toEqual([]);
  expect(report.messages.join(' ')).toContain('@pure formatDistance');
  const direct = await check(`/** @pure formatDistance
 * @ensures count !== 0 || result === '' */
export function describe(count:number,formatDistance:(count:number)=>string):string {
  return count===0?'':formatDistance(count);
}`);
  expect(direct).toEqual({ verified: ['describe'], messages: [] });
});
