import { expectProofPair } from './proof-pair.js';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { compile, verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-object-params-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let count = 0;
function save(source: string, ext = 'ts') {
  const path = join(dir, `case${count++}.${ext}`);
  writeFileSync(path, source);
  return path;
}
const run = (js: string) => import(/* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(js));
const load = (source: string) => run(stripTypeScriptTypes(source));
const messages = (report: { diagnostics: { message: string }[] }) => report.diagnostics.map((d) => d.message);
const state = 'type S = { v: bigint; w: bigint };\n';

test('reads fields that are not readonly and ignores fields that it does not use', async () => {
  const source = `import type { int } from '@verifyscript/core';
interface Bus { emit(name: string): void }
interface State {
  gap: string; readonly kind: 'a' | 'b'; pos: { x: int; y: int };
  bus: Bus; items: number[]; note?: string; next: State | null; on(): void; [key: string]: unknown;
}
/** @ensures result === state.gap */
export function selectGap(state: State): string { return state.gap; }
/** @ensures result === (s.kind === 'a') */
export function isA(s: State): boolean { return s.kind === 'a'; }
/** @requires 0 <= p.x && p.x < 100
 * @ensures result === p.x + 1 */
function next(p: { x: int }): int { return p.x + 1; }
/** @requires 0 <= s.pos.x && s.pos.x < 100
 * @ensures result > s.pos.x */
export const move = (s: State): int => next(s.pos);`;
  expect(await verify([save(source)])).toEqual({ verified: ['selectGap', 'isA', 'next', 'move'], diagnostics: [] });
});

test('JSDoc object types need no readonly either, with and without --isolated', async () => {
  const file = save(
    `const LIMIT = 10;
/**
 * @param {{ gap: int, on: () => void }} state
 * @returns {int}
 * @requires state.gap < 10
 * @ensures result < 10
 */
export function selectGap(state) { return state.gap; }
/**
 * @param {{ gap: int, scale?: int }} options
 * @returns {int}
 * @requires 0 <= gap && gap < 10 && 0 <= scale && scale < 10
 * @ensures result === gap + scale
 */
export function add({ gap, scale = 2 }) { return gap < LIMIT ? gap + scale : 0; }
`,
    'js',
  );
  for (const isolated of [false, true])
    expect(await verify([file], { isolated })).toEqual({ verified: ['selectGap', 'add'], diagnostics: [] });
});

test('two object parameters can be one object, or one inside the other', async () => {
  const source = `${state}/** @ensures result === a.v - b.v */
export function minus(a: S, b: S): bigint { return a.v - b.v; }
/** @ensures result === 0n */
export function self(a: S): bigint { return minus(a, a); }
/** @ensures result !== 0n */
export function differ(a: S, b: S): bigint { return a.v - b.v; }
/** @ensures result === a.b.v */
export function inner(a: { b: S }, b: S): bigint { return b.v; }`;
  const report = await verify([save(source)]);
  expect(report.verified).toEqual(['minus', 'self']);
  expect(messages(report)).toEqual(['Postcondition failed', 'Postcondition failed']);
  const { differ, inner } = await load(source);
  const s = { v: 3n, w: 0n };
  expect(differ(s, s)).toBe(0n);
  expect(inner({ b: { v: 1n } }, s)).toBe(3n);
  const model = report.diagnostics[1]!.counterexample!;
  expect(model['a.b.v']).not.toBe(model['b.v']);
});

test('a function parameter could change the object', async () => {
  const report = await verify([
    save(`${state}/** @ensures true */\nexport function f(s: S, k: (s: S) => void): bigint { k(s); return s.v; }`),
  ]);
  expect(messages(report)).toEqual([expect.stringContaining('A call of k could change something')]);
});

const separate = 'Write each field of the object separately, as in a.x = v';
const changed = 'is changed here, but a checked function can only read it';
test.each([
  ['an assignment by calculated key', "const k = 'v'; s[k] = 1n; return s.v;", changed],
  ['a new object for the parameter', 's = t; return s.v;', changed],
  ['a delete', 'delete s.o; return s.v;', changed],
  ['an assignment in an expression', 'return (s.v = 2n) + s.v;', 'in a statement of its own'],
  ['an array pattern', '[s.v = 2n] = [1n]; return s.v;', separate],
  ['an object pattern', '({ v: s.v } = t); return s.v;', separate],
  ['a loop', 'for (s.v = 0n; s.v < 3n; s.v++) {} return s.v;', 'Expected a let declaration'],
  ['Object.assign', 'Object.assign(s, t); return s.v;', separate],
  ['a method', 's.set(1n); return s.v;', 's.set is a function of an object parameter'],
  ['a method with a result', 'return s.next();', 's.next is a function of an object parameter'],
  ['a function of a nested object', 'return s.in.next();', 's.in.next is a function of an object parameter'],
  ['a getter', 'return s.live;', 'Expected a data field, not a method or signature'],
  ['an array field without a proof of the index', 'return s.xs[0] === 1 ? 1n : 2n;', 'Array index out of bounds'],
  ['identity', 'return s === t ? 1n : 2n;', 'Pass a record directly'],
])('rejects %s', async (_, body, message) => {
  const report = await verify([
    save(`interface S {
  v: bigint; o?: { v: bigint }; xs: number[]; in: { v: bigint; next(): bigint };
  set(v: bigint): void; next(): bigint; get live(): bigint;
}
/** @ensures true */
export function f(s: S, t: S): bigint { ${body} }`),
  ]);
  expect(report.verified).toEqual([]);
  expect(messages(report).join('\n')).toContain(message);
});

test('a built-in object can change between two reads', async () => {
  const file = save(`/// <reference lib="dom" />
/** @ensures result === 0 */
export function f(s: History): number { return s.length - s.length; }
/** @ensures result === 0 */
export function g(s: { v: number; store: History }): number { return s.store.length - s.store.length; }`);
  const report = await verify([file]);
  expect(report.verified).toEqual([]);
  expect(messages(report)).toEqual(Array(2).fill(expect.stringContaining('History is a built-in object')));
});

test('the fields of a type limit how much is read', async () => {
  const names = 'abcdefgh'.split('');
  const fields = names.map((x) => `${x}: N${x}`).join('; ');
  const source =
    names.map((x) => `interface N${x} { v: bigint; ${fields} }`).join('\n') +
    '\n/** @ensures true */\nexport function f(a: Na): bigint { return a.v; }';
  const readsOne = source.replace('@ensures true', '@ensures field: result === a.v');
  expect(await verify([save(readsOne)])).toMatchObject({ verified: ['f'], diagnostics: [] });
  const wrong = await verify([save(readsOne.replace('result ===', 'result !=='))]);
  expect(wrong.diagnostics).toMatchObject([
    { clause: 'field', message: 'Postcondition failed', counterexample: expect.any(Object) },
  ]);
  // Without a set of fields to project, the full shape still has a limit.
  const over = source.replace('return a.v;', 'return 0n;');
  expect(messages(await verify([save(over)]))).toEqual([expect.stringContaining('too many nested fields')]);
  const list = `interface N { v: bigint; next: N }
/** @ensures result === n.v */
export function f(n: N): bigint { return n.v; }
/** @ensures true */
export function g(n: N): bigint { return n.next.v; }`;
  const report = await verify([save(list)]);
  expect(report.verified).toEqual(['f']);
  expect(messages(report)).toEqual(['Recursive record types are unsupported']);
});

test('the type of an unused field can come from anywhere', async () => {
  save('export class Bus { emit() {} }\nexport type Kind = "a" | "b";');
  const source = `import type { Bus, Kind } from './case${count - 1}.js';
interface State { gap: Kind; bus: Bus }
/** @ensures result === s.gap */
export function f(s: State): string { return s.gap; }`;
  const good = await verify([save(source)]);
  expect(good.verified).toEqual(['f']);
  expect(messages(good)).toEqual([]);
  const used = await verify([save(source.replace('return s.gap', 'return s.bus.name'))]);
  expect(used.verified).toEqual([]);
});

test('a package function cannot take an object that it could change', async () => {
  const root = join(dir, 'project');
  mkdirSync(join(root, 'node_modules/acme'), { recursive: true });
  writeFileSync(join(root, 'node_modules/acme/package.json'), '{ "name": "acme", "types": "index.d.ts" }');
  writeFileSync(
    join(root, 'node_modules/acme/index.d.ts'),
    `/** @ensures result >= 0n */
export declare function bump(s: { v: bigint }): bigint;
/** @ensures result >= 0n */
export declare function deep(s: { readonly in: { v: bigint } }): bigint;
/** @ensures result >= 0n */
export declare function part({ v }: { v: bigint }): bigint;
/** @ensures result >= v */
export declare function peek({ v }: { readonly v: bigint }): bigint;
`,
  );
  const file = join(root, 'main.ts');
  writeFileSync(
    file,
    `import { bump, deep, part, peek } from 'acme';
type S = { v: bigint; in: { v: bigint } };
/** @ensures result === 0n */
export function a(s: S): bigint { const v = s.v; const r = bump(s); return s.v - v; }
/** @ensures true */
export function b(s: S): bigint { return deep(s); }
/** @ensures true */
export function c(s: S): bigint { return part(s); }
/** @ensures result >= s.v */
export function d(s: S): bigint { return peek(s); }
`,
  );
  const report = await verify([file]);
  expect(report.verified).toEqual(['d']);
  const text = messages(report).join('\n');
  expect(text).toContain('it can change the field s.v. Only readonly fields are supported');
  expect(text).toContain('it can change the field s.in.v. Only readonly fields are supported');
  expect(text).toContain('it can change the field v. Only readonly fields are supported');
});

const patterns = `import type { int, uint8 } from '@verifyscript/core';
interface Options { low: bigint; size?: bigint; step?: bigint; on?: () => void }
/** @ensures result === a + b */
export function sum({ a, b }: { readonly a: bigint; readonly b: bigint }): bigint { return a + b; }
/** @ensures result === c - a */
export function diff({ a, b: c }: { a: bigint; b: bigint }): bigint { return c - a; }
/** @ensures result === low + size * by */
export function last({ low, size = 4n, step: by = 2n }: Options): bigint { return low + size * by; }
/** @ensures result === a * 10n + b */
export function whole({ a = 1n, b = 2n }: { a?: bigint; b?: bigint } = { b: 3n }): bigint { return a * 10n + b; }
/** @requires 0 <= x && x < 100
 * @ensures result === x + pos.y */
export function nested({ pos, inner: { x } }: { pos: { x: int; y: uint8 }; inner: { x: int; on(): void } }): int {
  return x + pos.y;
}
/** @ensures result === a + 1n */
export function bump({ a }: { a: bigint }): bigint { a += 1n; return a; }
/** @ensures result === 2n * twice */
export const twice = ({ twice }: { twice: bigint }): bigint => 2n * twice;
/** @ensures result === 18n */
export function a(): bigint { return last({ low: 10n }); }
/** @ensures result === 13n */
export function b(): bigint { return last({ step: 1n, size: 3n, low: 10n }); }
/** @ensures result === 13n */
export function c(): bigint { return whole(); }
/** @ensures result === 12n */
export function d(): bigint { return whole({}); }
/** @ensures result === 52n */
export function e(): bigint { return whole({ a: 5n }); }
/** @ensures result === 9 */
export function f(): int { return nested({ inner: { x: 4 , on: g }, pos: { x: 0, y: 5 } }); }
function g(): void {}
/** @ensures result === s.a - s.b */
export function h(s: { a: bigint; b: bigint; c: string }): bigint { return diff({ b: s.a, a: s.b }); }
/** @ensures result === s.a + s.b */
export function i(s: { a: bigint; b: bigint; c: string }): bigint { return sum(s); }`;

test('object patterns agree with Node', async () => {
  const source = patterns.replace(' , on: g', '').replace('x: int; on(): void', 'x: int; on?(): void');
  const report = await verify([save(source)]);
  expect(messages(report)).toEqual([]);
  expect(report.verified).toHaveLength(16);
  const m = await load(source);
  const s = { a: 7n, b: 2n, c: '' };
  expect([m.a(), m.b(), m.c(), m.d(), m.e(), m.f(), m.h(s), m.i(s)]).toEqual([18n, 13n, 13n, 12n, 52n, 9, 5n, 9n]);
  expect([m.bump({ a: 1n }), m.twice({ twice: 4n }), m.last({ low: 1n, size: undefined })]).toEqual([2n, 8n, 9n]);
});

test.each([
  [
    'swapped fields',
    'result === b - a',
    '{ a, b: c }: { a: bigint; b: bigint }, b: bigint',
    'c - a',
    [{ a: 0n, b: 1n }, 5n],
  ],
  ['the default of a given field', 'result === 1n', '{ a = 1n }: { a?: bigint }', 'a', [{ a: 2n }]],
  ['a function that reads a field', 'result === a', '{ a }: { a: bigint }', '(() => a + 1n)()', [{ a: 1n }]],
  ['a parameter with the name of the function', 'result === 1n', '{ f }: { f: bigint }', 'f', [{ f: 2n }]],
  [
    'two reads of one object',
    'result === 0n',
    '{ a }: S, { b }: S',
    'a - b',
    [
      { a: 1n, b: 0n },
      { a: 1n, b: 0n },
    ],
  ],
] as const)('refutes a wrong contract about %s', async (_, ensures, params, value, args) => {
  const source = `type S = { a: bigint; b: bigint };
/** @ensures ${ensures} */
export function f(${params}): bigint { return ${value}; }`;
  const report = await verify([save(source)]);
  expect(report.verified).toEqual([]);
  expect(messages(report)).toEqual(['Postcondition failed']);
  const { f } = await load(source);
  const result = f(...([...args] as unknown[]));
  // Each contract compares the result with a constant or with the second argument.
  expect(result).not.toBe(ensures.includes('b - a') ? 5n : ensures.endsWith('0n') ? 0n : 1n);
});

test('a wrong default at a call fails and Node agrees', async () => {
  const source = `function g({ a = 1n, b }: { a?: bigint; b: bigint } = { b: 5n }): bigint { return a + b; }
/** @ensures result === 2n */
export function omitted(): bigint { return g({ b: 0n }); }
/** @ensures result === 5n */
export function whole(): bigint { return g(); }`;
  const report = await verify([save(source)], { inlineCalls: true });
  expect(report.verified).toEqual(['g']);
  expect(report.diagnostics).toMatchObject([
    { message: 'Postcondition failed', counterexample: { $result: '1' } },
    { message: 'Postcondition failed', counterexample: { $result: '6' } },
  ]);
  const { omitted, whole } = await load(source);
  expect([omitted(), whole()]).toEqual([1n, 6n]);
});

const calls = `type P = { a?: bigint; b?: bigint; c?: bigint; [key: string]: unknown };
function g({ a = 1n }: P): bigint { return a; }
/** @ensures true */
function fails(x: bigint): bigint { if (x > 0n) throw new Error('no'); return x; }
/** @ensures true */
export function f(p: { a?: bigint; b?: bigint; c: bigint }, q: { b: bigint }, x: bigint): bigint { return VALUE; }`;
test.each([
  ['an optional field of the caller', 'g(p)', 'p.a can be undefined'],
  // The object behind q can have a field `a` that its type does not mention.
  ['a type without the field', 'g(q)', 'needs a field a of a supported type'],
  ['a value that can be undefined', 'g({ a: x > 1n ? x : undefined })', 'Expected bigint, got bigint|undefined'],
  // The object would inherit the field from the value.
  ['a prototype', 'g({ __proto__: q })', 'Expected a named data field'],
  ['a spread', 'g({ ...p })', 'Expected a named data field'],
  ['the result of a call', 'g(((): P => ({}))())', 'Expected a record parameter or a fresh record literal'],
])('rejects an argument with %s', async (_, value, message) => {
  const report = await verify([save(calls.replace('VALUE', value))]);
  expect(report.verified).not.toContain('f');
  expect(messages(report).join('\n')).toContain(message);
});

test('the type of a parameter pattern can follow from scalar defaults', async () => {
  const source = `/** @ensures lossy: result === allowLossy */
  export function isAllowed(size:number, { allowLossy = false } = {}): boolean {
    return allowLossy;
  }`;
  expect(await verify([save(source)])).toEqual({ verified: ['isAllowed'], diagnostics: [] });
  const failure = await verify([save(source.replace('result === allowLossy', 'result === false'))]);
  expect(failure.diagnostics).toMatchObject([
    {
      line: 1,
      clause: 'lossy',
      message: 'Postcondition failed',
      counterexample: { allowLossy: 'true', $result: 'true' },
    },
  ]);
});

test('calls supply or override inferred defaults by field name', async () => {
  const source = `/** @ensures result === label + suffix */
  function text({prefix:label = 'A', suffix = 'B'} = {}): string { return label + suffix; }
  /** @ensures result === 'ABACDB' */
  export function read(): string { return text() + text({suffix:'C'}) + text({prefix:'D'}); }`;
  expect(await verify([save(source)])).toEqual({ verified: ['text', 'read'], diagnostics: [] });
});

test('a default alone cannot supply an inferred object field', async () => {
  const source = `/** @ensures true */
  export function read({ config = {size: 0} } = {}): number { return config.size; }`;
  expect(messages(await verify([save(source)]))[0]).toMatch(/only number, bigint, boolean and string fields/);
});

test('a value that nothing reads can be a name or a literal', async () => {
  const report = await verify([save(calls.replace('VALUE', 'g({ b: x }) + g({ b: 1n }) + g({ b: q.b })'))]);
  expect(report).toMatchObject({ verified: ['g', 'fails', 'f'], diagnostics: [] });
});

test.each([
  ['a rest element', '{ ...r }: S', 'Rest elements are unsupported'],
  ['a computed key', "{ ['a']: x }: S", 'Computed and quoted keys are unsupported'],
  ['a quoted key', "{ 'a': x }: S", 'Computed and quoted keys are unsupported'],
  ['an array pattern', '[x]: bigint[]', 'fixed-length tuple parameter'],
  ['a tuple pattern with a rest element', '[x,...xs]:[bigint,bigint]', 'without defaults or rest'],
  ['a tuple pattern with a default', '[x = 1n]:[bigint]', 'without defaults or rest'],
  ['a nested array pattern', '{ xs: [x] }: S', 'Array patterns are unsupported'],
  ['an array', '{ length }: bigint[]', 'needs an inline object type'],
  ['a generic type', '{ size }: Map<"a", bigint>', 'needs an inline object type'],
  ['a default that calls', '{ a = k() }: { a?: bigint }', 'must be constant'],
  ['a default that reads another name', '{ a, o = a }: S', 'must be constant'],
  ['a default of a nested pattern', '{ n: { a } = { a: 1n } }: { n?: { a: bigint } }', 'nested pattern cannot have'],
  ['a default that reads a name', '{ a }: { a: bigint } = Z', 'must be constant'],
  ['one field twice', '{ a, a: b }: S', 'reads a twice'],
  ['a field that every object has', '{ toString = 1n }: { toString?: bigint }', 'Every object has a member toString'],
])('rejects %s', async (_, params, message) => {
  const report = await verify([
    save(`type S = { a: bigint; o?: bigint; xs: bigint[] };
const Z = { a: 1n };
function k(): bigint { return 1n; }
/** @ensures true */
export function f(${params}): bigint { return 1n; }`),
  ]);
  expect(report.verified).not.toContain('f');
  expect(messages(report).join('\n')).toContain(message);
});

test.each([
  ['an array', 'xs[0] === 1n ? a : 2n', 'Array index out of bounds'],
  ['a function', 'on()', 'Only direct calls to verified functions'],
])('a binding of %s is an error only where it is used', async (_, value, message) => {
  const source = (result: string) => `/** @ensures true */
export function f({ a, o, xs, on }: { a: bigint; o?: { v: bigint }; xs: bigint[]; on(): bigint }): bigint { return ${result}; }`;
  expect(await verify([save(source('a'))])).toEqual({ verified: ['f'], diagnostics: [] });
  const report = await verify([save(source(value))]);
  expect(report.verified).toEqual([]);
  expect(messages(report).join('\n')).toContain(message);
});

test('a default must satisfy the type of its field, also one that no caller uses', async () => {
  const source = (params: string) => `import type { uint8 } from '@verifyscript/core';
/** @ensures 0 <= a && a <= 255 */
export function f(${params}): boolean { return true; }`;
  for (const params of ['{ a = 300 }: { a?: uint8 }', '{ a = 3 }: { a?: uint8 } = { a: 300 }'])
    expect(messages(await verify([save(source(params))]))).toEqual(['Type invariant failed: uint8']);
  expect(messages(await verify([save(source('{ a = 3 }: { a?: uint8 } = { a: 30 }'))]))).toEqual([]);
});

test('an executable method can destructure a parameter but a spec function cannot', async () => {
  const report = await verify([
    save(
      `spec function pos({ a }: { a: int }): boolean { return a > 0; }
export function f(a: int): int { return a; }`,
      'vts',
    ),
    save(
      'class K {\n/** @param {{ a: number }} p\n * @returns {number}\n * @ensures Object.is(result, a) */\nm({ a }) { return a; }\n}',
      'js',
    ),
  ]);
  expect(report.verified).toEqual(['f', 'K.m']);
  expect(messages(report).join('\n')).toContain('Object patterns are supported only on parameters of first-order');
});

test('compiled patterns run, and their contracts verify again', async () => {
  const source = `interface Options { a?: int; b: int }
export function add({ a = 2, b: c }: Options, k: int = 1): int
  requires -9 < a && a < 9 && -9 < c && c < 9 && 0 <= k && k < 9;
  ensures result === a + c + k;
{
  return a + c + k;
}
export function six(): int
  ensures result === 6;
{
  return add({ b: 3 });
}`;
  const file = save(source, 'vts');
  const result = await compile([file]);
  expect(result.diagnostics).toEqual([]);
  const { javascript } = result.outputs[0]!;
  const { add, six } = await run(javascript);
  expect([add({ b: 3 }), add({ a: 0, b: 1 }, 0), six()]).toEqual([6, 1, 6]);
  expect(await verify([save(javascript, 'js')])).toEqual({ verified: ['add', 'six'], diagnostics: [] });
  expect(messages(await compile([file], { checkedExports: true }))).toEqual([
    'Checked exports cannot destructure a parameter. Name it and read its fields',
  ]);
});

test('a recursive type can be compiled unless a contract comment has to spell it', async () => {
  const tree = 'interface Tree { v: int; next: Tree }\n';
  const good = await compile([save(tree + 'export function f(v: int): int { return v; }', 'vts')]);
  expect(good.diagnostics).toEqual([]);
  const bad = await compile([save(tree + 'export function f(t: Tree): int { return t.v; }', 'vts')]);
  expect(messages(bad)).toEqual(['A recursive type has no JSDoc form']);
});

test('a default replaces undefined in a literal, but a value that can be missing is not passed for a field', async () => {
  const source = (call: string, param = 'n: bigint | undefined') => `
/** @ensures result === scale */
function scaled({ scale = 1n }: { scale?: bigint }): bigint { return scale; }
/** @ensures n !== undefined || result === 1n */
export function f(${param}): bigint { ${call} }`;
  const good = 'if (n === undefined) return scaled({}); return scaled({ scale: n });';
  const report = await verify([save(source(good))]);
  expect(report).toEqual({ verified: ['scaled', 'f'], diagnostics: [] });
  const wrong = good.replace('return scaled({})', 'return scaled({ scale: 2n })');
  const code = source(wrong);
  expect(messages(await verify([save(code)]))).toEqual(['Postcondition failed']);
  expect((await load(code)).f(undefined)).toBe(2n);
  const literal = source('return scaled({ scale: undefined });');
  expect(await verify([save(literal)])).toEqual({ verified: ['scaled', 'f'], diagnostics: [] });
  expect((await load(literal)).f(undefined)).toBe(1n);
  expect(messages(await verify([save(literal.replace('result === 1n', 'result === 2n'))]))).toEqual([
    'Postcondition failed',
  ]);
  const { verified, diagnostics } = await verify([save(source('return scaled({ scale: n });'))]);
  expect(verified).toEqual(['scaled']);
  expect(diagnostics[0]!.message).toContain('Expected bigint, got bigint|undefined');
});

test.each([['{ s = undefined }: { s?: bigint }', 's ?? 0n', 'must be constant']])(
  'rejects %s with a value that can be missing',
  async (param, value, message) => {
    const report = await verify([
      save(`/** @ensures true */\nexport function f(${param}): bigint { return ${value}; }`),
    ]);
    expect(report.verified).toEqual([]);
    expect(messages(report).join()).toContain(message);
  },
);

test('a field that is not read can be missing', async () => {
  const report = await verify([
    save(`/** @ensures result === t */
function last({ s, t }: { s?: bigint; t: bigint; u: bigint | null }): bigint { return t; }
/** @ensures result === n */
export function f(n: bigint, u: bigint | null): bigint { return last({ u, t: n }); }`),
  ]);
  expect(report).toEqual({ verified: ['last', 'f'], diagnostics: [] });
});

test.each(['x: Row["b"]', 'x: typeof limit', 'x: Byte'])('the range of a field %s is not lost', async (field) => {
  const report = await verify([
    save(`import type { uint8 } from '@verifyscript/core';
interface Row { b: uint8 }
type Byte = uint8;
const limit = 5 as uint8;
/** @ensures result <= 255 */
export function f(p: { ${field}; y: number }): number { return p.x; }`),
  ]);
  expect(report.verified).toEqual([]);
});

const unread = `/** @ensures result === a */
function f({ a }: { a: bigint; b?: unknown; c?: unknown }): bigint { return a; }
/** @requires n > 0n
 * @ensures result === n */
function positive(n: bigint): bigint { return n; }
/** @ensures n > 0n */
function guard(n: bigint): bigint { if (n <= 0n) throw new Error('not positive'); return n; }
/** @ensures result === n */
export function g(n: bigint, xs: readonly number[], s: { v: bigint; on(): void }): bigint { return f(ARGUMENT); }`;
test.each([
  '{ a: n, b: { c: 2n, d: { e: "x" } } }',
  '{ a: n, b: [1, { c: s.v }], c: xs }',
  '{ a: n, b: () => { throw new Error("never called"); } }',
  '{ a: n, b: guard(n) }',
  '{ a: n, b: [...xs] }',
  '{ a: n, b: new Map(), c: new Set() }',
  '{ a: n, b: positive }',
  '{ b: { c: guard(n) }, a: positive(n) }',
  '{ a: n, b: n === 0n ? 0n : 1n / n }',
])('accepts %s, which gives a value to a field that is not read', async (argument) => {
  const report = await verify([save(unread.replace('ARGUMENT', argument))]);
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toContain('g');
  expect(report.mayThrow ?? []).toEqual(argument.includes('guard') ? ['guard', 'g'] : ['guard']);
});
test.each([
  ['{ a: n, b: 1n / n }', 'Division by zero'],
  ['{ a: n, b: { c: [positive(n)] } }', 'Precondition failed calling positive'],
  // JavaScript calls `positive` before the guard.
  ['{ a: positive(n), b: guard(n) }', 'Precondition failed calling positive'],
  ['{ a: n, b: s.on() }', 'is a function of an object parameter'],
  ['{ a: n, b: { __proto__: xs } }', 'Expected a named data field'],
  ['{ a: n, b: [...xs, ...xs] }', 'Unsupported expression'],
])('rejects %s, whose value does something', async (argument, message) => {
  const report = await verify([save(unread.replace('ARGUMENT', argument))]);
  expect(report.verified).not.toContain('g');
  expect(messages(report).join()).toContain(message);
});

test('an unread field cannot hide a call to a user constructor named Map', async () => {
  const source = `class Map { constructor() { throw new Error('not a map'); } }
${unread.replace('ARGUMENT', '{ a: n, b: new Map() }')}`;
  const report = await verify([save(source)]);
  expect(report.verified).not.toContain('g');
  expect(messages(report).join()).toContain('Map must be a supplied function declaration or constant');
});

// Reading a parameter or a field that its type declares as data does nothing else.
const copies = `interface Meta { tags: string[] }
interface Order {
  total: bigint; tags: string[]; meta: Meta; log(): void; names: Map<string, string>;
  maybe?: Meta; readonly index: { [key: string]: string }; get live(): string[];
}
/** @ensures result === o.total */
export function total(o: { total: bigint; tags: unknown }): bigint { return o.total; }
`;
test('accepts an unread field that is copied from a parameter', async () => {
  const source = `${copies}/** @ensures result === o.total + 1n */
export function withFee(o: Order): bigint { return total({ total: o.total + 1n, tags: o.tags }); }
/** @ensures result === o.total */
export function nested(o: Order): bigint { return total({ total: o.total, tags: { a: o.meta.tags, b: [o.maybe, o.log] } }); }
/** @ensures result === n */
export function plain(n: bigint, tags: string[]): bigint { return total({ total: n, tags }); }
/** @ensures result === n */
export function pattern({ total: n, meta: { tags } }: Order): bigint { return total({ total: n, tags }); }`;
  expect(await verify([save(source)])).toEqual({
    verified: ['total', 'withFee', 'nested', 'plain', 'pattern'],
    diagnostics: [],
  });
  const { withFee, nested, plain, pattern } = await load(source);
  const order = { total: 4n, tags: ['a'], meta: { tags: [] }, log() {} };
  expect([withFee(order), nested(order), plain(3n, []), pattern(order)]).toEqual([5n, 4n, 3n, 4n]);
});
test('the size of a Map field can be passed as an unread field', async () => {
  const source = `${copies}/** @ensures result === o.total */
export function f(o: Order): bigint { return total({ total: o.total, tags: o.names.size }); }`;
  expect(await verify([save(source)])).toEqual({ verified: ['total', 'f'], diagnostics: [] });
  expect((await load(source)).f({ total: 4n, names: new Map() })).toBe(4n);
});
test('a copied field proves nothing', async () => {
  const source = `${copies}/** @ensures result === o.total + 1n */
export function wrong(o: Order): bigint { return total({ total: o.total, tags: o.tags }); }`;
  const report = await verify([save(source)]);
  expect(report.verified).toEqual(['total']);
  expect(messages(report)).toEqual(['Postcondition failed']);
  expect((await load(source)).wrong({ total: 4n, tags: [] })).not.toBe(5n);
});
test.each([
  ['o.live', 'Expected a data field'],
  ['o.log()', 'is a function of an object parameter'],
  ['o.tags[0]', 'Array index out of bounds'],
  ['o.maybe?.tags', 'Record fields must be'],
  ['o.index[o.total.toString()]', 'Read record fields by name'],
  ['new Map([[1, 2]])', 'Unsupported expression'],
  ['(o.tags = [])', 'in a statement of its own'],
])('rejects %s for an unread field', async (value, message) => {
  const report = await verify([
    save(`${copies}/** @ensures true */
export function f(o: Order): bigint { return total({ total: o.total, tags: ${value} }); }`),
  ]);
  expect(report.verified).toEqual(['total']);
  expect(messages(report).join()).toContain(message);
});
// A getter of the argument would run where the called function reads the field.
const getters = `interface Big { big: string[] }
interface Data { a: bigint; big: string[] }
interface H { a: bigint; get big(): string[] }
interface N { a: bigint; s: H }
/** @ensures result === o.a */
export function f(o: { a: bigint; x: unknown }): bigint { return o.a; }
/** @ensures result === o.a */
export function copy(o: Data): bigint { return f({ a: o.a, x: o.big }); }
/** @ensures result === o.a */
export function inner(o: { a: bigint; s: Big }): bigint { return f({ a: o.a, x: o.s.big }); }
/** @ensures result === o.a */
export function maybe(o: { a: bigint; big?: string[] }): bigint { return f({ a: o.a, x: o.big }); }
/** @ensures result === 0n */
export function pattern({ a, big }: Data): bigint { return 0n; }
/** @ensures true */
export function two(o: { p: Data; q: Data }): bigint { return f({ a: o.p.a, x: o.q.big }); }
/** @ensures true */
export function method(o: { a: bigint; log(): void }): bigint { return f({ a: o.a, x: o.log }); }
/** @ensures true */
export function generic<T extends Big>(o: { a: bigint; s: T }): bigint { return f({ a: o.a, x: o.s.big }); }
/** @ensures true */
export function union(o: { a: bigint; s: { k: 'a'; big: string[] } | { k: 'b' } }): bigint { return o.a; }
interface L { v: bigint; next: L | null; big: string[] }
/** @ensures true */
export function list(o: { a: bigint; l: L }): bigint { return o.a; }
interface Grow<T> { v: T; next: Grow<Grow<T>> | null }
/** @ensures true */
export function grow(o: { a: bigint; l: Grow<string> }): bigint { return o.a; }
`;
const checker = ['f', 'copy', 'inner', 'maybe', 'pattern', 'two', 'method', 'generic', 'union', 'list', 'grow'];
const noField = (name: string) => `does not declare ${name} as a plain field`;
test.each(['copy', 'pattern'])('a getter does not run unseen in %s', async (name) => {
  const source = `${getters}/** @ensures result === 0n */
export function u(h: H): bigint { const before = h.a; const k = ${name}(h); return h.a - before; }`;
  const report = await verify([save(source)]);
  expect(report.verified).toEqual(checker);
  expect(messages(report).join()).toContain(noField('big'));
  const object = {
    a: 1n,
    get big() {
      this.a = 9n;
      return [];
    },
  };
  expect((await load(source)).u(object)).toBe(8n);
});
test.each([
  ['a nested getter', '(h: N)', 'inner(h)', 's.big'],
  ['a nested getter in a literal', '(h: N)', 'inner({ a: 1n, s: h.s })', 's.big'],
  ['parentheses', '(h: N)', 'inner({ a: 1n, s: (h.s) })', 's.big'],
  ['the second field of a type', '(p: Data, q: H)', 'two({ p, q })', 'q.big'],
  ['a getter for a method', '(h: { a: bigint; get log(): () => void })', 'method(h)', 'log'],
  ['a type that leaves out an optional field', '(h: { a: bigint })', 'maybe(h)', 'big'],
  ['a union', '(h: { a: bigint; s: Big | H })', 'inner(h)', 's.big'],
  ['a member of a union', "(h: { a: bigint; s: { k: 'a'; get big(): string[] } })", 'union(h)', 's.big'],
  ['an intersection', '(h: { a: bigint; s: Big & { get big(): string[] } })', 'inner(h)', 's.big'],
  ['a mapped type', "(h: { a: bigint; s: Pick<H, 'big'> })", 'inner(h)', 's.big'],
  ['a type parameter', '(h: N)', 'generic(h)', 's.big'],
  ['a type parameter in a literal', '(h: N)', 'generic({ a: 1n, s: h.s })', 's.big'],
  [
    'a recursive type',
    '(h: { a: bigint; l: { v: bigint; next: { v: bigint; next: null; get big(): string[] }; big: string[] } })',
    'list(h)',
    'l.next.big',
  ],
])('rejects a call with %s', async (_, param, call, name) => {
  const report = await verify([
    save(`${getters}/** @ensures true */\nexport function u${param}: bigint { return ${call}; }`),
  ]);
  expect(report.verified).toEqual(checker);
  expect(messages(report).join()).toContain(noField(name));
});
test('rejects a call with a field of type any', async () => {
  const report = await verify([
    save(`${getters}/** @ensures true */\nexport function u(h: { a: bigint; s: any }): bigint { return inner(h); }`),
  ]);
  expect(report.verified).toEqual(checker);
  expect(messages(report).join()).toContain('The type of s is any, which TypeScript accepts for every other type');
});
test.each([
  ['the same fields', '(h: Data)', 'copy(h)'],
  ['an optional field that both types declare', '(h: { a: bigint; big?: string[] })', 'maybe(h)'],
  ['a literal without an optional field', '(n: bigint)', 'maybe({ a: n })'],
  ['a mapped type', "(h: { a: bigint; s: Record<'big', string[]> })", 'inner(h)'],
  ['a union', "(h: { a: bigint; s: { k: 'b' } | { k: 'a'; big: string[] } })", 'union(h)'],
  ['a member of a union', "(h: { a: bigint; s: { k: 'b' } })", 'union(h)'],
  ['a recursive type', '(h: { a: bigint; l: R })', 'list(h)'],
  ['a type parameter', '(h: { a: bigint; s: Data })', 'generic(h)'],
])('accepts a call with %s', async (_, param, call) => {
  const source = `${getters}interface R { v: bigint; next: R | null; big: string[] }
/** @ensures true */\nexport function u${param}: bigint { return ${call}; }`;
  expect(await verify([save(source)])).toEqual({ verified: [...checker, 'u'], diagnostics: [] });
});
test('a hidden getter stays hidden through a type that says nothing about the field', async () => {
  const source = `${getters}/** @ensures true */
export function between(o: { a: bigint; s: Record<'big', string[]> }): bigint { return inner(o); }
/** @ensures true */
export function u(h: N): bigint { return between(h); }`;
  const report = await verify([save(source)]);
  expect(report.verified).toEqual([...checker, 'between']);
  expect(messages(report).join()).toContain(noField('s.big'));
});
test('types that grow without end are an error', async () => {
  const report = await verify([
    save(`${getters}interface Other<T> { v: T; next: Other<Other<T>> | null }
/** @ensures true */
export function u(h: { a: bigint; l: Other<string> }): bigint { return grow(h); }`),
  ]);
  expect(report.verified).toEqual(checker);
  expect(messages(report).join()).toContain('too many nested fields to compare');
});
test.each([
  ['a getter', 'get big(): string[] { return []; }', false],
  ['an accessor field', 'accessor big: string[] = [];', false],
  ['a field', 'big: string[] = [];', true],
])('a class with %s', async (_, member, accepted) => {
  const report = await verify([
    save(`${getters}class C { a = 1; ${member}
/** @ensures result === 1 */
one(): number { return 1; } }
/** @ensures true */
export function u(h: { a: bigint; s: C }): bigint { return inner(h); }`),
  ]);
  expect(report.verified.includes('u')).toBe(accepted);
  expect(messages(report).join().includes(noField('s.big'))).toBe(!accepted);
});
test.each([
  ['a cast', '{ get big(): string[] }', '{ a: 1n, s: /** @type {{ big: string[] }} */ (o.s) }'],
  ['a class', 'C', 'o'],
  [
    'a cast in a chain',
    '{ get big(): string[] }',
    '{ a: 1n, s: /** @type {{ a: bigint, s: { big: string[] } }} */ (o).s }',
  ],
])('%s in JavaScript does not hide a getter', async (_, type, argument) => {
  const source = `class C { get big() { return ['a']; }
/** @returns {number}
 * @ensures result === 1 */
one() { return 1; } }
/** @param {{ a: bigint, s: { big: string[] } }} o
 * @returns {bigint}
 * @ensures result === o.a */
export function g(o) { return o.a; }
/** @param {{ a: bigint, s: ${type} }} o
 * @returns {bigint}
 * @ensures true */
export function u(o) { return g(${argument}); }`;
  const report = await verify([save(source, 'js')]);
  expect(report.verified).toEqual(['g', 'C.one']);
  expect(messages(report).join()).toMatch(/does not declare (s\.)?big as a plain field/);
});
test.each([
  ['{ a, big }: H', 'Expected a data field'],
  ['{ a, s: { big } }: N', 'Expected a data field'],
  ['{ a, big }: { a: bigint; get big(): string[]; [key: string]: unknown }', 'Expected a data field'],
])('the pattern %s cannot read what is no field', async (param, message) => {
  const report = await verify([
    save(`${getters}/** @ensures true */\nexport function u(${param}): bigint { return 0n; }`),
  ]);
  expect(report.verified).toEqual(checker);
  expect(messages(report).join()).toContain(message);
});
test.each([
  ['H', 'const s: Data = h; return copy(s);', noField('big')],
  ['N', 'const s: Big = h.s; return inner({ a: 1n, s });', noField('big')],
  ['N', 'const { s }: { s: Big } = h; return inner({ a: 1n, s });', noField('s.big')],
  ['N', 'return copy(h.s satisfies Data);', noField('big')],
])('no other place gives an object of type %s a new type: %s', async (type, body, message) => {
  const report = await verify([
    save(`${getters}/** @ensures true */\nexport function u(h: ${type}): bigint { ${body} }`),
  ]);
  expect(report.verified).toEqual(checker);
  expect(messages(report).join()).toContain(message);
});
test('checked exports check the fields that the body copies', async () => {
  const file = save(`/** @ensures result === o.a */
export function f(o: { a: bigint; x: unknown }): bigint { return o.a; }
interface O { a: bigint; q: { t: string[] }; note?: string[]; log(): void }
/** @ensures result === o.a */
export function g(o: O): bigint { return f({ x: [o.q.t, o.note, o.log], a: o.a }); }`);
  const { outputs, diagnostics } = await compile([file], { checkedExports: true });
  expect(diagnostics).toEqual([]);
  const { g } = await run(outputs[0]!.javascript);
  const good = { a: 1n, q: { t: [] }, log() {} };
  expect([g(good), g({ ...good, note: [] })]).toEqual([1n, 1n]);
  expect(() => g({ a: 1n })).toThrow('invalid argument o.q');
  expect(() => g({ ...good, q: null })).toThrow('invalid argument o.q');
  expect(() => g({ a: 1n, q: good.q })).toThrow('invalid argument o.log');
  const getter = (object: object, name: string) => Object.defineProperty(object, name, { get: () => [] });
  expect(() => g({ ...good, q: getter({}, 't') })).toThrow('invalid argument o.q.t');
  expect(() => g(getter({ ...good }, 'note'))).toThrow('invalid argument o.note');
});
test.each(['const p = { total: 1n, tags }; return total(p);', '({ tags }).tags.push("a"); return 1n;'])(
  'a mutable array cannot be kept in an object: %s',
  async (body) => {
    const report = await verify([
      save(`${copies}/** @ensures true */\nexport function f(tags: string[]): bigint { ${body} }`),
    ]);
    expect(report.verified).toEqual(['total']);
    expect(messages(report).join()).toContain('Array parameter tags can only be read here');
  },
);
test.each(['g', '[g]', '{ g }'])('a ghost value cannot be the value %s of an unread field', async (value) => {
  const source = `function total(o: { total: bigint; tags: unknown }): bigint
  ensures result === o.total;
{ return o.total; }
export function f(n: bigint): bigint
  ensures result === n;
{ ghost const g = n; return total({ total: n, tags: ${value} }); }`;
  const report = await verify([save(source, 'vts')]);
  expect(report.verified).toEqual(['total']);
  expect(messages(report)).toEqual(['Ghost values cannot affect executable code']);
});

test('a pattern can leave out a field with a range, because the function cannot read it', async () => {
  const source = `import type { uint8 } from '@verifyscript/core';
/** @ensures result === a */
export function f({ a }: { a: bigint; b: uint8 }): bigint { return a; }
/** @ensures result === 1n */
export function g(): bigint { return f({ a: 1n, b: 300 }); }
/** @ensures result <= 255 */
export function h({ a }: { a: number; b: uint8 }): number { return a; }
/** @ensures result <= 255 */
export function i({ a }: { a: number; b: uint8 }): number { return b; }`;
  const report = await verify([save(source.slice(0, source.lastIndexOf('/**')))]);
  expect(report.verified).toEqual(['f', 'g']);
  expect(messages(report)).toEqual(['Postcondition failed']);
  expect((await verify([save(source)])).verified).toEqual([]);
});

test('a type can name an imported constant whose value is unknown', async () => {
  const lib = save(`import type { uint8 } from '@verifyscript/core';
const slices = [(state: { gap: number; name: 'a' | 'b' }) => state];
export const reducer = slices[0]!;
export const byte = Number('5') as uint8;`);
  const name = `./${lib.split('/').at(-1)!.slice(0, -3)}`;
  const file = save(`import { reducer, byte } from '${name}';
type State = { props: ReturnType<typeof reducer> };
/** @ensures Object.is(result, state.props.gap) */
export function selectGap(state: State): number { return state.props.gap; }
/** @ensures result === 'a' */
export function selectName(state: State): string { return state.props.name; }
/** @ensures result <= 255 */
export function range(p: { x: typeof byte; y: number }): number { return p.x; }
/** @ensures true */
export function value(): number { return byte; }`);
  const report = await verify([file]);
  expect(report.verified).toEqual(['selectGap']);
  expect(messages(report)).toEqual([
    expect.stringContaining('byte is an imported constant whose value is unknown'),
    expect.stringContaining('without aliases'),
    'Postcondition failed',
  ]);
});

test.each([
  ["export const start: { gap: number } = { gap: 'x' };", "(typeof start)['gap']"],
  ["export const [start] = [(): { gap: number } => ({ gap: 'x' })];", "ReturnType<typeof start>['gap']"],
  ['export const start: { gap: number } = { gap: 1 };', "(typeof start)['gap']", 'f'],
  ['export const [start] = [(): { gap: number } => ({ gap: 1 })];', "ReturnType<typeof start>['gap']", 'f'],
])('an error in %s matters to the type %s', async (lib, type, ...verified) => {
  const name = `./${save(lib).split('/').at(-1)!.slice(0, -3)}`;
  const file = save(`import type { start } from '${name}';
/** @ensures typeof result === 'number' */
export function f(p: { v: ${type}; w: string }): number { return p.v; }`);
  const report = await verify([file]);
  expect(report.verified).toEqual(verified);
  expect(messages(report)).toEqual(verified.length ? [] : [expect.stringMatching(/^TS2322 /)]);
});

test('ArrayLike has an arbitrary numeric length', async () => {
  const source = `
/** @ensures Object.is(result, xs.length) */
export function length(xs: ArrayLike<number>): number { return xs.length; }
/** @ensures result */
export function wrong(xs: ArrayLike<number>): boolean { return Number.isInteger(xs.length) && xs.length >= 0; }
/** @ensures result */
export function caller(xs: ArrayLike<number>): boolean { return Object.is(length(xs), xs.length); }
/** @ensures result === (xs === undefined ? false : xs.length > 0) */
export function positive(xs?: ArrayLike<string>): boolean { return xs !== undefined && xs.length > 0; }
`;
  const report = await verify([save(source)]);
  expect(messages(report)).toEqual(['Postcondition failed']);
  expect(report.verified).toEqual(['length', 'caller', 'positive']);
  const module = await load(source);
  for (const n of [-1, 0.5, NaN, Infinity]) expect(module.wrong({ length: n })).toBe(false);
  expect(module.positive('x')).toBe(true);
});
test('ArrayLike does not promise that an element exists or allow a local type to pose as the standard one', async () => {
  const read = await verify([
    save('/** @ensures true */\nexport function f(xs: ArrayLike<number>): number { return xs[0]; }'),
  ]);
  expect(read.verified).toEqual([]);
  const own = await verify([
    save(`interface ArrayLike<T> { length: string; x: T }
  /** @ensures result.length >= 0 */
  export function f(xs: ArrayLike<number>): string { return xs.length; }`),
  ]);
  expect(own.verified).toEqual(['f']);
});

// A field that has a value is there. An object can have one that its type leaves out, and one that holds undefined.
test.each([
  ['o: { a?: number }', "'a' in o", 'o.a === undefined || result', true, [{}, { a: 1 }, { a: undefined }]],
  // An object can inherit the field.
  ['o: { a?: number }', "o.hasOwnProperty('a')", 'o.a === undefined || result', false],
  ['o: { a: number }', "o.hasOwnProperty('a')", 'result', false],
  [
    'o: { a?: number }',
    "!o.hasOwnProperty('a') || o.a === undefined || o.a >= 0",
    'o.a !== undefined || result',
    true,
    [{}, { a: 1 }, { a: -1 }, { a: undefined }, Object.create({ a: -1 })],
  ],
  ['o: { a?: number }', "'a' in o", 'result === (o.a !== undefined)', false],
  ['o: { a?: number }', "!o.hasOwnProperty('a')", 'result === (o.a === undefined)', false],
  ['o: { a: number }', "'a' in o", 'result', true, [{ a: 1 }]],
  ['o: { a: number }', "'b' in o", '!result', false],
  ['o: { a: number }', "o.hasOwnProperty('b')", 'result', false],
  ['o: { a: number }', "('b' in o) === ('b' in o)", 'result', false],
  ['o: { a: { b: number } }', "'a' in o", 'result', true, [{ a: { b: 1 } }]],
  ['o: { a?: { b: number } }', "'a' in o", 'result', false],
  ['o: { a: { b?: string | null } }', "'b' in o.a", 'o.a.b == null || result', true, [{ a: {} }, { a: { b: 'x' } }]],
  ['o: { a?: number } | null', "o !== null && 'a' in o", 'o !== null || !result', true, [null, {}, { a: 1 }]],
  ['o: { a?: number } | null', "'a' in o!", 'true', false],
  ['os: readonly { a?: number }[]', "'a' in os[0]!", 'true', false],
  ['o: Record<string, number>', "'a' in o", 'true', true, [{}, { a: 1 }]],
  ['o: { a?: number }, k: string', 'k in o', 'true', true],
  // A string or a symbol has these types, and the operator in throws for it.
  ['o: { length: number }', "'length' in o", 'result', false],
  ['o: { description: string | undefined }', "'description' in o", 'true', false],
  [
    'o: { a?: number; hasOwnProperty(k: string): boolean }',
    "o.hasOwnProperty('a')",
    'o.a === undefined || result',
    false,
  ],
])('has(%s) returns %s with %s', async (param, value, post, ok, inputs: unknown[] = []) => {
  const source = `/** @ensures ${post} */\nexport function f(${param}): boolean { return ${value}; }`;
  const report = await verify([save(source)]);
  expect({ ok: report.verified.includes('f'), messages: messages(report) }).toMatchObject({ ok });
  const { f } = await load(source);
  for (const o of inputs) expect(new Function('o', 'result', `return ${post}`)(o, f(o))).toBe(true);
});

test('a contract cannot use hasOwnProperty on a record', async () => {
  const report = await verify([
    save("/** @requires o.hasOwnProperty('a') */\nexport function f(o: { a?: number }): number { return 0; }"),
  ]);
  expect(messages(report).join('\n')).toContain('A test whether an object has a member is unsupported in a contract');
});

test('a cast to an extra field reads an unknown value until it is tested', async () => {
  const source = `type Reply = { status: number };
/** @ensures result === undefined || result.length >= 0 */
export function replyUrl(reply: Reply): string | undefined {
  const r = reply as unknown as { url?: string };
  return typeof r.url === 'string' ? r.url : undefined;
}`;
  const report = await verify([save(source)]);
  expect(messages(report)).toEqual([]);
  expect(report.verified).toEqual(['replyUrl']);
  expect(
    (await verify([save(source.replace("typeof r.url === 'string' ? r.url : undefined", 'r.url'))])).verified,
  ).toEqual([]);
  expect(messages(await verify([save(source.replace('>= 0', '> 0'))]))).toContain('Postcondition failed');
  const getter =
    source +
    "\nexport function hidden() { let read = false; const input = { status: 0, get url() { if (read) return { length: -1 }; read = true; return 'url'; } }; return replyUrl(input); }";
  expect(messages(await verify([save(getter)]))).toContainEqual(expect.stringContaining('Field url can be a getter'));
  const { outputs, diagnostics } = await compile([save(source)], { checkedExports: true });
  expect(diagnostics).toEqual([]);
  const { replyUrl } = await run(outputs[0]!.javascript);
  expect(replyUrl({ status: 200, url: 4 })).toBeUndefined();
  expect(replyUrl({ status: 200, url: 'url' })).toBe('url');
  expect(() => replyUrl(Object.defineProperty({ status: 200 }, 'url', { get: () => 'url' }))).toThrow(
    'invalid argument reply.url',
  );
});

test('checks a Boolean disjunction and remembers which branch picked a nullable record', async () => {
  const source = `type Snapshot = { id: string; total: number }
 type Usage = { session: Snapshot | null; weekly: Snapshot | null }
 /** @ensures result === (usage.session !== null || usage.weekly !== null) */
 export function hasWindow(usage: Usage): boolean {
   return Boolean(usage.session || usage.weekly)
 }
 /** @ensures implies(previous === undefined || previous.id !== id, result === 0) */
 export function reused(previous: Snapshot | undefined, id: string): number {
   const same = previous?.id === id ? previous : undefined
   return same === undefined ? 0 : same.total
 }`;
  expect((await verify([save(source)])).diagnostics).toEqual([]);
  expect(
    (await verify([save(source.replace(' || usage.weekly !== null', '').replace('result === 0', 'result === 1'))]))
      .diagnostics.length,
  ).toBeGreaterThanOrEqual(2);
});

test('an optional property may exist with the value undefined', async () => {
  const source = `/** @ensures target: !result || 'name' in value */
export function hasName(value: { name?: string | undefined }): boolean {
  return 'name' in value;
}`;
  expect(await verify([save(source)])).toMatchObject({ verified: ['hasName'], diagnostics: [] });
  for (const claim of ['!result || value.name !== undefined', "result || 'name' in value"]) {
    const r = await verify([save(source.replace("!result || 'name' in value", claim))]);
    expect(r.diagnostics).toMatchObject([
      { line: 1, clause: 'target', message: 'Postcondition failed', counterexample: { 'value.name': 'undefined' } },
    ]);
  }
});
test('a requirement on presence does not imply a defined value', async () => {
  const source = `/** @requires 'a' in o
 * @ensures target: result */
export function f(o:{a?:string | undefined}): boolean{return 'a' in o;}`;
  expect(await verify([save(source)])).toMatchObject({ verified: ['f'], diagnostics: [] });
  expect(
    (await verify([save(source.replace("return 'a' in o", 'return o.a !== undefined'))])).diagnostics,
  ).toMatchObject([{ line: 2, clause: 'target', message: 'Postcondition failed' }]);
});

test('two calls cannot assume the same presence for fields with equal values', async () => {
  const source = `/** @ensures result === ('a' in o) */
function has(o: {a?:string | undefined}):boolean { return 'a' in o; }
/** @ensures target: result */
export function compare():boolean { return has({}) === has({a:undefined}); }`;
  expect((await verify([save(source)])).diagnostics).toMatchObject([
    { line: 3, clause: 'target', message: 'Postcondition failed' },
  ]);
});

test('a text key may be present or absent in an indexed record', async () => {
  const source = `/** @ensures target: result === true || result === false */
export function hasIn(object: Readonly<Record<string, number>>, key: string): boolean {
 return key in object;
}`;
  expect(await verify([save(source)])).toMatchObject({ verified: ['hasIn'], diagnostics: [] });
  for (const claim of ['result', '!result']) {
    const report = await verify([save(source.replace('result === true || result === false', claim))]);
    expect(report.diagnostics).toMatchObject([
      { line: 1, clause: 'target', message: 'Postcondition failed', counterexample: { key: expect.any(String) } },
    ]);
  }
});

test('a tuple parameter gives names to the contract and the body', async () => {
  const source = `/** @requires Number.isFinite(a) && Number.isFinite(b)
    * @ensures notNegative: !(result < 0) */
   export function gap([a, b]: readonly [number, number]): number {
     return Math.abs(b - a);
   }`;
  expect(await verify([save(source)])).toEqual({ verified: ['gap'], diagnostics: [] });
  expect((await verify([save(source.replace('!(result < 0)', 'result < 0'))])).diagnostics).toMatchObject([
    {
      line: 2,
      clause: 'notNegative',
      message: 'Postcondition failed',
      counterexample: { a: expect.any(String), b: expect.any(String) },
    },
  ]);
});

test('a caller supplies the skipped tuple elements as well', async () => {
  const source = `/** @ensures result === b */
  export function last([,b]: readonly [bigint,bigint]):bigint {return b;}
  /** @ensures result === x */
  export function read(x:bigint):bigint { return last([42n,x]); }`;
  expect(await verify([save(source)])).toEqual({ verified: ['last', 'read'], diagnostics: [] });
});

test('a fresh local keeps the fields a loop leaves alone', async () => {
  await expectProofPair({
    source: `
type Item = { rank: number };
/** @ensures target: result.count === 0 */
export function subject(items: readonly Item[]): { rank: number; count: number } {
  const rank = { rank: 0, count: 0 };
  for (const item of items) rank.rank = item.rank;
  return rank;
}`,
    property: 'result.count === 0',
    replacement: 'result.count === 1',
    witness: {},
  });
});
test('a fresh local returns the assigned value in isolated JavaScript', async () => {
  const source = `/**
 * @param {string} value
 * @param {number} quality
 * @returns {{ value: string, quality: number }}
 * @ensures kept: result.value === value
 * @ensures stored: result.quality === quality || Number.isNaN(quality)
 */
export function accept(value, quality) {
  const type = { value: value, quality: 1 };
  type.quality = quality;
  return type;
}`;
  expect(await verify([save(source, 'js')])).toEqual({ verified: ['accept'], diagnostics: [] });
  const bad = await verify([save(source.replace('=== quality || Number.isNaN(quality)', '=== 1'), 'js')]);
  expect(bad.diagnostics).toMatchObject([
    { clause: 'stored', line: 6, message: 'Postcondition failed', counterexample: { quality: expect.any(String) } },
  ]);
});
test('a fresh local must have no other name when a field changes', async () => {
  const source = `/** @ensures result === 1 */
export function f(): number {
  const item = { rank: 1 };
  const alias = item;
  item.rank = 2;
  return alias.rank;
}`;
  expect(messages(await verify([save(source)])).join()).toContain('can only read it');
});
