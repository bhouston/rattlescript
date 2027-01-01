import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { compile, verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-tagged-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let count = 0;
function fixture(text: string, ext = 'ts') {
  const file = join(dir, `case${count++}.${ext}`);
  writeFileSync(file, text);
  return file;
}
async function check(text: string) {
  const { verified, diagnostics } = await verify([fixture(types + text)]);
  return { verified, messages: diagnostics.map((d) => d.message) };
}
const types = `import type { uint8 } from '@verifyscript/core';
type Shape = { readonly kind: 'square'; readonly side: bigint } | { readonly kind: 'none' };
interface Circle { type: 'circle'; r: uint8 }
interface Rect { type: 'rect'; w: uint8; h: uint8; name?: string }
type Dot = { type: 'dot' | 'point'; name?: string };
type Figure = (Circle | Rect) | Dot;
type Answer = { ok: true; value: bigint; note: string } | { ok: false; note: string };
type Coded = { code: 0; zero: bigint } | { code: 1; one: 0 | 1 } | { code: 2; list: readonly bigint[] };
type Clash = { kind: 'a'; v: bigint } | { kind: 'b'; v: string };
`;

test('Readonly distributes over tagged members and preserves numeric bounds', async () => {
  const code = (bound: number) => `type Frozen = Readonly<Figure>;
/** @ensures result <= ${bound} */
export function size(f: Frozen): number { return f.type === 'circle' ? f.r : 0; }`;
  expect(await check(code(255))).toEqual({ verified: ['size'], messages: [] });
  expect((await check(code(254))).messages).toEqual(['Postcondition failed']);
  const shadow =
    `type Readonly<T> = {type: 'circle'; r: number} | {type:'other'};
  ` + code(255);
  expect((await check(shadow)).verified).toEqual([]);
});

test('generic tagged parameters take the instantiated field types', async () => {
  const code = (claim: string) => `type Opt<T> = {kind: 'some'; value: T} | {kind: 'none'};
/** @ensures ${claim} */
export function value(x: Opt<bigint>): bigint { return x.kind === 'some' ? x.value : 0n; }`;
  expect(await check(code("result === (x.kind === 'some' ? x.value : 0n)"))).toEqual({
    verified: ['value'],
    messages: [],
  });
  expect((await check(code('result === 0n'))).messages).toEqual(['Postcondition failed']);
  const numeric = code('result <= 255').replaceAll('bigint', 'number').replace('0n', '0');
  expect((await check(numeric)).messages).toEqual(['Postcondition failed']);
  const getter = code('result === 0n').replace('value: T', 'get value(): T');
  expect((await check(getter)).verified).toEqual([]);
  const maybe = code('result === 0n')
    .replace('Opt<bigint>', 'Opt<bigint | undefined>')
    .replace('x.value :', '(x.value ?? 1n) :');
  expect((await check(maybe)).verified).toEqual([]);
});

test.each([
  [
    's: Shape',
    "switch (s.kind) { case 'square': return s.side; default: return 7n; }",
    "s.kind === 'square' ? s.side : 7n",
  ],
  ['s: Readonly<Shape>', "if (s.kind === 'none') return 7n; return s.side;", "s.kind === 'square' ? s.side : 7n"],
  [
    's: Shape',
    "const kind = s.kind; if (kind === 'square') return s.side; return 7n;",
    "s.kind === 'square' ? s.side : 7n",
  ],
  ['s: Shape', "const square = s.kind !== 'none'; return square ? s.side : 7n;", "s.kind === 'none' ? 7n : s.side"],
  // Every member is covered, so nothing can follow the switch.
  [
    'f: Figure',
    "switch (f.type) { case 'circle': return BigInt(f.r); case 'rect': return 1n; case 'dot': case 'point': return 2n; }",
    "f.type === 'circle' ? BigInt(f.r) : f.type === 'rect' ? 1n : 2n",
  ],
  // An optional field that two members have.
  [
    'f: Figure',
    "return f.type !== 'circle' && f.name === undefined ? 1n : 2n;",
    "f.type !== 'circle' && f.name === undefined ? 1n : 2n",
  ],
  // The tag can be a boolean or a number, and a field of every member needs no test.
  ['a: Answer', "return a.ok ? a.value : a.note === '' ? 1n : 2n;", "a.ok ? a.value : a.note === '' ? 1n : 2n"],
  ['c: Coded', 'return c.code === 0 ? c.zero : 7n;', 'c.code !== 0 ? 7n : c.zero'],
  // The tag is known where the names of a pattern are used.
  [
    's: Shape',
    "if (s.kind === 'square') { const { side: n } = s; return n; } return 7n;",
    "s.kind === 'square' ? s.side : 7n",
  ],
  // Callers.
  ['n: bigint', "return side({ kind: 'square', side: n });", 'n'],
  ['n: bigint', "return side({ kind: 'none' });", '-1n'],
  ['s: Shape', 'return side(s);', "s.kind === 'square' ? s.side : -1n"],
  ['q: { kind: "square"; side: bigint }', 'return side(q);', 'q.side'],
  ['q: { kind: "none" }', 'return side(q);', '-1n'],
  ['s: Shape', "return s.kind === 'square' ? only(s) : 0n;", "s.kind === 'square' ? s.side : 0n"],
  ["k: 'square' | 'none'", 'return side({ kind: k, side: 3n });', "k === 'square' ? 3n : -1n"],
  ['f: Circle | Dot', 'return width(f);', "f.type === 'circle' ? BigInt(f.r) : 0n"],
  // The object can have the field with another type, if the tag says that the called function does not read it.
  ['c: Clash', "return c.kind === 'b' ? noB(c) : 0n;", '0n'],
  ['c: Clash', 'return noB(c);', "c.kind === 'a' ? c.v : 0n"],
  ["c: { kind: 'a'; v: bigint } | { kind: 'b'; v?: undefined }", 'return noB(c);', "c.kind === 'a' ? c.v : 0n"],
  [
    "c: { kind: 'a'; v: uint8 } | { kind: 'b'; v: null }",
    "return c.kind === 'a' ? BigInt(c.v) : 0n;",
    "c.kind === 'a' ? BigInt(c.v) : 0n",
  ],
  // Also if it can be null there.
  ["c: { kind: 'b'; v: bigint | null } | { kind: 'c' }", "return c.kind === 'b' ? noB(c) : 0n;", '0n'],
  // Only the member that a literal fits needs its fields.
  [
    "m: { kind: 'a'; z: bigint } | { kind: 'b'; z: { q: bigint } }",
    "return m.kind === 'a' ? mixed({ kind: 'a', z: m.z }) : 2n;",
    "m.kind === 'a' ? 1n : 2n",
  ],
])('f(%s) { %s }', async (parameter, body, value) => {
  const text = (given: string) => `
/** @ensures result === (s.kind === 'square' ? s.side : -1n) */
function side(s: Shape): bigint { return s.kind === 'square' ? s.side : -1n; }
/** @ensures result === q.side */
function only(q: { kind: 'square'; side: bigint }): bigint { return q.side; }
/** @ensures result === (f.type === 'circle' ? BigInt(f.r) : 0n) */
function width(f: Figure): bigint { return f.type === 'circle' ? BigInt(f.r) : 0n; }
/** @ensures result === (c.kind === 'a' ? c.v : 0n) */
function noB(c: { kind: 'a'; v: bigint } | { kind: 'b' }): bigint { return c.kind === 'a' ? c.v : 0n; }
/** @ensures result === (m.kind === 'a' ? 1n : 2n) */
function mixed(m: { kind: 'a'; z: bigint } | { kind: 'b'; z: { q: bigint } }): bigint { return m.kind === 'a' ? 1n : 2n; }
/** @ensures ${given} */
export function f(${parameter}): bigint { ${body} }`;
  const helpers = ['side', 'only', 'width', 'noB', 'mixed'];
  expect(await check(text(`result === (${value})`))).toEqual({ verified: [...helpers, 'f'], messages: [] });
  expect(await check(text(`result !== (${value})`))).toEqual({ verified: helpers, messages: ['Postcondition failed'] });
});

test('a range or a list of values holds only in the members that have the field', async () => {
  const text = (body: string) => `
/** @ensures result <= 255 */
function r(f: { type: 'circle'; r: uint8 } | { type: 'line'; length: number }): number { return f.type === 'circle' ? f.r : 0; }
/** @ensures c.code !== 1 || result <= 1 */
export function one(c: Coded): number { return c.code === 1 ? c.one : 9; }
/** @requires Number.isSafeInteger(n) */
export function f(n: number): number { ${body} }`;
  expect(await check(text("return r({ type: 'line', length: n });"))).toMatchObject({ messages: [] });
  expect(await check(text("return r({ type: 'circle', r: 255 });"))).toMatchObject({ messages: [] });
  expect(await check(text("return r({ type: 'circle', r: n });"))).toEqual({
    verified: ['r', 'one'],
    messages: ['Precondition failed calling r'],
  });
});

// TypeScript accepts each of these, so only the proof can reject it.
test.each([
  [
    "(s: { kind: 'a'; v: bigint } | { kind: 'b'; v: bigint[] }): bigint { const v = s.v; return typeof v === 'bigint' ? v : 0n; }",
    's.v can be read only if s.kind is "a"',
  ],
  // Names such as uint8 have no form beside null.
  [
    "(s: { kind: 'a'; v: uint8 } | { kind: 'b'; v: null }): number { return s.v === null ? 0 : s.v; }",
    's.v can be read only if s.kind is "a"',
  ],
  ['(c: Clash): bigint { return wide(c as any as { kind: "a" | "b"; v?: bigint }); }', 'Expected a record parameter'],
  ['(c: { kind: "a" | "b"; v: any }): bigint { return noB(c); }', 'c.v can be something other than bigint'],
])('needs a proof of the tag in f%s', async (text, message) => {
  const { verified, messages } = await check(`
function noB(c: { kind: 'a'; v: bigint } | { kind: 'b' }): bigint { return c.kind === 'a' ? c.v : 0n; }
function wide(s: { kind: 'a' | 'b'; v?: bigint }): bigint { return s.v ?? 0n; }
export function f${text}`);
  expect(verified).toEqual(['noB', 'wide']);
  expect(messages).toEqual([expect.stringContaining(message)]);
});

const helper = `function no(x: never, why?: Date): never { throw new Error('Unexpected ' + JSON.stringify(x)); }
type Two = { kind: 'a'; v: bigint } | { kind: 'b' };
`;
const never = 'Type invariant failed: never';
test.each([
  ['return no(s);', 'return no(s as never);'],
  ['no(s); return 5n;', 'no(s as never); return 5n;'],
  ['throw no(s);', 'throw no(s as never);'],
  ['const x: never = s; return x;', 'const x: never = s as never; return x;'],
  [
    'const { kind } = s, x: never = s; throw new Error(`no ${x}`);',
    'const x: never = s as never; throw new Error(`no ${x}`);',
  ],
  ['s satisfies never; return 5n;', '(s as never) satisfies never; return 5n;'],
  ['return s satisfies never;', 'return s as never satisfies never;'],
  ['const r = no(s); return r;', 'const r = no(s as never); return r;'],
  ['let r = 0n; r = no(s); return r;', 'let r = 0n; r = no(s as never); return r;'],
  ['return 1n + (n > 1n ? no(s) : no(s));', 'return 1n + (n > 1n ? no(s as never) : no(s as never));'],
  ['throw new Error(`no ${s satisfies never}`);', 'throw new Error(`no ${(s as never) satisfies never}`);'],
  ["throw new Error('no ' + JSON.stringify(s));", 'const t: never = s as never; throw new Error(JSON.stringify(t));'],
  ['throw new Error(`no ${(s as any).kind}`);', 'throw new Error(no(s as never));'],
  ['void (s satisfies never); return 5n;', 'void ((s as never) satisfies never); return 5n;'],
  ['return s;', 'return (s as never) satisfies never;'],
])('proves that { %s } cannot run', async (unreachable, claimed) => {
  const text = (last: string, second = "case 'b': return 2n;") =>
    `${helper}/** @ensures result === (s.kind === 'a' ? s.v : 2n) */
export function f(s: Two, n: bigint): bigint { switch (s.kind) { case 'a': return s.v; ${second} default: { ${last} } } }
/** @ensures result === (s.kind === 'a' ? s.v : 2n) */
export function g(s: Two, n: bigint): bigint { if (s.kind === 'a') return s.v; ${second.replace("case 'b':", "if (s.kind === 'b')")} ${last} }`;
  expect(await check(text(unreachable))).toEqual({ verified: ['f', 'g'], messages: [] });
  // TypeScript accepts the cast although a case is missing.
  expect(await check(text(claimed, ''))).toEqual({ verified: [], messages: [never, never] });
});

test.each([
  ["let n = 0n; if (s.kind === 'a') n = 1n; else if (s.kind === 'b') n = 2n; else no(s); return n;", 'result > 0n'],
  [
    "let n = 0n; switch (s.kind) { case 'a': case 'b': n = 1n; break; default: s satisfies never; n = 9n; } return n;",
    'result === 1n',
  ],
])('goes on after { %s }', async (body, post) => {
  const text = (given: string) => `${helper}/** @ensures ${given} */\nexport function f(s: Two): bigint { ${body} }`;
  expect(await check(text(post))).toEqual({ verified: ['f'], messages: [] });
  expect(await check(text(`!(${post})`))).toEqual({ verified: [], messages: ['Postcondition failed'] });
});

test.each([
  ["s.kind === 'a' ? s.v : s.kind === 'b' ? 2n : no(s)", "s.kind === 'a' ? s.v : no(s as never)"],
  ["s.kind !== 'a' ? (s.kind !== 'b' ? no(s) : 2n) : s.v", "s.kind !== 'a' ? no(s as never) : s.v"],
  ["0n + (s.kind === 'a' ? s.v : s.kind === 'b' ? 2n : no(s))", "0n + (s.kind === 'b' ? 2n : no(s as never))"],
])('proves that a branch of %s cannot run', async (unreachable, claimed) => {
  const text = (value: string, post = "s.kind === 'a' ? s.v : 2n") =>
    `${helper}/** @ensures result === (${post}) */\nexport function f(s: Two): bigint { return ${value}; }`;
  expect(await check(text(unreachable))).toEqual({ verified: ['f'], messages: [] });
  expect(await check(text(unreachable, '2n'))).toEqual({ verified: [], messages: ['Postcondition failed'] });
  expect(await check(text(claimed))).toEqual({ verified: [], messages: [never] });
});

test('proves it for each element of an array', async () => {
  const text = (value: string) =>
    `${helper}/** @ensures result.length === xs.length */
export function f(xs: readonly ('a' | 'b')[]): readonly number[] { return xs.map((x) => (x === 'a' ? 1 : ${value})); }`;
  expect(await check(text("x === 'b' ? 2 : no(x)"))).toEqual({ verified: ['f'], messages: [] });
  expect(await check(text('no(x as never)'))).toEqual({ verified: [], messages: [never] });
});

test('proves it in a method of a class', async () => {
  const text = (body: string) =>
    `${helper}/** @invariant this.n >= 0 */
export class K { n = 0;
/** @ensures result === (k === 'a' ? 1 : 2) */
f(k: 'a' | 'b'): number { ${body} } }`;
  const good = { verified: ['K.constructor', 'K.f'], messages: [] };
  expect(await check(text("if (k === 'a') return 1; if (k === 'b') return 2; return no(k);"))).toEqual(good);
  expect(await check(text("return k === 'a' ? 1 : k === 'b' ? 2 : no(k);"))).toEqual(good);
  expect((await check(text("return k === 'a' ? 1 : k === 'b' ? 1 : no(k);"))).messages).toEqual([
    'Postcondition failed',
  ]);
  expect(await check(text("return k === 'a' ? 1 : no(k as never);"))).toEqual({
    verified: ['K.constructor'],
    messages: [never],
  });
});

const marked = "k === 'keep' ? true : k === 'add' ? this.mark() : no(k)";
const inc = "return k === 'keep' ? 1 : k === 'add' ? this.inc() : no(k);";
const stays = 'this.n === old(this.n)';
test.each([
  [inc, 'true', `${stays} + (k === 'add' ? 1 : 0)`, []],
  [inc, 'true', stays, ['Postcondition failed']],
  [`if (${marked}) return 1; return 2;`, 'true', "this.n === (k === 'add' ? 1 : 0)", []],
  [`if (${marked}) return 1; return 2;`, 'true', stays, ['Postcondition failed']],
  [`const r = ${marked}; return xs[this.n]!;`, 'xs.length === 2', 'true', []],
  [`const r = ${marked}; return xs[this.n]!;`, 'xs.length === 1', 'true', ['Array index out of bounds']],
  [`const r = ${marked}; return this.mark() ? 1 : 2;`, "k === 'keep'", 'this.n === 1', []],
  [`const r = ${marked}; return this.mark() ? 1 : 2;`, 'true', 'true', ['Precondition failed calling Counter.mark']],
])('keeps what a call in the branch that runs changes: { %s } with %s has %s', async (body, given, post, messages) => {
  expect(
    await check(`${helper}export class Counter { n = 0;
/** @requires this.n < 1000
 * @ensures result === this.n && this.n === old(this.n) + 1 */
inc(): number { this.n = this.n + 1; return this.n; }
/** @requires this.n === 0
 * @ensures this.n === 1 */
mark(): boolean { this.n = 1; return true; }
/** @requires this.n === 0 && ${given}
 * @ensures ${post} */
f(k: 'keep' | 'add', xs: readonly number[]): number { ${body} } }`),
  ).toEqual({ verified: ['Counter.inc', 'Counter.mark', ...(messages.length ? [] : ['Counter.f'])], messages });
});

test('a function with a parameter of type never is counted as not checked', async () => {
  const library = fixture(
    "import { log } from './log.js';\nexport function no(x: never): never { log(x); throw new Error(x); }",
  );
  writeFileSync(join(dir, 'log.ts'), 'export const log = (x: unknown): void => {};');
  const user = fixture(
    `import { no } from './${library.split('/').at(-1)!.replace('.ts', '.js')}';\n/** @ensures result > 0 */\nexport function f(k: 'a' | 'b'): number { if (k === 'a') return 1; if (k === 'b') return 2; return no(k); }`,
  );
  const summaries: string[] = [];
  const report = await verify([library, user, join(dir, 'log.ts')], {
    onSummary: ({ name }) => void summaries.push(name),
  });
  expect(report).toEqual({ verified: ['log', 'f'], diagnostics: [], unchecked: 1 });
  expect(summaries).toEqual(['log', 'f']);
  expect(await verify([library, join(dir, 'log.ts')])).toEqual({ verified: ['log'], diagnostics: [], unchecked: 1 });
  // Code that is not checked can call it.
  const { messages } = await check(
    'function no(x: never): never { Math.max = () => 1; throw new Error(x); }\nexport function f(): number { return Math.max(1, 2); }',
  );
  expect(messages).toEqual([expect.stringMatching(/^Math may be replaced by code that is not checked/)]);
  const { diagnostics, outputs } = await compile(
    [
      fixture(
        `${helper.replace('function', 'export function')}/** @requires n > 0n */\nexport function g(n: bigint): bigint { return n; }`,
      ),
    ],
    { checkedExports: true },
  );
  expect(diagnostics).toEqual([]);
  expect(outputs[0]!.javascript).toContain('precondition failed');
});

test('a function with a parameter of type never has no contract and no value', async () => {
  // The right side of an operator that can skip it.
  const place =
    'Write the call of no as a statement of its own, after return or as a branch of a conditional, so that it can be proved unreachable';
  expect(
    await check(`${helper}export function f(k: 'a' | 'b'): boolean { return k === 'a' || k === 'b' || no(k); }`),
  ).toEqual({ verified: [], messages: [place] });
  expect(await check('/** @ensures result === 1 */\nexport function f(x: never): number { return 1; }')).toEqual({
    verified: [],
    messages: ['A function with a parameter of type never cannot have a contract, because no value has that type'],
  });
  // TypeScript accepts a call without the argument.
  expect(
    (await check('function g(x?: never): number { return 1; }\nexport function f(): number { return g(); }')).verified,
  ).toEqual([]);
});

test('the names of a pattern need the tag where they are used', async () => {
  expect(
    await check(
      "export function f(s: { kind: 'a'; v: bigint } | { kind: 'b'; v: bigint[] }): bigint { const { v } = s; return typeof v === 'bigint' ? v : 0n; }",
    ),
  ).toEqual({ verified: [], messages: ['s.v can be read only if s.kind is "a"'] });
  const record = (code: string) =>
    check(
      `/** @ensures result === p.a.x */\nexport function f(p: { a: { x: bigint; y: bigint } }): bigint { ${code} }`,
    );
  expect(await record('const { a: { x } } = p; return x;')).toEqual({ verified: ['f'], messages: [] });
  expect(await record('const { a: { y } } = p; return y;')).toEqual({
    verified: [],
    messages: ['Postcondition failed'],
  });
  expect(await record('let { a: { x } } = p; x += 0n; return x;')).toEqual({
    verified: [],
    messages: ['Names for the fields of an object must be const'],
  });
  expect(await record('const { a: { x = 1n } } = p; return x;')).toEqual({ verified: ['f'], messages: [] });
});

const whole = 'A union of object types is supported only as the whole type of a named parameter';
const tag = 'A union of object types needs a tag';
const same = 'In a union, give this field the same scalar type in each member that has it';
const object = 'An object in a field of a tagged union needs the same type in each member that has the field';
const reads = 'a checked function can only read it';
test.each([
  ["(s: { kind: 'a'; x: bigint } | { kind: 'a' | 'b'; y: bigint }): bigint { return 0n; }", tag],
  ['(s: Shape | string | null): bigint { return 0n; }', 'Expected bigint, number, boolean or string'],
  ['({ kind }: Shape): bigint { return 0n; }', whole],
  ['(p: { s: Shape }): boolean { return p.s === p.s; }', 'Pass a record directly to a verified function'],
  ["(c: { kind: 'a'; v: uint8 } | { kind: 'b'; v: string }): number { return c.kind === 'a' ? c.v : 0; }", same],
  [
    "(s: { kind: 'a'; v: { x: bigint } } | { kind: 'b'; v: { y: bigint } }): bigint { return s.kind === 'a' ? s.v.x : 0n; }",
    object,
  ],
  [
    "(o: { t: 'a'; s: Shape } | { t: 'b' }): bigint { return o.t === 'a' && o.s.kind === 'square' ? o.s.side : 0n; }",
    whole,
  ],
  ['(c: Coded): number { return c.code === 2 ? c.list.length : 0; }', 'Record fields must be'],
  ["(s: Shape): bigint { return 'side' in s ? s.side : 0n; }", 's.side can be read only if s.kind is "square"'],
  // The tag cannot change after a test.
  [
    "(s: { kind: 'a' | 'b' } | { kind: 'c' }): bigint { s.kind = 'c'; return 0n; }",
    'Field kind is given a value of another type',
  ],
  ["(s: Shape): bigint { s = { kind: 'none' }; return 0n; }", reads],
])('rejects f%s', async (text, message) => {
  const { verified, messages } = await check(`export function f${text}`);
  expect(verified).toEqual([]);
  expect(messages).toEqual([expect.stringContaining(message)]);
});

test('a shared field may be any or a nullable array of any', async () => {
  const code = `interface ObjectState {
  type: 0
  modified: boolean
  copy: any
}
interface ListState {
  type: 1
  modified: boolean
  copy: any[] | null
}
/** @ensures implies(!state.modified, result === false) */
export function isCopied(state: ObjectState | ListState): boolean {
  return state.modified && state.copy !== null
}
`;
  expect(await check(code)).toEqual({ verified: ['isCopied'], messages: [] });
  for (const value of ['true', 'false']) {
    const wrong = code.replace(
      '!state.modified, result === false',
      'state.type === 1 && state.modified, result === ' + value,
    );
    expect(await check(wrong)).toEqual({ verified: [], messages: ['Postcondition failed'] });
  }
});

// The type says nothing about a field that a member of a union without a tag leaves out.
const click = 'type Click = { native: boolean; x: number }; type Move = { x: number };\n';
test.each([
  ['e: Click | Move', 'return e.x;', 'Object.is(result, e.x)', true],
  ['e: Click | Move', "return 'native' in e ? e.x : 0;", 'result === 0 || Object.is(result, e.x)', true],
  ['e: Click | Move', "return 'native' in e ? 1 : 0;", 'result === 1', false],
  ['e: Click | Move', "return 'native' in e ? 1 : 0;", 'result === 0', false],
  // A Move can have any value there.
  [
    'e: Click | Move',
    "return 'native' in e ? Number(e.native === true || e.native === false) : 1;",
    'result === 1',
    false,
  ],
  ['e: Click | Move', "return 'native' in e && e.native === true ? 1 : 0;", 'result === 0 || result === 1', true],
  ['e: Click', "return 'native' in e ? 1 : 0;", 'result === 1', true],
  [
    'e: { q: string } | { q: number }',
    "return typeof e.q === 'number' ? e.q : e.q.length;",
    "typeof e.q === 'string' || Object.is(result, e.q)",
    true,
  ],
  ['e: { q: string } | { q: number }', "return typeof e.q === 'number' ? 1 : 0;", 'result === 1', false],
  [
    "e: { kind?: 'a'; x: number } | { kind: 'b' }",
    "return e.kind === 'b' ? 1 : 0;",
    'result === 0 || result === 1',
    true,
  ],
  [
    'es: readonly (Click | Move)[]',
    'return es.length > 0 ? es[0]!.x : 0;',
    'es.length === 0 || Object.is(result, es[0].x)',
    true,
  ],
  ['x: number', 'return position({ x }) + position({ x, native: true });', 'Object.is(result, x + x)', true],
])('without a tag, f(%s) { %s } with %s', async (param, body, post, ok) => {
  const { verified, messages } = await check(`${click}/** @ensures Object.is(result, e.x) */
export function position(e: Click | Move): number { return e.x; }
/** @ensures ${post} */
export function f(${param}): number { ${body} }`);
  expect({ ok: verified.includes('f'), messages }).toMatchObject({ ok });
});

test.each([
  ["'é' | 'e'", "'é'", '"\\u00e9"'],
  ["'a|b'", "'a|b'", '"a|b"'],
  ['-3n', '-3n', '-3'],
])('a counterexample has the field that the tag %s selects', async (tag, value, shown) => {
  const report = await verify([
    fixture(`/** @ensures result */
export function f(s: { c: ${tag}; v: bigint } | { c: ${tag.endsWith('n') ? '4n' : "'z'"} }): boolean { return s.c === ${value} ? s.v === 0n : true; }`),
  ]);
  expect(report.diagnostics[0]!.counterexample).toMatchObject({ 's.c': shown, 's.v': expect.any(String) });
});

test('a counterexample leaves out the fields that the object does not have', async () => {
  const report = await verify([
    fixture(
      `${types}/** @ensures result > 0n */\nexport function f(s: Shape): bigint { return s.kind === 'none' ? 0n : 1n; }`,
    ),
  ]);
  expect(report.diagnostics[0]!.counterexample).toEqual({ 's.kind': '"none"', $result: '0' });
});

test('JSDoc types, isolated functions and .vts files', async () => {
  const js = fixture(
    `/** @typedef {{ kind: 'square', side: bigint } | { kind: 'none' }} Shape */
/**
 * @param {Shape} s
 * @returns {bigint}
 * @ensures result >= 0n
 */
export function area(s) { return s.kind === 'square' ? s.side * s.side : 0n; }`,
    'js',
  );
  expect(await verify([js])).toEqual({ verified: ['area'], diagnostics: [] });
  const vts = fixture(
    `type Shape = { readonly kind: 'square'; readonly side: int } | { readonly kind: 'none' };
spec function side(s: Shape): int { return s.kind === 'square' ? s.side : 0; }
function f(s: Shape): int
  ensures result === side(s);
{ return s.kind === 'none' ? 0 : s.side; }`,
    'vts',
  );
  expect(await verify([vts])).toEqual({ verified: ['side', 'f'], diagnostics: [] });
});

// A field whose only value is null or undefined in some members, as in a common type of a result.
const results = `type Tree = string | Tree[];
type A = { ok: true; err: null } | { ok: false; err: string };
type B = { ok: true; value: number; err?: undefined } | { ok: false; err: string };
type C = { ok: true; value: number; err?: never } | { ok: false; value?: never; err: string };
type D = { kind: 'a'; v: null } | { kind: 'b'; v: null } | { kind: 'c'; v: bigint; t: Tree };
type E = { kind: 'a'; v?: bigint } | { kind: 'b'; v: string } | { kind: 'c'; v: undefined };
/** @ensures a.ok ? result === 0 : result === a.err.length */
function size(a: A): number { return a.err === null ? 0 : a.err.length; }
/** @ensures !b.ok || Object.is(result, b.value) */
function value(b: B): number { return b.err === undefined ? b.value : b.err.length; }
`;
test.each([
  ['a: A', 'string', "return a.err === null ? '' : a.err;", "result === (a.ok ? '' : a.err)"],
  ['a: A', 'string', "return a.ok ? '' : a.err;", "result === (a.ok ? '' : a.err)"],
  [
    'b: B',
    'number',
    'if (b.err !== undefined) return b.err.length; return b.value;',
    '!b.ok || Object.is(result, b.value)',
  ],
  ['c: C', 'number', 'return c.err === undefined ? c.value : 0;', 'c.ok || result === 0'],
  ['d: D', 'bigint', 'return d.v ?? 0n;', "result === (d.kind === 'c' ? d.v : 0n)"],
  ['e: E', 'boolean', "return typeof e.v === 'string';", "result === (e.kind === 'b')"],
  ['e: E', 'boolean', 'return e.v === undefined;', "e.kind !== 'c' || result"],
  ['a: A | null', 'boolean', 'return !a || a.err === null;', 'result === (a === null || a.ok)'],
  // Callers.
  ['a: A', 'number', 'return size(a);', '!a.ok || result === 0'],
  ['b: B', 'number', 'return value(b);', '!b.ok || Object.is(result, b.value)'],
  ['', 'number', 'return size({ ok: true, err: null });', 'result === 0'],
  ['', 'number', 'return value({ ok: true, value: 3 });', 'result === 3'],
  ['', 'number', 'return value({ ok: true, value: 3, err: undefined });', 'result === 3'],
  ['c: C', 'number', 'return c.ok ? value(c) : 0;', 'c.ok ? Object.is(result, c.value) : result === 0'],
  // The same outside a union.
  ['p: { x: null; y?: undefined; t: Tree }', 'boolean', 'return p.x === null && p.y === undefined;', 'result'],
])('a field with only null or undefined: f(%s): %s { %s }', async (params, result, body, ensures) => {
  const text = (given: string) =>
    `${results}/** @ensures ${given} */\nexport function f(${params}): ${result} { ${body} }`;
  expect(await check(text(ensures))).toEqual({ verified: ['size', 'value', 'f'], messages: [] });
  expect(await check(text(`!(${ensures})`))).toEqual({
    verified: ['size', 'value'],
    messages: ['Postcondition failed'],
  });
});

test.each([
  // The object can have more fields than its type says.
  [
    'a: { ok: true; value: number } | { ok: false; err: string }',
    'return value(a);',
    'does not declare err as a plain field',
  ],
  ['a: { ok: true; value: number }', 'return value(a);', 'The type of the argument needs a field err'],
  ['e: any', 'return size({ ok: true, err: e });', 'The type of err is any'],
  ['e: E', "return e.kind === 'a' ? Number(e.v!) : 0;", 'The value can be undefined'],
  [
    'ps: readonly { x: null; y: number }[]',
    'return ps.length > 0 && ps[0].x === null ? 1 : 0;',
    'or with only null or undefined',
  ],
])('refuses f(%s) { %s }', async (params, body, message) => {
  const { verified, messages } = await check(`${results}export function f(${params}): number { ${body} }`);
  expect(verified).toEqual(['size', 'value']);
  expect(messages).toEqual([expect.stringContaining(message)]);
});

test('checked exports test a field with only null or undefined', async () => {
  const { diagnostics, outputs } = await compile(
    [
      fixture(`${results.replace(/^function/gm, 'export function')}
export function only(p: { x: null; y?: undefined }): boolean { return p.x === null; }`),
    ],
    { checkedExports: true },
  );
  expect(diagnostics).toEqual([]);
  const { size, value, only } = (await import(
    /* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(outputs[0]!.javascript)
  )) as Record<string, (value: unknown) => unknown>;
  expect([size!({ ok: true, err: null }), size!({ ok: false, err: 'ab' })]).toEqual([0, 2]);
  for (const a of [{ ok: true, err: 'a' }, { ok: true, err: undefined }, { ok: false, err: null }, { ok: true }])
    expect(() => size!(a)).toThrow();
  expect([value!({ ok: true, value: 3 }), value!({ ok: true, value: 3, err: undefined })]).toEqual([3, 3]);
  for (const b of [{ ok: true, value: 3, err: null }, { ok: true, value: 3, err: 'a' }, { ok: false }])
    expect(() => value!(b)).toThrow();
  expect([only!({ x: null }), only!({ x: null, y: undefined })]).toEqual([true, true]);
  for (const p of [{}, { x: undefined }, { x: null, y: null }]) expect(() => only!(p)).toThrow();
});

test('checked exports test the fields of the member that the tag selects', async () => {
  const { diagnostics, outputs } = await compile(
    [
      fixture(`${types}
/** @ensures f.type !== 'circle' || result === f.r */
export function size(f: Figure): number { return f.type === 'circle' ? f.r : f.type === 'rect' ? f.w : 0; }
function first(p: { a: bigint; b?: unknown }): bigint { return p.a; }
export function copy(s: Shape): bigint { return s.kind === 'square' ? first({ a: 1n, b: s.side }) : 0n; }`),
    ],
    { checkedExports: true },
  );
  expect(diagnostics).toEqual([]);
  const { size, copy } = (await import(
    /* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(outputs[0]!.javascript)
  )) as Record<string, (value: unknown) => unknown>;
  expect(size!({ type: 'circle', r: 3 })).toBe(3);
  expect(size!({ type: 'rect', w: 4, h: 1 })).toBe(4);
  // A field of another member can hold anything.
  const getter = {
    type: 'dot',
    get r() {
      throw new Error('read');
    },
  };
  expect(size!(getter)).toBe(0);
  expect(size!({ type: 'dot', r: 'x' })).toBe(0);
  expect(copy!({ kind: 'none' })).toBe(0n);
  expect(copy!({ kind: 'square', side: 1n })).toBe(1n);
  expect(() => size!({ type: 'circle' })).toThrow('invalid argument f.r');
  expect(() => size!({ type: 'circle', r: 256 })).toThrow('precondition failed');
  expect(() => size!({ type: 'line' })).toThrow('precondition failed');
  expect(() => size!({ r: 3 })).toThrow('invalid argument f.type');
  expect(() => size!(null)).toThrow('invalid argument f');
});

// Objects in the fields, and the whole union beside null and undefined.
const nested = `type P = { x: bigint; y: bigint };
type S = { kind: 'circle'; c: P; r: uint8 } | { kind: 'line'; a: P; b: P | null } | { kind: 'none' };
/** @ensures result === (s?.kind === 'circle' ? s.c.x : 0n) */
export function cx(s?: S | null): bigint { return s?.kind === 'circle' ? s.c.x : 0n; }
/** @requires s.kind !== 'none' */
export function some(s: S): boolean { return true; }
`;
const some = 'xs: readonly (S | null)[]';
test.each([
  ['s: S', 'bigint', "return s.kind === 'circle' ? s.c.x : 0n;", "result === (s.kind === 'circle' ? s.c.x : 0n)"],
  ['s: S', 'bigint', 'return cx(s);', "s.kind !== 'circle' || result === s.c.x"],
  ['s: S', 'bigint', "return s.kind === 'line' && s.b ? s.b.y : 0n;", "s.kind === 'line' || result === 0n"],
  [
    's: S',
    'bigint',
    "if (s.kind !== 'line') return 0n; const { a: { x } } = s; return x;",
    "s.kind !== 'line' || result === s.a.x",
  ],
  ['', 'bigint', "return cx({ kind: 'circle', c: { x: 7n, y: 1n }, r: 2 });", 'result === 7n'],
  ['', 'bigint', "return cx({ kind: 'line', a: { x: 7n, y: 1n }, b: null });", 'result === 0n'],
  ['s: S | null', 'number', "return s === null ? -1 : s.kind === 'circle' ? s.r : 0;", 's !== null || result === -1'],
  ['s?: S', 'string', "return s?.kind ?? 'x';", "s !== undefined || result === 'x'"],
  ['s?: S | null', 'bigint', 'return cx(s) + cx(null) + cx();', "s?.kind !== 'circle' || result === s.c.x"],
  [
    's: S | null',
    'boolean',
    "return s !== null && s.kind !== 'none' && some(s);",
    "result === (s !== null && s.kind !== 'none')",
  ],
  [
    some,
    'boolean',
    "return xs.some((s) => s?.kind === 'circle' && s.r > 3);",
    "result === xs.some((s) => s !== null && s.kind === 'circle' && s.r > 3)",
  ],
  [
    some,
    'bigint',
    "for (const s of xs) if (s?.kind === 'circle') return s.c.x; return 0n;",
    'xs.length > 0 || result === 0n',
  ],
  [some.replace('xs:', 'xs?:') + ' | null', 'number', 'return xs?.length ?? 0;', 'xs == null || result === xs.length'],
])('f(%s): %s { %s }', async (params, result, body, post) => {
  const run = (ensures: string) =>
    check(`${nested}/** @ensures ${ensures} */\nexport function f(${params}): ${result} { ${body} }`);
  expect(await run(post)).toEqual({ verified: ['cx', 'some', 'f'], messages: [] });
  expect(await run(`!(${post})`)).toEqual({ verified: ['cx', 'some'], messages: ['Postcondition failed'] });
});

test.each([
  ['s: S', 'return (s as { c: P }).c.x;', 'Unsupported expression'],
  ['s: S', "return s.kind === 'line' ? s.b!.x : 0n;", 's.b can be null'],
  ['s: S | null', "return s!.kind === 'circle' ? 1n : 0n;", 's can be null'],
  ['s?: S', "return s!.kind === 'circle' ? 1n : 0n;", 's can be undefined'],
  ['s: S | null', 'return some(s!) ? 1n : 0n;', 's can be null'],
  ['s: S', 'return some(s) ? 1n : 0n;', 'Precondition failed calling some'],
  [some, "return xs.some((s) => s!.kind === 'none') ? 1n : 0n;", 'xs[] can be null'],
])('refuses f(%s): bigint { %s }', async (params, body, message) => {
  const { verified, messages } = await check(`${nested}export function f(${params}): bigint { ${body} }`);
  expect(verified).toEqual(['cx', 'some']);
  expect(messages).toEqual([expect.stringContaining(message)]);
});

test('checked exports test the objects of a union that can be missing', async () => {
  const { outputs, diagnostics } = await compile(
    [
      fixture(`${types}${nested}
/** @ensures true */
export function f(s: S | null): number { return s?.kind === 'circle' ? s.r : s?.kind === 'line' && s.b ? 1 : 0; }`),
    ],
    { checkedExports: true },
  );
  expect(diagnostics).toEqual([]);
  const { f } = await import('data:text/javascript,' + encodeURIComponent(outputs[0]!.javascript));
  const c = { x: 1n, y: 2n };
  expect([f(null), f({ kind: 'none' }), f({ kind: 'circle', c, r: 3 }), f({ kind: 'line', a: c, b: null })]).toEqual([
    0, 0, 3, 0,
  ]);
  for (const s of [
    undefined,
    {},
    { kind: 'circle', r: 3 },
    { kind: 'circle', c: { x: 1n }, r: 3 },
    { kind: 'line', a: c },
  ])
    expect(() => f(s)).toThrow('invalid argument s');
  expect(() => f({ kind: 'circle', c, r: 300 })).toThrow('precondition failed');
});

const fields = `type State = { readonly kind: 'open'; readonly level: uint8 } | { readonly kind: 'done'; readonly by: number };
interface Order { readonly id: number; readonly state: State }
/** @ensures state.kind === 'open' ? result === state.level : Object.is(result, state.by) */
export function value(state: State): number { return state.kind === 'open' ? state.level : state.by; }
/** @ensures result.state.kind === 'open' && result.state.level === 3 */
export function made(id: number): Order { return { id, state: { kind: 'open', level: 3 } }; }
`;
const names = ['value', 'made'];
// Each false claim breaks for an order with the state { kind: 'done', by: 7 }.
test.each([
  ['o: Order', 'boolean', "return o.state.kind === 'open';", "result === (o.state.kind === 'open')", 'result'],
  [
    'o: Order',
    'number',
    'const { state } = o; return value(state);',
    "o.state.kind !== 'open' || result <= 255",
    "o.state.kind === 'open'",
  ],
  [
    'o: { readonly at: Order } | null',
    'boolean',
    "return o !== null && o.at.state.kind === 'open';",
    "o === null || result === (o.at.state.kind === 'open')",
    'o === null || result',
  ],
  [
    'os: readonly Order[]',
    'number',
    "return os.filter((o) => o.state.kind === 'open' && o.state.level > 1).length;",
    'result <= os.length',
    'result === os.length',
  ],
  [
    'os: readonly Order[]',
    'Order | undefined',
    "return os.find((o) => o.state.kind === 'done');",
    "result === undefined || result.state.kind === 'done'",
    'result === undefined',
  ],
  [
    'os: readonly Order[]',
    'readonly Order[]',
    'const o = made(1); return [...os, o];',
    "result.length === os.length + 1 && result[os.length].state.kind === 'open'",
    "result.every((o) => o.state.kind === 'open')",
  ],
  [
    'os: readonly Order[]',
    'Order[]',
    'return os.map((o) => ({ id: 1, state: o.state }));',
    'result.length === os.length && (os.length === 0 || result[0].state.kind === os[0].state.kind)',
    "result.length === 0 || result[0].state.kind === 'open'",
  ],
])('a field with a tagged union: f(%s): %s { %s }', async (params, result, body, ensures, wrong) => {
  const text = (claim: string) =>
    `${fields}/** @ensures ${claim} */\nexport function f(${params}): ${result} { ${body} }`;
  expect(await check(text(ensures))).toEqual({ verified: [...names, 'f'], messages: [] });
  expect(await check(text(wrong))).toEqual({ verified: names, messages: ['Postcondition failed'] });
});

test('the fields of a tagged union in a field are proved and guarded', async () => {
  const level = (value: string) =>
    `${fields}export function f(o: Order): number { return value(o.state); }\nexport function g(n: number): number { return f({ id: 1, state: { kind: 'open', level: ${value} } }); }`;
  expect(await check(level('4'))).toEqual({ verified: [...names, 'f', 'g'], messages: [] });
  expect((await check(level('n'))).verified).toEqual([...names, 'f']);
  const { outputs } = await compile([fixture(types + level('4'))], { checkedExports: true });
  const code = await import(`data:text/javascript,${encodeURIComponent(outputs[0]!.javascript)}`);
  expect(code.f({ id: 1, state: { kind: 'open', level: 9 } })).toBe(9);
  expect(code.f({ id: 1, state: { kind: 'done', by: 0.5 } })).toBe(0.5);
  expect(() => code.f({ id: 1, state: { kind: 'open', level: 300 } })).toThrow();
  expect(() => code.f({ id: 1, state: { kind: 'other' } })).toThrow();
});

test.each([
  ['(o: Order): number { return (o.state as { level: uint8 }).level; }', 'Unsupported expression'],
  ["(o: { s: { t: 'a'; s: State } | { t: 'b' } }): boolean { return o.s.t === 'a' && o.s.s.kind === 'open'; }", whole],
])('a field with a tagged union rejects f%s', async (text, message) => {
  const { verified, messages } = await check(`${fields}export function f${text}`);
  expect(verified).toEqual(names);
  expect(messages).toEqual([expect.stringContaining(message)]);
});

test.each([
  ['', 'Order', 'return { id: 1, state: { kind: "open", level: LEVEL } };'],
  ['', 'Order | null', 'return { id: 1, state: { kind: "open", level: LEVEL } };'],
  ['', 'Listed', 'return { id: 1, items: [], state: { kind: "open", level: LEVEL } };'],
  ['os: readonly Order[]', 'readonly Order[]', 'return [...os, { id: 1, state: { kind: "open", level: LEVEL } }];'],
])('a result f(%s): %s holds a tagged union: %s', async (params, result, body) => {
  const text = (level: string, claim: string) =>
    `${fields}interface Listed extends Order { readonly items: readonly number[] }
/** @ensures ${claim} */
export function f(${params}): ${result} { ${body.replace('LEVEL', level)} }`;
  const [value, first] = result.startsWith('readonly')
    ? ['result[os.length]', 'result.length === os.length + 1 && ']
    : [
        'result',
        result === 'Listed' ? 'result.items.length === 0 && ' : result === 'Order' ? '' : 'result !== null && ',
      ];
  const claim = `${first}${value}.state.kind === 'open'`;
  expect(await check(text('9', claim))).toEqual({ verified: [...names, 'f'], messages: [] });
  expect((await check(text('9', `${first}${value}.state.kind === 'done'`))).messages).toEqual(['Postcondition failed']);
  // The declared type of the field in that member counts.
  expect((await check(text('300', claim))).verified).toEqual(names);
});

test('a result beside null can have an object in a field', async () => {
  const text = (claim: string) =>
    `/** @ensures result === null || ${claim} */\nexport function f(x: number): { readonly in: { readonly x: number } } | null { return { in: { x } }; }`;
  expect(await check(text('Object.is(result.in.x, x)'))).toEqual({ verified: ['f'], messages: [] });
  expect((await check(text('result.in.x === x'))).verified).toEqual([]);
});

test.each(['null', 'undefined', 'null | undefined'])('a tagged union result beside %s', async (nil) => {
  const missing = nil.includes('|') ? 'n === 0n ? null : undefined' : nil;
  const source = (post: string) => `/** @ensures ${post} */
  export function shape(n: bigint): Shape | ${nil} {
    if (n <= 0n) return ${missing};
    return n === 1n ? {kind:'none'} : {kind:'square', side:n};
  }`;
  const claim =
    "n <= 0n ? result == null : result != null && (n === 1n ? result.kind === 'none' : result.kind === 'square' && result.side === n)";
  const code =
    source(claim) +
    `
  /** @ensures result === (n > 1n ? n : 0n) */
  export function area(n: bigint): bigint {
    const s = shape(n);
    return s && s.kind === 'square' ? s.side : 0n;
  }`;
  expect(await check(code)).toEqual({ verified: ['shape', 'area'], messages: [] });
  expect((await check(source('result != null'))).verified).toEqual([]);
  expect((await check(source("result.kind === 'none' || result.kind === 'square'"))).verified).toEqual([]);
  const { outputs, diagnostics } = await compile([fixture(types + code)], { checkedExports: true });
  expect(diagnostics).toEqual([]);
  const { shape, area } = await import(
    /* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(outputs[0]!.javascript)
  );
  expect(shape(0n)).toBe(nil === 'undefined' ? undefined : null);
  expect(shape(-1n)).toBe(nil === 'null' ? null : undefined);
  expect(area(0n)).toBe(0n);
  expect(area(1n)).toBe(0n);
  expect(area(4n)).toBe(4n);
});

test('a nullable result checks the range of the selected variant and guards the caller', async () => {
  const result = (r: string) => `/** @ensures b ? result != null && result.type === 'circle' : result === null */
    export function f(b: boolean): Figure | null { return b ? { type: 'circle', r: ${r} } : null; }`;
  expect(await check(result('255'))).toEqual({ verified: ['f'], messages: [] });
  expect((await check(result('256'))).messages.join()).toContain('uint8');
  const unsafe = await check(
    result('255') +
      `
    export function read(b: boolean): string { const s = f(b); return s!.type; }`,
  );
  expect(unsafe.verified).toEqual(['f']);
  expect(unsafe.messages.join()).toContain('can be null');
});

test('a nullable tagged result can forward a tagged parameter', async () => {
  const code = `/** @ensures result == null ? s == null : s != null && result.kind === s.kind */
  export function forward(s: Shape | null | undefined): Shape | null | undefined { return s; }`;
  expect(await check(code)).toEqual({ verified: ['forward'], messages: [] });
});

test.each(['null', 'undefined', 'null | undefined'])('a tagged union let beside %s', async (nil) => {
  const missing = nil === 'undefined' ? 'undefined' : 'null';
  const code = (post: string) => `/** @ensures ${post} */
  export function side(n: bigint): bigint {
    let s: Shape | ${nil} = ${missing};
    if (n > 0n) s = {kind:'square', side:n};
    if (n === 1n) s = {kind:'none'};
    return s && s.kind === 'square' ? s.side : 0n;
  }`;
  const good = code('result === (n > 1n ? n : 0n)');
  expect(await check(good)).toEqual({ verified: ['side'], messages: [] });
  expect((await check(code('result === n'))).verified).toEqual([]);
  const { outputs, diagnostics } = await compile([fixture(types + good)], { checkedExports: true });
  expect(diagnostics).toEqual([]);
  const { side } = await import(
    /* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(outputs[0]!.javascript)
  );
  expect(side(-1n)).toBe(0n);
  expect(side(1n)).toBe(0n);
  expect(side(3n)).toBe(3n);
});

test('assigning a new variant checks its range and invalidates earlier guards', async () => {
  const source = (r: string, read: string) => `
  export function read(b: boolean): number {
    let f: Figure | null = null;
    f = { type: 'circle', r: ${r} };
    if (b) f = null;
    return ${read};
  }`;
  const guarded = 'f ? f.r : 0';
  expect(await check(source('255', guarded))).toEqual({ verified: ['read'], messages: [] });
  expect((await check(source('256', guarded))).messages.join()).toContain('uint8');
  expect((await check(source('255', 'f!.r'))).verified).toEqual([]);
});

test.each(['null', 'undefined', 'null | undefined'])('a tagged union field beside %s', async (nil) => {
  const code = (post: string) => `${fields}
  type Task = {s: State | ${nil}};
  /** @ensures ${post} */
  export function level(o: Task): number {
    return o.s && o.s.kind === 'open' ? o.s.level : 0;
  }`;
  const good = code("result === (o.s != null && o.s.kind === 'open' ? o.s.level : 0)");
  expect(await check(good)).toEqual({ verified: [...names, 'level'], messages: [] });
  expect((await check(code('result > 0'))).messages).toEqual(['Postcondition failed']);
  const unsafe = await check(
    good.replace("o.s && o.s.kind === 'open' ? o.s.level : 0", "o.s!.kind === 'open' ? 1 : 0"),
  );
  expect(unsafe.verified).toEqual(names);
  expect(unsafe.messages.join()).toContain('can be');
  const { outputs, diagnostics } = await compile([fixture(types + good)], { checkedExports: true });
  expect(diagnostics).toEqual([]);
  const { level } = await import(
    /* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(outputs[0]!.javascript)
  );
  if (nil.includes('null')) expect(level({ s: null })).toBe(0);
  if (nil.includes('undefined')) expect(level({ s: undefined })).toBe(0);
  expect(level({ s: { kind: 'open', level: 255 } })).toBe(255);
  expect(level({ s: { kind: 'done', by: 12 } })).toBe(0);
  expect(() => level({ s: { kind: 'open', level: 256 } })).toThrow();
  expect(() => level({ s: { kind: 'other' } })).toThrow();
});

test('a field can use an optional, aliased or inline tagged union', async () => {
  const run = (r: string) =>
    check(`${fields}
    type Maybe = State | null;
    type Task = { s: Maybe };
    /** @ensures result === (o.s?.kind === 'open') */
    export function open(o: { s?: State }): boolean { return o.s?.kind === 'open'; }
    /** @ensures result === (o.s == null) */
    export function empty(o: {s: {ok:true;value:bigint} | {ok:false} | null}): boolean { return o.s === null; }
    /** @ensures result.s == null || result.s.kind === 'open' */
    export function make(b:boolean): Task { return {s:b ? {kind:'open',level:${r}} : null}; }`);
  expect(await run('255')).toEqual({ verified: [...names, 'open', 'empty', 'make'], messages: [] });
  expect((await run('256')).messages.join()).toContain('uint8');
});

test('local scalar defaults replace undefined and preserve null in records and tagged unions', async () => {
  const text = `
type Tagged = { kind: 'a'; z?: bigint } | { kind: 'b'; z: bigint };
/** @ensures result === (s.z === undefined ? 5n : s.z) */
export function tag(s: Tagged): bigint {
  const { z = 5n } = s;
  return z;
}
/** @ensures result === (s.z === undefined ? 5n : s.z) */
export function record(s: { z?: bigint | null }): bigint | null {
  const { z: value = 5n } = s;
  return value;
}`;
  expect(await check(text)).toEqual({ verified: ['tag', 'record'], messages: [] });
  expect(await check(text.replaceAll('= 5n }', '= 6n }'))).toEqual({
    verified: [],
    messages: ['Postcondition failed', 'Postcondition failed'],
  });
});

test('a local pattern cannot hide a throwing initializer or treat a present null as absent', async () => {
  expect(
    await check(`
/** @ensures result !== null */
export function wrong(s: { z?: bigint | null }): bigint | null {
  const { z = 5n } = s;
  return z;
}`),
  ).toEqual({ verified: [], messages: ['Postcondition failed'] });
  expect(
    await check(`
/** @ensures true */
export function wrong(s: { z?: bigint }, n: bigint): bigint {
  const { z = 1n / n } = s;
  return z;
}`),
  ).toEqual({ verified: [], messages: ['Use a literal or a constant as the default of a scalar field'] });
});

test('a generic failure helper can forward a result with an object success payload', async () => {
  const source = `type Result<T> = { ok: true; value: T } | { ok: false; message: string };
 function error<T>(message: string): Result<T> { return { ok: false, message }; }
 /** @ensures implies(result.ok, Object.is(result.value.count,x)) */
 export function read(x: number): Result<{ count: number }> {
  if (x < 0) return error('negative');
  return { ok: true, value: { count: x } };
 }`;
  expect(await check(source)).toMatchObject({ messages: [] });
  expect((await check(source.replace('Object.is', '!Object.is'))).messages).toContain('Postcondition failed');
  const strict = source.replace('Object.is(result.value.count,x)', 'result.value.count === x');
  expect((await verify([fixture(strict)])).diagnostics[0]).toMatchObject({
    message: 'Postcondition failed',
    counterexample: { x: 'NaN' },
  });
  expect((await check(strict.replace('@ensures', '@requires Number.isFinite(x)\n * @ensures'))).messages).toEqual([]);
  expect(
    (await check(source.replace('implies(result.ok, Object.is(result.value.count,x))', 'result.ok'))).messages,
  ).toContain('Postcondition failed');
});
test.each([
  `/** @ensures implies(name === '', !('name' in result)) */
    export function nameField(name:string): {name:string} | {} { return name === '' ? {} : {name}; }`,
  `type Node = { channel:number } | {splitAbove:number; left:Node; right:Node};
   /** @ensures 'channel' in result */
   export function leaf(channel:number):Node {return {channel};}`,
  `interface Mean {readonly mean:number; readonly dates:readonly string[]}
   /** @ensures (values.length === 0) === ('error' in result) */
   export function meanOf(values:readonly number[], dates:readonly string[]):Mean | {error:string} {
     if(values.length===0) return {error:'no values'};
     return {mean:0, dates};
   }`,
])('membership of a fresh union result: %s', async (source) => {
  const report = await verify([fixture(source)]);
  expect(report.diagnostics).toEqual([]);
  expect(report.verified.length).toBe(1);
  const wrong = source.replace('@ensures ', '@ensures !(').replace(' */', ') */');
  expect((await verify([fixture(wrong)])).diagnostics[0]).toMatchObject({
    message: 'Postcondition failed',
    counterexample: expect.any(Object),
  });
});

test('membership of a fresh union result refuses inherited and computed keys', async () => {
  const source = `/** @ensures !('name' in result) */
 export function fields(): {name:string} | {} { return {}; }`;
  const changed = source + "\nObject.defineProperty(Object.prototype,'name',{value:'inherited'});";
  expect((await verify([fixture(changed)])).verified).toEqual([]);
  expect((await verify([fixture(source.replace('return {};', "return {['name']:'given'};"))])).verified).toEqual([]);
});

test('a concrete member can supply the common fields of an untagged union', async () => {
  const code = `interface Ies { version: string; lampCount: number }
interface Ldt { format: 'ldt'; lampCount: number }
interface Doc { sourceFormat: string; lampCount: number }
/** @ensures Object.is(result, input.lampCount) */
export function lamps(input: Ies | Ldt | Doc): number { return input.lampCount; }
/** @ensures Object.is(result, doc.lampCount) */
export function lampsOfDoc(doc: Doc): number { return lamps(doc); }`;
  expect(await check(code)).toEqual({ verified: ['lamps', 'lampsOfDoc'], messages: [] });
  expect(await check(code.replace('Object.is(result, doc', '!Object.is(result, doc'))).toEqual({
    verified: ['lamps'],
    messages: ['Postcondition failed'],
  });
});

test('an actual read of an undeclared optional field can still call a getter', async () => {
  const code = `type Choice = { x: number; native?: boolean } | { x: number; native?: string };
/** @ensures result === (e.native === true) */
export function native(e: Choice): boolean { return e.native === true; }
/** @ensures !result */
export function other(m: { x: number }): boolean { return native(m); }`;
  expect(await check(code)).toEqual({
    verified: ['native'],
    messages: [expect.stringContaining('reading it could run a getter')],
  });
});

test('a scalar and an object can share a field name in disjoint cases', async () => {
  const source = `type Mixed = {kind:'a'; z:bigint} | {kind:'b';z:{q:bigint}};
 /** @ensures result === (s.kind === 'a' ? s.z : s.z.q) */
 function read(s:Mixed):bigint { return s.kind==='a'?s.z:s.z.q; }
 /** @ensures result === 5n */
 export function sum():bigint {return read({kind:'a',z:2n})+read({kind:'b',z:{q:3n}});}`;
  expect(await check(source)).toEqual({ verified: ['read', 'sum'], messages: [] });
  expect(await check(source.replace('=== 5n', '=== 6n'))).toEqual({
    verified: ['read'],
    messages: ['Postcondition failed'],
  });
});

test('a type assertion cannot select the object half of a mixed field', async () => {
  const source = `type Mixed = {kind:'a'; z:bigint} | {kind:'b';z:{q:bigint}};
 /** @ensures true */
 export function read(s:Mixed):bigint { return (s as {kind:'b';z:{q:bigint}}).z.q; }`;
  const report = await check(source);
  expect(report.verified).toEqual([]);
  expect(report.messages.join()).toContain('Unsupported expression: PropertyAccessExpression');
});

test.each([
  [
    'scalar switch',
    '',
    "k: 'square' | 'none'",
    "k === 'square' ? 1n : 0n",
    "switch (k) { case 'square': return 1n; case 'none': return 0n; }",
  ],
  [
    'tagged switch',
    '',
    's: Shape',
    "s.kind === 'square' ? s.side : 0n",
    "switch (s.kind) { case 'square': return s.side; case 'none': return 0n; }",
  ],
  ['tagged input', '', 's: Shape', "s.kind === 'square' ? s.side : 0n", "return s.kind === 'square' ? s.side : 0n;"],
  [
    'tagged helper',
    "/** @ensures result === (s.kind === 'square' ? s.side : 0n) */\nfunction side(s: Shape): bigint { return s.kind === 'square' ? s.side : 0n; }",
    's: Shape',
    "s.kind === 'square' ? s.side : 0n",
    'return side(s);',
  ],
])('a class method checks a %s', async (_, helper, parameter, claim, body) => {
  const source = `${helper}
export class Reader {
  /** @ensures result === (${claim}) */
  read(${parameter}): bigint { ${body} }
}`;
  expect(await check(source)).toEqual({ verified: [...(helper ? ['side'] : []), 'Reader.read'], messages: [] });
  expect(
    (await check(source.replace('result === (' + claim + ') */\n  read', 'result !== (' + claim + ') */\n  read')))
      .messages,
  ).toContain('Postcondition failed');
});

test('a method must establish the precondition of a tagged helper', async () => {
  const text = `/** @requires s.kind === 'square'
 * @ensures result === 1n */
function side(s:Shape):bigint { return 1n; }
export class Reader {
  /** @ensures result === 1n */
  read(s: Shape): bigint { return side(s); }
}`;
  expect((await check(text)).messages).toContainEqual(expect.stringContaining('Precondition failed'));
});

test('a tagged parameter cannot hide a getter from a method', async () => {
  const text = `export class Reader {
    /** @ensures result === (s.kind === 'none') */
    read(s:Shape):boolean { return s.kind === 'none'; }
  }
  export function hidden() {
    const input = {get kind(): 'none' { return 'none'; }};
    return new Reader().read(input);
  }`;
  expect((await check(text)).verified).not.toContain('Reader.read');
});

test('a throwing helper without a never parameter requires an unreachable call', async () => {
  const source = `function fail(message: string): never { throw new Error(message); }
  /** @ensures result >= 0n */
  export function area(s: Shape): bigint {
    if (s.kind === 'square') return s.side * s.side;
    if (s.kind === 'none') return 0n;
    return fail('bad shape');
  }`;
  expect(await check(source)).toEqual({ verified: ['area'], messages: [] });
  expect(await check(source.replace("if (s.kind === 'none') return 0n;", ''))).toEqual({
    verified: [],
    messages: [never],
  });
});

test('an explicit false guarantee checks a throwing helper and the reachability of calls', async () => {
  const source = `/** @ensures false */
export function fail(message:string):never { throw new Error(message); }
/** @ensures result >= 0n */
export function choose(x:0n|1n):bigint {
  if (x === 0n) return 2n;
  if (x === 1n) return 3n;
  return fail('bad');
}`;
  expect(await verify([fixture(source)])).toMatchObject({
    verified: ['fail', 'choose'],
    diagnostics: [],
    mayThrow: expect.arrayContaining(['fail']),
  });
  const file = fixture(source.replace('if (x === 1n) return 3n;', ''));
  expect(await verify([file])).toMatchObject({
    verified: ['fail'],
    diagnostics: [{ file, line: 7, message: never, counterexample: { x: '1' } }],
  });
});

test('a false guarantee keeps checks inside the throw and cannot cover a normal return', async () => {
  const file = fixture(`/** @ensures false */
export function fail(messages:string[]):never { throw new Error(messages[0]); }`);
  expect(await verify([file])).toMatchObject({
    verified: [],
    diagnostics: [{ file, line: 2, message: 'Array index out of bounds', counterexample: { messages: '[]' } }],
  });
  const normal = fixture(`/** @ensures false */
export function guard(message:string):void { if (message !== '') throw new Error(message); }`);
  expect(await verify([normal])).toMatchObject({
    verified: [],
    diagnostics: [{ file: normal, line: 1, message: 'Postcondition failed', counterexample: { message: '""' } }],
  });
  expect(
    await check(`/** @ensures message === "" */
export function fail(message:string):never { throw new Error(message); }`),
  ).toEqual({
    verified: [],
    messages: ['Every path throws, so there is no result to check'],
  });
});

test('a literal true contract on a never arrow checks the throw and reports no normal return', async () => {
  const file = fixture(`/** @ensures true */
 export const fail = (text:string):never => {throw new Error(text)}`);
  expect(await verify([file])).toMatchObject({ verified: ['fail'], mayThrow: ['fail'], diagnostics: [] });
  expect(
    await check(`/** @ensures true */
export function fail(message:string):never { throw new Error(message); }`),
  ).toEqual({
    verified: ['fail'],
    messages: [],
  });
  const unsafe = fixture(`/** @ensures true */
 export const fail = (xs:string[]):never => {throw new Error(xs[0])}`);
  expect(await verify([unsafe])).toMatchObject({
    verified: [],
    diagnostics: [{ message: 'Array index out of bounds' }],
  });
});
