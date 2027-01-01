import { expectProofPair } from './proof-pair.js';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { compile, verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-object-writes-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let count = 0;
function save(source: string, ext = 'ts') {
  const path = join(dir, `case${count++}.${ext}`);
  writeFileSync(path, source);
  return path;
}
const load = (source: string) =>
  import(/* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes(source)));
const messages = (report: { diagnostics: { message: string }[] }) => report.diagnostics.map((d) => d.message);
const account = `import type { int, uint8 } from '@verifyscript/core';
type Account = { value: bigint };
/** @ensures a.value === old(a.value) + 1n */
export function inc(a: Account): void { a.value = a.value + 1n; }
`;

test('a write to the same boolean field of either union member', async () => {
  await expectProofPair({
    source: `interface ObjectState { type: 0; finalized: boolean }
    interface ArrayState { type: 1; finalized: boolean }
    /** @ensures target: state.finalized */
    export function subject(state: ObjectState | ArrayState): void {
      state.finalized = true;
    }`,
    property: 'state.finalized',
    replacement: '!state.finalized',
    witness: {},
  });
});

test('a write cannot switch the tag and invalidate variant fields', async () => {
  const source = `type State = { type: 0; finalized: boolean } | { type: 1; finalized: boolean; count: number };
  /** @ensures true */
  export function change(state: State): void { state.type = 1; }`;
  expect(messages(await verify([save(source)]))).toEqual([expect.stringContaining('type is not a data field')]);
});

test('nullish field assignment fills an absent value', async () => {
  await expectProofPair({
    source: `type Counter = { count?: number };
    /** @ensures target: state.count !== undefined */
    export function subject(state: Counter): void { state.count ??= 0; }`,
    property: 'state.count !== undefined',
    replacement: 'old(state.count) !== undefined || state.count !== 0',
    witness: { 'state.count': 'undefined' },
  });
});

test('nullish field assignment calls the initializer only on the missing path', async () => {
  const source = `type Box = { value?: bigint | null; calls: bigint };
  /** @ensures result === 1n */
  function init(b: Box): bigint { b.calls++; return 1n; }
  /** @ensures b.value === (old(b.value) ?? 1n)
   * @ensures b.calls === old(b.calls) + (old(b.value) == null ? 1n : 0n) */
  export function fill(b: Box): void { b.value ??= init(b); }`;
  expect(await verify([save(source)])).toEqual({ verified: ['init', 'fill'], diagnostics: [] });
});

test.each([
  'return (b.value ??= 1n);',
  'b.value ??= b.copy = 1n; return b.copy;',
  'b.copy = b.value ??= 1n; return b.copy;',
  'b.value ??= b.copy ??= 1n; return b.copy;',
])('rejects a nested nullish field assignment in %s', async (body) => {
  const source = `/** @ensures true */
  export function unsupported(b: { value?: bigint; copy: bigint }): bigint { ${body} }`;
  expect(messages(await verify([save(source)]))).toEqual([expect.stringContaining('in a statement of its own')]);
});

test('rejects a conditional await in a nullish field assignment', async () => {
  const source = `/** @ensures true */
  export async function unsupported(b: { value?: bigint }): Promise<void> { b.value ??= await 1n; }`;
  expect(messages(await verify([save(source)]))).toEqual([
    expect.stringContaining('Give the awaited value a name first'),
  ]);
});

test('a function assigns to a field of an object parameter', async () => {
  const source = `type Account = { value: bigint };
/** @ensures a.value === 1n */
export function reset(a: Account): void {
  a.value = 1n;
}`;
  expect(await verify([save(source)])).toEqual({ verified: ['reset'], diagnostics: [] });
  const a = { value: 7n };
  (await load(source)).reset(a);
  expect(a.value).toBe(1n);
});

// oxlint-disable-next-line typescript/no-explicit-any -- a module under test has functions of any shape
type Module = Record<string, (...args: any[]) => any>;
/**
 * Each source has functions that verify and functions named `wrong...` that must fail. `breaks` runs the wrong ones
 * in Node and returns what their contracts claim, which has to be false there, and the same for the right ones.
 */
const features: {
  name: string;
  source: string;
  verified: string[];
  failures: string[];
  model?: Record<string, string>;
  breaks: (m: Module) => { wrong: boolean[]; right: boolean[] };
}[] = [
  {
    name: 'an instance of a class with only public fields',
    source: `export class Item { cost: number = 1; seen: boolean = false; parent: Item | null = null; }
/** @ensures item.cost === 0 && !item.seen */
export function clean(item: Item): void { item.cost = 0; item.seen = false; }
/** @ensures result === 0 */
export function cleaned(item: Item): number { clean(item); return item.cost; }
/** @ensures b.cost === old(b.cost) */
export function wrong(a: Item, b: Item): void { a.cost = 7; }`,
    verified: ['clean', 'cleaned'],
    failures: ['Postcondition failed'],
    breaks: ({ Item, clean, wrong }) => {
      const create = () => Reflect.construct(Item!, []) as { cost: number; seen: boolean };
      const [a, b] = [create(), create()];
      wrong!(a, a);
      b.seen = true;
      clean!(b);
      return { wrong: [a.cost === 1], right: [b.cost === 0 && !b.seen] };
    },
  },
  {
    name: 'the value after a write',
    source: `${account}/** @ensures a.value === 3n */
export function set(a: Account): void { a.value = 3n; }
/** @ensures a.value === 4n */
export function wrong(a: Account): void { a.value = 3n; }`,
    verified: ['inc', 'set'],
    failures: ['Postcondition failed'],
    breaks: ({ set, wrong }) => {
      const [a, b] = [{ value: 0n }, { value: 0n }];
      set(a);
      wrong(b);
      return { right: [a.value === 3n], wrong: [b.value === 4n] };
    },
  },
  {
    name: 'old() for the value at entry, with += and ++',
    source: `type Counter = { count: int; total: bigint };
import type { int } from '@verifyscript/core';
/** @requires c.count < 1000
 * @ensures c.count === old(c.count) + 1 && c.total === old(c.total) + by */
export function add(c: Counter, by: bigint): void { c.count++; c.total += by; }
/** @requires c.count < 1000
 * @ensures c.count === old(c.count) && c.total === old(c.total) + by */
export function wrong(c: Counter, by: bigint): void { c.count++; c.total += by; }`,
    verified: ['add'],
    failures: ['Postcondition failed'],
    breaks: ({ add, wrong }) => {
      const [a, b] = [
        { count: 1, total: 5n },
        { count: 1, total: 5n },
      ];
      add(a, 2n);
      wrong(b, 2n);
      return { right: [a.count === 2 && a.total === 7n], wrong: [b.count === 1 && b.total === 7n] };
    },
  },
  {
    name: 'two parameters that are one object',
    source: `${account}/** @ensures a.value === 1n */
export function wrong(a: Account, b: Account): void { a.value = 1n; b.value = 2n; }
/** @requires a !== b
 * @ensures a.value === 1n && b.value === 2n */
export function apart(a: Account, b: Account): void { a.value = 1n; b.value = 2n; }
/** @ensures b.value === 2n && (a === b || a.value === 1n) */
export function either(a: Account, b: Account): void { a.value = 1n; b.value = 2n; }`,
    verified: ['inc', 'apart', 'either'],
    failures: ['Postcondition failed'],
    model: { 'alias.a.b': 'true' },
    breaks: ({ wrong, either }) => {
      const [a, b] = [{ value: 0n }, { value: 0n }];
      wrong(a, a);
      either(b, b);
      return { right: [b.value === 2n], wrong: [a.value === 1n] };
    },
  },
  {
    name: 'a caller that relies on the value before the call',
    source: `${account}/** @requires a.value === 5n
 * @ensures result === 5n */
export function wrongStale(a: Account): bigint { inc(a); return a.value; }
/** @requires a.value === 5n
 * @ensures result === 6n */
export function fresh(a: Account): bigint { inc(a); return a.value; }
/** @ensures result === old(a.value) + 2n && a.value === result */
export function twice(a: Account): bigint { inc(a); inc(a); return a.value; }`,
    verified: ['inc', 'fresh', 'twice'],
    failures: ['Postcondition failed'],
    model: { 'a.value': '5', $result: '6' },
    breaks: ({ wrongStale, fresh, twice }) => ({
      right: [fresh({ value: 5n }) === 6n, twice({ value: 5n }) === 7n],
      wrong: [wrongStale({ value: 5n }) === 5n],
    }),
  },
  {
    name: 'an object that the caller reaches under another name',
    source: `${account}/** @requires a.value === 5n
 * @ensures result === 5n */
export function wrongConst(a: Account): bigint { const other = a; inc(other); return a.value; }
/** @ensures result === old(a.value) */
export function wrongOther(a: Account, b: Account): bigint { inc(b); return a.value; }
/** @requires a !== b
 * @ensures result === old(a.value) && b.value === old(b.value) + 1n */
export function other(a: Account, b: Account): bigint { inc(b); return a.value; }
/** @ensures result === old(a.value) + 1n */
export function same(a: Account): bigint { const other = a; inc(other); return a.value; }`,
    verified: ['inc', 'other', 'same'],
    failures: ['Postcondition failed', 'Postcondition failed'],
    breaks: ({ wrongConst, wrongOther, other, same }) => {
      const a = { value: 5n };
      return {
        right: [other({ value: 5n }, { value: 1n }) === 5n, same({ value: 5n }) === 6n],
        wrong: [wrongConst({ value: 5n }) === 5n, wrongOther(a, a) === 5n],
      };
    },
  },
  {
    name: 'objects in fields, which can be one object too',
    source: `type Point = { x: bigint };
type Line = { from: Point; to: Point };
/** @ensures l.from.x === 1n */
export function wrong(l: Line): void { l.from.x = 1n; l.to.x = 2n; }
/** @requires l.from !== l.to
 * @ensures l.from.x === 1n && l.to.x === 2n */
export function ends(l: Line): void { l.from.x = 1n; l.to.x = 2n; }
/** @ensures l.from === p && old(l.from).x === 5n */
export function wrongMove(l: Line, p: Point): void { l.from.x = 5n; l.from = p; p.x = 6n; }
/** @ensures l.from === p && p.x === 6n && (old(l.from) === p || old(l.from).x === 5n) */
export function move(l: Line, p: Point): void { l.from.x = 5n; l.from = p; p.x = 6n; }`,
    verified: ['ends', 'move'],
    failures: ['Postcondition failed', 'Postcondition failed'],
    breaks: ({ wrong, ends, wrongMove, move }) => {
      const p = { x: 0n };
      const shared = { from: p, to: p };
      wrong(shared);
      const apart = { from: { x: 0n }, to: { x: 0n } };
      ends(apart);
      const [q, r] = [{ x: 0n }, { x: 0n }];
      wrongMove({ from: q, to: q }, q);
      const before = { x: 0n };
      const line = { from: before, to: before };
      move(line, r);
      return {
        right: [apart.from.x === 1n && apart.to.x === 2n, line.from === r && r.x === 6n && before.x === 5n],
        wrong: [p.x === 1n, q.x === 5n],
      };
    },
  },
  {
    name: 'the numeric type of a field at each write',
    source: `import type { uint8 } from '@verifyscript/core';
type Light = { level: uint8 };
/** @ensures l.level === old(l.level) + 1 */
export function wrong(l: Light): void { l.level = l.level + 1; }
/** @requires l.level < 255
 * @ensures l.level === old(l.level) + 1 */
export function brighter(l: Light): void { l.level = l.level + 1; }
/** @ensures 0 <= result && result <= 255 */
export function level(l: Light): number { if (l.level < 255) brighter(l); return l.level; }`,
    verified: ['brighter', 'level'],
    failures: ['Type invariant failed: uint8'],
    model: { 'l.level': '255' },
    breaks: ({ wrong, brighter }) => {
      const [a, b] = [{ level: 255 }, { level: 254 }];
      wrong(a);
      brighter(b);
      return { right: [b.level === 255], wrong: [a.level <= 255] };
    },
  },
  {
    name: 'branches, loops and a function that only reads',
    source: `${account}/** @ensures result === a.value */
export function get(a: Account): bigint { return a.value; }
/** @ensures a.value === (up ? old(a.value) + 1n : old(a.value) - 1n) && result === a.value */
export function step(a: Account, up: boolean): bigint {
  if (up) inc(a);
  else a.value -= 1n;
  return get(a);
}
/** @ensures a.value === old(a.value) + 1n */
export function wrongStep(a: Account, up: boolean): void {
  if (up) inc(a);
  else a.value -= 1n;
}
/** @requires n >= 0
 * @ensures a.value === old(a.value) + BigInt(n) */
export function raise(a: Account, n: int): void {
  const start = a.value;
  let i: int = 0;
  /** @invariant 0 <= i && i <= n && a.value === start + BigInt(i)
   * @decreases n - i */
  while (i < n) {
    inc(a);
    i++;
  }
}
/** @requires n >= 0
 * @ensures a.value === old(a.value) */
export function wrongRaise(a: Account, n: int): void {
  const start = a.value;
  let i: int = 0;
  /** @invariant 0 <= i && i <= n && a.value === start + BigInt(i)
   * @decreases n - i */
  while (i < n) {
    inc(a);
    i++;
  }
}`,
    verified: ['inc', 'get', 'step', 'raise'],
    failures: ['Postcondition failed', 'Postcondition failed'],
    breaks: ({ step, wrongStep, raise, wrongRaise }) => {
      const [a, b, c, d] = [{ value: 5n }, { value: 5n }, { value: 5n }, { value: 5n }];
      wrongStep(b, false);
      raise(c, 3);
      wrongRaise(d, 3);
      return {
        right: [step(a, false) === 4n && a.value === 4n, c.value === 8n],
        wrong: [b.value === 6n, d.value === 5n],
      };
    },
  },
  {
    name: 'a write before a call that throws',
    source: `${account}/** @ensures result >= 0 */
function checked(x: int): int {
  if (x < 0) throw new Error('negative');
  return x;
}
/** @ensures a.value === 6n */
export function wrong(a: Account, x: int): void {
  try {
    a.value = 5n;
    checked(x);
    a.value = 6n;
  } catch {
    a.value = 7n;
  }
}
/** @ensures a.value === 6n || a.value === 7n */
export function caught(a: Account, x: int): void {
  try {
    a.value = 5n;
    checked(x);
    a.value = 6n;
  } catch {
    a.value = 7n;
  }
}`,
    verified: ['inc', 'checked', 'caught'],
    failures: ['Postcondition failed'],
    breaks: ({ wrong, caught }) => {
      const [a, b] = [{ value: 0n }, { value: 0n }];
      wrong(a, -1);
      caught(b, -1);
      return { right: [b.value === 7n], wrong: [a.value === 6n] };
    },
  },
];

test.each(features)('$name', async ({ source, verified, failures, model, breaks }) => {
  const report = await verify([save(source)]);
  expect(messages(report)).toEqual(failures);
  expect(report.verified).toEqual(verified);
  // Every failure is one of a function that is wrong, and has an input to show.
  for (const d of report.diagnostics) expect(d.counterexample).toBeDefined();
  if (model) expect(report.diagnostics[0]!.counterexample).toMatchObject(model);
  const ran = breaks(await load(source));
  expect(ran.wrong.length).toBe(failures.length);
  expect(ran.wrong).toEqual(ran.wrong.map(() => false));
  expect(ran.right).toEqual(ran.right.map(() => true));
});

test('JavaScript with JSDoc types and .vts files', async () => {
  const js = `/** @typedef {{ value: bigint, name: string }} Item */
/**
 * @param {Item} item
 * @param {bigint} by
 * @ensures item.value === old(item.value) + by && item.name === old(item.name)
 */
export function raise(item, by) { item.value += by; }
/**
 * @param {Item} a
 * @param {Item} b
 * @ensures b.value === old(b.value)
 */
export function wrong(a, b) { raise(a, 1n); }`;
  const report = await verify([save(js, 'js')]);
  expect(report.verified).toEqual(['raise']);
  expect(messages(report)).toEqual(['Postcondition failed']);
  expect(report.diagnostics[0]!.counterexample).toMatchObject({ 'alias.a.b': 'true' });
  const item = { value: 1n, name: 'a' };
  (await load(js)).wrong(item, item);
  expect(item.value).toBe(2n);

  const vts = `type Account = { value: bigint };
export function inc(a: Account): void
  ensures a.value === old(a.value) + 1n;
{
  a.value = a.value + 1n;
}
export function wrong(a: Account): void
  ensures a.value === old(a.value);
{
  inc(a);
}`;
  const native = await verify([save(vts, 'vts')]);
  expect(native.verified).toEqual(['inc']);
  expect(messages(native)).toEqual(['Postcondition failed']);
  // The compiled module has no declaration of old.
  const built = await compile([save(vts.slice(0, vts.indexOf('export function wrong')), 'vts')]);
  expect(built.diagnostics).toEqual([]);
  expect(built.outputs[0]!.javascript).not.toMatch(/function old|var old/);
  expect(built.outputs[0]!.declarations).not.toMatch(/function old/);
});

test('a named arrow writes through literal keys and its callers see the effects', async () => {
  const source = `type A = { owner: { value: bigint } };
/** @ensures a.owner.value === old(a.owner.value) + 1n */
export const inc = (a: A): void => { a['owner']['value']++; };
/** @ensures a.owner.value === old(a.owner.value) */
export function wrong(a: A): void { inc(a); }`;
  const report = await verify([save(source)]);
  expect(messages(report)).toEqual(['Postcondition failed']);
  expect(report.verified).toEqual(['inc']);
  const a = { owner: { value: 1n } };
  (await load(source)).wrong(a);
  expect(a.owner.value).toBe(2n);
});

test('a function in another file changes the object', async () => {
  const first = save(`export type Account = { value: bigint };
/** @ensures a.value === old(a.value) * 2n */
export function double(a: Account): void { a.value *= 2n; }`);
  const name = first.slice(first.lastIndexOf('/') + 1, -3);
  const second = save(`import { double, type Account } from './${name}.js';
import * as accounts from './${name}.js';
/** @requires a.value === 2n
 * @ensures a.value === 8n */
export function twice(a: Account): void { double(a); accounts.double(a); }
/** @requires a.value === 2n
 * @ensures a.value === 4n */
export function wrong(a: Account): void { double(a); accounts.double(a); }`);
  const report = await verify([second]);
  expect(report.verified).toEqual(['twice', 'double']);
  expect(messages(report)).toEqual(['Postcondition failed']);
});

test('a field name has one type, also in an object whose field no function reads', async () => {
  const head = `import type { int } from '@verifyscript/core';
type Whole = { v: int };
type Half = { v: number };
`;
  const twoTypes = 'The field v is number here and int in another object that can change';
  // TypeScript lets an object with a number be stored where the field is an int, and nothing here reads w.v.
  const stored = (other: string) => `${head}/** @ensures Number.isInteger(h.o.v) */
export function store(h: { o: Whole }, w: ${other}): void { h.o = w; }`;
  const wrong = await verify([save(stored('Half'))]);
  expect(wrong.verified).toEqual([]);
  expect(messages(wrong).join('\n')).toContain(twoTypes);
  expect(await verify([save(stored('Whole'))])).toEqual({ verified: ['store'], diagnostics: [] });
  const [h, g] = [{ o: { v: 1 } }, { o: { v: 1 } }];
  (await load(stored('Half'))).store(h, { v: 0.5 });
  (await load(stored('Whole'))).store(g, { v: 2 });
  expect([Number.isInteger(h.o.v), Number.isInteger(g.o.v)]).toEqual([false, true]);

  // The same for an argument: `leave` reads no field, and its caller would keep an int that is 0.5.
  const passed = (type: string, value: string) => `${head}/** @ensures a.v === ${value} */
export function set(a: ${type}): void { a.v = ${value}; }
/** @ensures true */
export function leave(a: Whole): void { set(a); }`;
  const narrow = await verify([save(passed('Half', '0.5'))]);
  expect(narrow.verified).toEqual(['set']);
  expect(messages(narrow).join('\n')).toContain('The field v is int here and number in another object that can change');
  expect(messages(narrow).join('\n')).toContain('parameter a of set');
  expect((await verify([save(passed('Whole', '2'))])).verified).toEqual(['set', 'leave']);
  const [a, b] = [{ v: 1 }, { v: 1 }];
  (await load(passed('Half', '0.5'))).leave(a);
  (await load(passed('Whole', '2'))).leave(b);
  expect([Number.isInteger(a.v), Number.isInteger(b.v)]).toEqual([false, true]);
});

test('a .vts module with a function named old keeps it', async () => {
  const own = `function old(x: bigint): bigint
  ensures result === x;
{
  return x;
}
export function same(x: bigint): bigint
  ensures result === x;
{
  return old(x);
}`;
  expect(await verify([save(own, 'vts')])).toEqual({ verified: ['old', 'same'], diagnostics: [] });
});

// A Map or a Set of scalars is no object that such a function can change (#1864).
// A Map can have the value NaN, which is not equal to itself.
const store = `/** @ensures Object.is(out.total, counts.get(name) ?? 0) */
export function store(out: { total: number }, counts: ReadonlyMap<string, number>, name: string): void {
  out.total = counts.get(name) ?? 0;
}
`;
test('reads a Map and a Set beside an object that changes', async () => {
  const source = `${store}/** @ensures Object.is(out.total, counts.get('a') ?? 0) */
export function outer(out: { total: number }, counts: ReadonlyMap<string, number>): void { store(out, counts, 'a'); }
/** @ensures out.found === names.has(name) */
export function find(out: { found: boolean }, names: ReadonlySet<string>, name: string): void {
  out.found = names.has(name);
}`;
  expect(await verify([save(source)])).toEqual({ verified: ['store', 'outer', 'find'], diagnostics: [] });
  const out = { total: 0, found: false };
  const { outer, find } = await load(source);
  outer(out, new Map([['a', 4]]));
  find(out, new Set(['b']), 'b');
  expect(out).toEqual({ total: 4, found: true });
  const js = `/** @param {{ total: number }} out
 * @param {ReadonlyMap<string, bigint>} counts
 * @returns {void}
 * @ensures out.total === (counts.has('a') ? 1 : 2) */
export function pick(out, counts) { out.total = counts.has('a') ? 1 : 2; }`;
  expect(await verify([save(js, 'js')], { isolated: true })).toEqual({ verified: ['pick'], diagnostics: [] });
});
test.each([
  [
    '/** @ensures out.total === (counts.get("a") ?? 0) */',
    'out: { total: number }, counts: ReadonlyMap<string, number>',
    "out.total = counts.get('a') ?? 0;",
    'Postcondition failed',
  ],
  [
    '/** @ensures Object.is(out.total, 0) */',
    'out: { total: number }, counts: ReadonlyMap<string, number>',
    "out.total = counts.get('a') ?? 0;",
    'Postcondition failed',
  ],
  [
    "/** @ensures Object.is(out.total, counts.get('a') ?? 0) */",
    'out: { total: number }, counts: ReadonlyMap<string, number>, more: ReadonlyMap<string, number>',
    "store(out, more, 'a');",
    'Postcondition failed',
  ],
  // The object in the Map can be the one that changes.
  [
    '/** @ensures true */',
    'out: { total: number }, m: ReadonlyMap<string, { total: number }>',
    'out.total = 1;',
    'a ReadonlyMap or',
  ],
  ['/** @ensures true */', 'out: { total: number }, m: Map<string, number>', 'out.total = 1;', 'a ReadonlyMap or'],
])('proves no more with a Map beside an object that changes: %s (%s)', async (contract, params, body, message) => {
  const report = await verify([save(`${store}${contract}\nexport function f(${params}): void { ${body} }`)]);
  expect(report.verified).toEqual(['store']);
  expect(messages(report)).toEqual([expect.stringContaining(message)]);
});
test('an async function that changes an object takes no Map', async () => {
  const report = await verify([
    save(`/** @ensures true */
export async function f(out: { total: number }, m: ReadonlyMap<string, number>, p: Promise<number>): Promise<void> {
  const n = await p; out.total = n;
}`),
  ]);
  expect(report.verified).toEqual([]);
  expect(messages(report)).toEqual([expect.stringContaining('a ReadonlyMap or')]);
});

// A tuple is an object with the fields 0, 1 and so on (#1867).
test('a function assigns to an element of a tuple', async () => {
  const source = `/** @ensures range[0] === 0
 * @ensures Object.is(range[1], old(range[1])) */
export function reset(range: [number, number]): void { range[0] = 0; }
/** @requires a !== b
 * @ensures a[0] === 0 && b[0] === 1 */
export function apart(a: [number, number], b: [number, number]): void { a[0] = 0; b[0] = 1; }
/** @ensures r[0] === 1 */
export function outer(r: [number, number]): void { reset(r); r[0] += 1; }`;
  expect(await verify([save(source)])).toEqual({
    verified: ['reset', 'apart', 'outer'],
    diagnostics: [],
  });
  const [a, b] = [
    [5, 6],
    [7, 8],
  ];
  const { apart, outer } = await load(source);
  apart(a, b);
  outer(b);
  expect([a, b]).toEqual([
    [0, 6],
    [1, 8],
  ]);
  const mixed = `/** @ensures range[0] === 1n && range[1] === 'x' && result === 2 */
export function mixed(range: [bigint, string]): number { range[0] = 1n; range[1] = 'x'; return range.length; }`;
  expect(await verify([save(mixed)])).toEqual({ verified: ['mixed'], diagnostics: [] });
  const js = `/** @param {[number, number]} range
 * @returns {void}
 * @ensures range[0] === 0 */
export function clear(range) { range[0] = 0; }`;
  expect(await verify([save(js, 'js')], { isolated: true })).toEqual({ verified: ['clear'], diagnostics: [] });
});
test.each([
  ['a: [number, number]', 'a[0] = 0;', 'a[1] === 0', 'Postcondition failed'],
  // Two parameters can be the same array.
  ['a: [number, number], b: [number, number]', 'a[0] = 0; b[0] = 1;', 'a[0] === 0', 'Postcondition failed'],
  ['a: [string, string], b: readonly [string, string]', "a[0] = 'q';", 'b[0] === old(b[0])', 'Postcondition failed'],
  ['a: [number, number], xs: readonly number[]', 'a[0] = 1;', 'true', 'can be the same array as another parameter'],
  ['a: [number, number], o: { xs: number[] }', 'a[0] = 1;', 'true', 'can be the same array as another parameter'],
  ['a: [number, number], o: { length: number }', 'a[0] = 1; o.length = 0;', 'true', 'length'],
  ['a: [number, number]', 'a[0] = 1; a.push(3);', 'true', ''],
  ['a: [number, number]', 'a[0] = 1; a.length = 2;', 'true', ''],
  ['a: [number, number], i: number', 'a[i] = 1;', 'true', 'Conversion to int requires a safe integer'],
  ['a: [number, number]', '[a[0], a[1]] = [a[1], a[0]];', 'Object.is(a[0], old(a[0]))', 'Postcondition failed'],
  ['o: { r: [number, number] }', 'o.r[0] = 1;', 'true', ''],
])('a write to a tuple proves no more: (%s) { %s } %s', async (params, body, claim, message) => {
  const report = await verify([save(`/** @ensures ${claim} */\nexport function f(${params}): void { ${body} }`)]);
  expect(report.verified).toEqual([]);
  expect(messages(report).join('\n')).toContain(message);
  expect(report.diagnostics.length).toBeGreaterThan(0);
});

test('a read-only record factory keeps its proof when mentioned by a writer', async () => {
  const report = await verify([
    save(`type P = { x: bigint };
/** @ensures result.x === p.x */
export function copy(p: P): P { return { x: p.x }; }
/** @ensures p.x === 1n */
export function update(p: P): void {
  p.x = 1n;
  copy(p);
}`),
  ]);
  expect(report.verified).toContain('copy');
  expect(report.diagnostics).toMatchObject([{ line: 7, message: expect.stringContaining('Unverified callee copy') }]);
});

const rejected: [name: string, body: string, message: string][] = [
  ['a readonly field', 'export function f(a: { readonly value: bigint }): void { a.value = 1n; }', 'TS2540'],
  ['a Readonly object', 'export function f(a: Readonly<Account>): void { a.value = 1n; }', 'TS2540'],
  [
    'a frozen module constant',
    'const fixed = Object.freeze({ value: 0n });\nexport function f(): void { inc(fixed); }',
    'inc can change this object',
  ],
  [
    'a module constant',
    'const shared: Account = { value: 0n };\nexport function f(): void { inc(shared); }',
    'shared is a module constant',
  ],
  [
    'Object.freeze',
    'export function f(a: Account): void { Object.freeze(a); inc(a); }',
    'Object.freeze is not a checked',
  ],
  ['a new object', 'export function f(): void { inc({ value: 0n }); }', 'inc can change this object'],
  ['one of two objects', 'export function f(a: Account, b: Account, c: boolean): void { inc(c ? a : b); }', 'inc can'],
  [
    'a write by key',
    "export function f(a: Account): void { inc(a); const k = 'value'; a[k] = 1n; }",
    'literal field name',
  ],
  ['a delete', 'export function f(a: { value?: bigint }): void { delete a.value; }', 'is changed here'],
  [
    'a write in an expression',
    'export function f(a: Account): bigint { return (a.value = 1n) + 1n; }',
    'statement of its own',
  ],
  ['a let for an object', 'export function f(a: Account): void { let b = a; b.value = 1n; }', 'must be const'],
  [
    'a new value for the parameter',
    'export function f(a: Account, b: Account): void { a = b; a.value = 1n; }',
    'const',
  ],
  [
    'a returned object that can hide an optional field',
    'export function f(a: Account): { value: bigint; note?: string } { a.value = 1n; return a; }',
    'Declare the field note',
  ],
  [
    'a fresh result',
    'export function f(a: Account): Account { a.value = 1n; return {value: 2n}; }',
    'Return an object parameter directly',
  ],
  ['a type parameter', 'export function f<T extends Account>(a: T): void { a.value = 1n; }', 'Assignment only'],
  ['an optional narrowed number', 'export function f(a: { note?: uint8 }): void { a.note = 1; }', 'unsupported'],
  ['a nullable literal', 'export function f(a: { note: 1 | null }): void { a.note = 1; }', 'unsupported'],
  [
    'an array in a field',
    'export function f(a: { xs: number[] }): void { a.xs = []; }',
    'instead of replacing the whole array',
  ],
  ['a field named length', 'export function f(a: { length: int }, xs: number[]): void { a.length = 0; }', 'length'],
  [
    'one name with two types',
    'export function f(a: { value: int }): void { a.value = 1; }',
    'The field value is int here and bigint in another object',
  ],
  ['an object that can be null', 'export function f(a: Account | null): void { if (a) a.value = 1n; }', 'changed here'],
  [
    'an instance of a class with a protected method',
    'class Box { size = 1; protected get(): number { return 1; } }\nexport function f(b: Box): void { b.size = 2; }',
    'Box is a class, and only its methods can change an instance',
  ],
  [
    'an instance of a class with a private field',
    'class Box { size = 1; private n = 1; }\nexport function f(b: Box): void { b.size = 2; }',
    'Box is a class, and only its methods can change an instance',
  ],
  [
    'an instance of a class with an invariant',
    '/** @invariant this.size >= 0 */\nclass Box { size: number = 1; }\nexport function f(b: Box): void { b.size = -2; }',
    'Box is a class, and only its methods can change an instance',
  ],
  [
    'an instance of a class with a subclass',
    'class Box { size = 1; }\nclass Lid extends Box { top = 1; }\nexport function f(b: Box): void { b.size = 2; }',
    'Box is a class, and only its methods can change an instance',
  ],

  [
    'a write in a callback',
    'export function f(a: Account, xs: bigint[]): void { xs.forEach((x) => { a.value += x; }); }',
    '',
  ],
  [
    'recursion without a measure',
    'export function f(a: Account, n: int): void { a.value = 1n; if (n > 0) f(a, n - 1); }',
    'Recursive call to f requires decreases',
  ],
  [
    'a call in a contract',
    '/** @ensures inc(a) === undefined */\nexport function f(a: Account): void { a.value = 1n; }',
    '',
  ],
  [
    'old in the body',
    'export function f(a: Account): bigint { a.value = 1n; return old(a.value); }',
    'old() is available',
  ],
  [
    'old in a precondition',
    '/** @requires old(a.value) === 1n */\nexport function f(a: Account): void { a.value = 1n; }',
    'old() is available only in @ensures',
  ],
  [
    'old without a write',
    '/** @ensures result === old(a.value) */\nexport function f(a: Account): bigint { return a.value; }',
    'old() can read only scalar parameters here',
  ],
  [
    'a contract that the code calls',
    "import { ensures } from '@verifyscript/core';\nexport function f(a: Account): void { ensures(() => a.value === 1n); a.value = 1n; }",
    'as JSDoc tags',
  ],
];
test.each(rejected)('rejects %s', async (_, body, message) => {
  const own = body.includes('/**') || body.includes('ensures(');
  const source = own ? body : body.replace(/^export (?:function|const) f/m, '/** @ensures true */\n$&');
  const report = await verify([save(account + source)]);
  expect(report.verified).not.toContain('f');
  expect(report.diagnostics.length).toBeGreaterThan(0);
  expect(messages(report).join('\n')).toContain(message);
});

test('a method cannot give its object to a function that changes it, and exports have no runtime check', async () => {
  const source = `export class Point {
  x: number = 0;
  /** @ensures this.x === 5 */
  viaFunction(): void { poke(this); }
}
/** @ensures p.x === 5 */
export function poke(p: { x: number }): void { p.x = 5; }`;
  const report = await verify([save(source)]);
  expect(report.verified).toEqual(['poke']);
  expect(report.diagnostics.length).toBe(1);

  const built = await compile(
    [
      save(`type Account = { value: bigint };
/** @ensures a.value === 1n */
export function reset(a: Account): void { a.value = 1n; }`),
    ],
    { checkedExports: true },
  );
  expect(messages(built)).toEqual(['Checked exports cannot change an object parameter. Return the new values']);
});

test('a write preserves null and undefined as distinct field values across calls and aliases', async () => {
  const source = `type Data = { score?: bigint; text: string | null; flag?: boolean | null | undefined };
/** @ensures a.score === (old(a.score) ?? 0n) + 1n && a.text === null && a.flag === undefined */
export function bump(a: Data): void {
  if (a.score === undefined) a.score = 0n;
  a.score++;
  a.text = null;
  a.flag = undefined;
}
/** @ensures result */
export function right(a: Data): boolean {
  const prev = a.score;
  bump(a);
  return a.score === (prev ?? 0n) + 1n && a.text === null && a.flag === undefined;
}
/** @ensures a.flag === null */
export function wrong(a: Data,b: Data): void {
  a.flag = null;
  bump(b);
}`;
  const report = await verify([save(source)]);
  expect(messages(report)).toEqual(['Postcondition failed']);
  expect(report.verified).toEqual(['bump', 'right']);
  expect(report.diagnostics[0]?.counterexample).toMatchObject({ 'alias.a.b': 'true' });
  const { right, wrong } = await load(source);
  const data = { text: 'x' };
  expect(right(data)).toBe(true);
  expect(data).toEqual({ score: 1n, text: null, flag: undefined });
  wrong(data, data);
  expect(data).toHaveProperty('flag', undefined);
});

test('an alias can invalidate the type checker narrowing an optional field', async () => {
  const source = `type Box = { x?: bigint | undefined };
export function clear(box: Box): void { box.x = undefined; }
/** @ensures true */
export function wrong(a: Box,b: Box): bigint { if (a.x === undefined) return 0n; clear(b); return a.x; }
/** @requires a !== b
 * @ensures true */
export function right(a: Box,b: Box): bigint { if (a.x === undefined) return 0n; clear(b); return a.x; }`;
  const report = await verify([save(source)]);
  expect(report.verified).toEqual(['clear', 'right']);
  expect(messages(report).join()).toContain('can be undefined');
  const { wrong } = await load(source);
  const box = { x: 1n };
  expect(wrong(box, box)).toBeUndefined();
});

test('a counterexample can name an absent field and a call can preserve negative zero', async () => {
  const source = `type Box = { x?: number | undefined };
/** @ensures Object.is(a.x,old(a.x)) */
export function keep(a: Box): void { a.x = a.x; }
/** @ensures result */
export function wrong(alias: Box): boolean { keep(alias); return alias.x !== undefined; }`;
  const report = await verify([save(source)]);
  expect(report.verified).toEqual(['keep']);
  expect(report.diagnostics[0]?.counterexample).toMatchObject({ 'alias.x': 'undefined' });
  const box = { x: -0 };
  const { keep, wrong } = await load(source);
  keep(box);
  expect(Object.is(box.x, -0)).toBe(true);
  expect(wrong({})).toBe(false);
});

test.each(['fill(box);', 'const alias = box; fill(alias);', 'parent.box = box;'])(
  'an optional data field cannot be hidden in %s',
  async (body) => {
    const source = `type Base = { id: string };
type Full = { id: string; count?: bigint };
function fill(box: Full): void { box.count = 1n; }
/** @ensures true */
export function unsafe(box: Base, parent: {box:Full}): void { ${body} }`;
    const report = await verify([save(source)]);
    expect(report.verified).not.toContain('unsafe');
    expect(messages(report).join()).toContain('Declare the field count');
  },
);

test('different optional children cannot be installed through an alias', async () => {
  const source = `type Base = {id: string};
type Full = {id: string; counter?: bigint};
/** @ensures true */
export function alias(a:{box:Full}, b:{box:Base}, other:Base): void {
  b.box = other;
  a.box.counter = 1n;
}`;
  const report = await verify([save(source)]);
  expect(report.verified).toEqual([]);
  expect(messages(report).join()).toContain('The field box');
});

test('a nullable value may be replaced while waiting', async () => {
  const source = `type State = {text: string | null};
/** @ensures result */
export async function wrong(s: State): Promise<boolean> {
  s.text = null;
  await null;
  return s.text === null;
}
/** @ensures result */
export async function right(s: State): Promise<boolean> {
  await null;
  s.text = null;
  return s.text === null;
}`;
  const report = await verify([save(source)]);
  expect(report.verified).toEqual(['right']);
  const { right, wrong } = await load(source);
  for (const fn of [right, wrong]) {
    const s = { text: 'before' };
    const pending = fn(s);
    s.text = 'other';
    expect(await pending).toBe(fn === right);
  }
});

test('a guard can justify a nullable field read and a wrong length fails', async () => {
  const source = `type A = { name: string | null; count?: bigint };
/** @ensures a.count !== undefined && a.count >= 0n
 * @ensures a.name !== null && a.name.length === 2 */
export function set(a: A): void {
  a.name = 'ok';
  a.count = 0n;
}`;
  expect(await verify([save(source)])).toMatchObject({ verified: ['set'], diagnostics: [] });
  expect(messages(await verify([save(source.replace("= 'ok'", "= 'x'"))]))).toEqual(['Postcondition failed']);
});

test('a returned field assignment evaluates its original owner and right side once', async () => {
  const source = `type Box = {score:bigint};
type Pair = {child:Box};
function swap(a:Pair,other: Box): bigint {
  a.child=other;
  other.score++;
  return 5n;
}
/** @requires a.child !== other
 * @ensures other.score === old(other.score) + 1n
 * @ensures old(a.child).score === result && result === 5n */
export function update(a:Pair,other:Box): bigint {
  return (a.child.score = swap(a,other));
}
/** @ensures result === a.child.score */
export function wrong(a:Pair,other:Box): bigint {
  return (a.child.score = swap(a,other));
}
/** @ensures result === old(b.score) + 1n && b.score === result */
export function bump(b: Box):bigint { return b.score += 1n; }`;
  const report = await verify([save(source)]);
  expect(report.verified).toEqual(['swap', 'update', 'bump']);
  expect(messages(report)).toEqual(['Postcondition failed']);
  const { update, wrong, bump } = await load(source);
  const first = { score: 0n },
    second = { score: 0n };
  const pair = { child: first };
  expect(update(pair, second)).toBe(5n);
  expect(first.score).toBe(5n);
  expect(second.score).toBe(1n);
  expect(bump(second)).toBe(2n);
  expect(wrong(pair, first)).not.toBe(pair.child.score);
});

test('a returned assignment must establish both field and result refinements', async () => {
  const source = `import type { uint8 } from '@verifyscript/core';
export function checkResult(box: {x: number}): uint8 { return box.x = 256; }
export function checkField(box: {y: uint8}): number { return box.y = 256; }`;
  const report = await verify([save(source)]);
  expect(report.verified).toEqual([]);
  expect(messages(report)).toEqual(['Return type invariant failed: uint8', 'Type invariant failed: uint8']);
});

test('array fields use one length and one element at each index across aliases', async () => {
  const source = `type Bag = { items: bigint[] };
/** @requires bag.items.length < 4294967295
 * @ensures bag.items.length === old(bag.items.length) + 1
 * @ensures bag.items[old(bag.items.length)] === 4n */
export function append(bag: Bag): void { bag.items.push(4n); }
/** @requires a.items.length > 0 && b.items.length > 0
 * @ensures a.items[0] === 1n */
export function wrong(a: Bag,b: Bag): void { a.items[0]=1n; b.items[0]=2n; }
/** @requires a.items.length > 0 && b.items.length > 0 && a.items !== b.items
 * @ensures a.items[0] === 1n */
export function right(a: Bag,b: Bag): void { a.items[0]=1n; b.items[0]=2n; }
/** @requires bag.items.length < 4294967295
 * @ensures xs.length === old(xs.length) */
export function wrongSize(bag:Bag, xs: readonly bigint[]): void { append(bag); }`;
  const report = await verify([save(source)]);
  expect(report.verified).toEqual(['append', 'right']);
  expect(messages(report)).toEqual(['Postcondition failed', 'Postcondition failed']);
  const { append, wrong, right, wrongSize } = await load(source);
  const bag = { items: [0n] };
  append(bag);
  expect(bag.items).toEqual([0n, 4n]);
  right(bag, { items: [0n] });
  expect(bag.items[0]).toBe(1n);
  wrong(bag, { items: bag.items });
  expect(bag.items[0]).toBe(2n);
  const xs = bag.items;
  wrongSize(bag, xs);
  expect(xs.length).toBe(3);
});

test('an argument can grow the array before the outer push chooses its index', async () => {
  const source = `type Bag = { items: string[] };
/** @requires bag.items.length < 4294967295 */
function first(bag:Bag):string { bag.items.push('first'); return 'last'; }
/** @requires bag.items.length <= 4294967293
 * @ensures bag.items.length === old(bag.items.length)+2
 * @ensures bag.items[old(bag.items.length)] === 'first'
 * @ensures bag.items[old(bag.items.length)+1] === 'last' */
export function both(bag:Bag):void { bag.items.push(first(bag)); }`;
  const report = await verify([save(source)]);
  expect(messages(report)).toEqual([]);
  expect(report.verified).toEqual(['first', 'both']);
  const bag = { items: [] };
  (await load(source)).both(bag);
  expect(bag.items).toEqual(['first', 'last']);
});

test('clearing a nested array changes its length', async () => {
  await expectProofPair({
    source: `/** @ensures target: bag.xs.length === 0 */
export function subject(bag:{xs:bigint[]}):void{bag.xs.length=0;}`,
    property: 'bag.xs.length === 0',
    replacement: 'bag.xs.length === old(bag.xs.length)',
    witness: {},
  });
});

test.each([
  ['bag.xs.push(1n);', 'Type invariant failed: uint32'],
  ['bag.xs[0] = 1n;', 'array index in bounds'],
  ['bag.xs.push(bag.xs[0]!);', 'Array index out of bounds'],
  ['bag.xs.length = 1;', 'length between zero and the current array length'],
])('checks bounds and capacity for %s', async (body, message) => {
  const report = await verify([
    save(`/** @ensures true */
export function write(bag:{xs:bigint[]}):void { ${body} }`),
  ]);
  expect(report.verified).toEqual([]);
  expect(messages(report).join()).toContain(message);
});

test('replacing a nested object through an alias cannot hide an array field', async () => {
  const source = `type Base = {name: string};
type Full = {name: string; items: bigint[]};
/** @ensures result */
export function hidden(a:{child:Base}, b:{child:Full}, other:Base):boolean {
  a.child = other;
  return b.child.items.length >= 0;
}`;
  const report = await verify([save(source)]);
  expect(report.verified).toEqual([]);
  expect(messages(report).join()).toContain('Declare the same fields');
  const root = { child: { name: 'initial', items: [] } };
  const extra = { name: 'other', items: { length: -1 } };
  expect((await load(source)).hidden(root, root, extra)).toBe(false);
});

test('an indexed write preserves the other elements and treats minus zero as zero', async () => {
  const source = `type Bag = { items:number[] };
/** @requires bag.items.length >= 2
 * @ensures Object.is(bag.items[1],old(bag.items[1]))
 * @ensures Object.is(bag.items[0],-0) */
export function reset(bag:Bag):void { bag.items[-0]=-0; }`;
  const report = await verify([save(source)]);
  expect(messages(report)).toEqual([]);
  expect(report.verified).toEqual(['reset']);
  const bag = { items: [1, NaN] };
  (await load(source)).reset(bag);
  expect(bag.items).toEqual([-0, NaN]);
  expect(messages(await verify([save(source.replace('[-0]=-0', '[-0]=0'))]))).toEqual(['Postcondition failed']);
});

test('a field named length cannot double as the heap length of an array', async () => {
  const report = await verify([
    save(`/** @ensures true */
export function change(bag:{ length: bigint[] }):void {
  if (bag.length.length > 0) bag.length[0] = 0n;
}`),
  ]);
  expect(report.verified).toEqual([]);
  expect(messages(report).join()).toContain('field named length');
});

test('a loop in a callee changes only the parameter it writes and its aliases', async () => {
  const source =
    account +
    `
/** @requires n >= 0
 * @ensures a.value === old(a.value) + BigInt(n) */
export function raise(a: Account, n: int): void {
  const start = a.value;
  let i: int = 0;
  /** @invariant 0 <= i && i <= n && a.value === start + BigInt(i)
   * @decreases n - i */
  while(i<n) { a.value++; i++; }
}
/** @requires n >= 0 && a !== b
 * @ensures b.value === old(b.value) */
export function apart(a: Account,b: Account,n:int): void { raise(a,n); }
/** @requires n >= 0
 * @ensures b.value === old(b.value) */
export function alias(a: Account,b: Account,n:int): void { raise(a,n); }`;
  const report = await verify([save(source)]);
  expect(report.verified, messages(report).join()).toEqual(['inc', 'raise', 'apart']);
  expect(messages(report)).toEqual(['Postcondition failed']);
  const indirect = await verify([save(source.replace('a.value++; i++;', 'inc(a); i++;'))]);
  expect(indirect.verified).not.toContain('apart');
  expect(indirect.diagnostics[0]?.hint).toContain('in a loop invariant');
  const calls = await load(source);
  const a = { value: 0n },
    b = { value: 0n };
  calls.apart(a, b, 2);
  expect(b.value).toBe(0n);
  calls.alias(b, b, 2);
  expect(b.value).toBe(2n);
});
test.each(['[a.value = 2n] = [1n];', '({ value: a.value } = { value: 1n });', 'Object.assign(a,{value:1n});'])(
  'suggests direct field writes for %s without a prior write',
  async (body) => {
    const source =
      account +
      `/** @ensures true */
export function change(a:Account):void { ${body} }`;
    const report = await verify([save(source)]);
    expect(report.verified).toEqual(['inc']);
    expect(messages(report)).toEqual(['Write each field of the object separately, as in a.x = v']);
  },
);

test('two unrelated object types can overlap through the same parameter value', async () => {
  const source = `
type Left = { balance:bigint; owner:string };
type Right = { balance:bigint; open:boolean };
/** @ensures b.balance === old(b.balance) */
export function same(a:Left,b:Right): void { a.balance++; }`;
  const report = await verify([save(source)]);
  expect(report.diagnostics[0]?.hint, messages(report).join()).toContain('@requires !Object.is(a, b)');
  const guarded = source.replace('/** @ensures', '/** @requires !Object.is(a, b)\n * @ensures');
  const checked = await verify([save(guarded)]);
  expect(checked.verified, messages(checked).join()).toEqual(['same']);
  const shared = { balance: 1n, owner: 'A', open: true };
  (await load(source)).same(shared, shared);
  expect(shared.balance).toBe(2n);
});

test.each([
  [
    'a nested writer',
    'function f(a: Account) { function change(b: Account) { b.value++; } change(a); }',
    'to the top level',
  ],
  [
    'a union field',
    "function f(a: { value: bigint; item: {kind:'a',x:string} | {kind:'b',y:boolean} }) { a.value++; return a.item.kind; }",
    'Pass the tag and the scalar fields',
  ],
  [
    'an index signature',
    'function f(a: {value: bigint; bag:{[key:string]:bigint}}) { a.value++; return a.bag["x"]; }',
    'Declare each field by name',
  ],
  [
    'a nonliteral callee default',
    'function f(a: Account) { a.value++; return get(a); }\nfunction get(a:Account, n:bigint=1n+2n) { a.value += n; return a.value; }',
    'Use a scalar literal as the default',
  ],
])('gives guidance for %s', async (_, body, message) => {
  const report = await verify([save(account + '/** @ensures true */\nexport ' + body)]);
  expect(report.verified).not.toContain('f');
  expect(messages(report).join()).toContain(message);
});

test.each([
  ['a call with a parameter of the same name', 'inc(b);'],
  ['an object in a field', 'holder.child.value++;'],
  ['another direct parameter', 'b.value++;'],
])('a loop can also change another object through %s', async (_, change) => {
  const source =
    account +
    `
/** @requires n > 0 && a !== b && holder.child === b
 * @ensures b.value === old(b.value) */
export function wrong(a: Account,b: Account,holder:{child:Account},n:int):void {
  let i:int = 0;
  /** @invariant 0 <= i && i <= n
   * @decreases n - i */
  while(i<n) { a.value++; ${change} i++; }
}`;
  const report = await verify([save(source)]);
  expect(report.verified).toEqual(['inc']);
  expect(messages(report)).toEqual(['Postcondition failed']);
  const b = { value: 1n };
  (await load(source)).wrong({ value: 0n }, b, { child: b }, 2);
  expect(b.value).toBe(3n);
});

test('an identity test handles overlap and cannot call a replacement for Object.is', async () => {
  const source = `type A = { x:bigint; y:boolean };
type B = { x:bigint; z:string };
/** @ensures b.x === old(b.x) */
export function handle(a:A,b:B):void { if(!Object.is(a,b)) a.x++; }`;
  expect(await verify([save(source)])).toEqual({ verified: ['handle'], diagnostics: [] });
  const shared = { x: 1n, y: false, z: 'a' };
  (await load(source)).handle(shared, shared);
  expect(shared.x).toBe(1n);
  for (const replacement of [
    'const Object = {is: (_a:unknown,_b:unknown):boolean=>false};',
    'Object.is = () => false;',
  ]) {
    const report = await verify([save(replacement + '\n' + source)]);
    expect(report.verified, messages(report).join()).not.toContain('handle');
  }
});

const failed = 'Postcondition failed';
const countdown = (name: string, body: string, ensures = 'p.x === 0n', more = '') => `/**
 * @requires n >= 0n
 * @ensures ${ensures}
 * @decreases n
 */
export function ${name}(p: { x: bigint; y: bigint }${more}, n: bigint): void { ${body} }
`;
const recursion = async (source: string) => {
  const file = join(dir, 'recursion.ts');
  writeFileSync(file, source);
  const { verified, diagnostics } = await verify([file]);
  return { verified, messages: diagnostics.map((d) => d.message) };
};

test('a recursive function changes an object, and each call relies on its contract (#1877)', async () => {
  const reset = countdown('reset', 'if (n > 0n) reset(p, n - 1n); p.x = 0n;');
  const add = countdown(
    'add',
    'if (n > 0n) { p.x += 1n; add(p, n - 1n); }',
    'p.x === old(p.x) + n && p.y === old(p.y)',
  );
  const even = countdown('even', 'if (n > 0n) odd(p, n - 1n); p.x = 0n;');
  const odd = countdown('odd', 'if (n > 0n) even(p, n - 1n); p.x = 0n;');
  const caller = `/** @ensures result === old(p.x) + 5n && p.y === old(p.y) */
export function twice(p: { x: bigint; y: bigint }): bigint { add(p, 2n); add(p, 3n); return p.x; }
`;
  expect(await recursion(reset + add + even + odd + caller)).toEqual({
    verified: expect.arrayContaining(['reset', 'add', 'even', 'odd', 'twice']),
    messages: [],
  });
});

test('a recursive call forgets the fields that it writes, in every object (#1877)', async () => {
  const weak = countdown('weak', 'if (n > 0n) weak(p, n - 1n); p.x = 0n;', 'true');
  const caller = (body: string, ensures: string) => `/** @ensures ${ensures} */
export function use(p: { x: bigint; y: bigint }, q: { x: bigint; y: bigint }): void { ${body} }
`;
  const use = (ensures: string) => recursion(weak + caller('weak(p, 1n);', ensures));
  expect(await use('p.y === old(p.y) && q.y === old(q.y)')).toEqual({ verified: ['weak', 'use'], messages: [] });
  for (const ensures of ['p.x === old(p.x)', 'q.x === old(q.x)', 'p.x === 0n'])
    expect(await use(ensures), ensures).toEqual({ verified: ['weak'], messages: [failed] });
  const loop =
    '\n/** @invariant p.x === 5n && 0n <= i && i <= 2n\n @decreases 2n - i */\nwhile (i < 2n) { weak(p, 0n); i += 1n; }';
  const { verified, messages } = await recursion(weak + caller(`let i = 0n; p.x = 5n; ${loop}`, 'p.x === 5n'));
  expect(verified).toEqual(['weak']);
  expect(messages).toEqual(['Loop invariant not preserved']);
});

test.each([
  ['a false claim', countdown('f', 'if (n > 0n) f(p, n - 1n); p.x = 0n;', 'p.x === 1n'), failed],
  ['a claim that only the recursion makes', countdown('f', 'if (n > 0n) f(p, n - 1n);'), failed],
  ['false', countdown('f', 'if (n > 0n) f(p, n - 1n);', 'false'), failed],
  ['the same measure', countdown('f', 'f(p, n);'), 'Recursive call did not strictly decrease'],
  [
    'the same measure in a cycle',
    countdown('f', 'if (n > 0n) g(p, n); p.x = 0n;') + countdown('g', 'if (n > 0n) f(p, n); p.x = 0n;'),
    'Recursive call did not strictly decrease',
  ],
  [
    'no measure',
    countdown('f', 'if (n > 0n) f(p, n - 1n); p.x = 0n;').replace(' * @decreases n\n', ''),
    'Recursive call to f requires decreases',
  ],
  [
    'an alias',
    countdown('f', 'if (n > 0n) f(p, q, n - 1n); p.x = 0n;', 'q.x === old(q.x)', ', q: { x: bigint; y: bigint }'),
    failed,
  ],
  [
    'a throw',
    countdown('f', 'if (p.y === 9n) throw new Error("no"); if (n > 0n) f(p, n - 1n); p.x = 0n;'),
    'f calls itself and can throw, which is unsupported if it changes an object',
  ],
  [
    'a measure that the function changes',
    `/** @requires p.x >= 0n\n * @ensures p.x === 0n\n * @decreases p.x */
export function f(p: { x: bigint }): void { if (p.x > 0n) { p.x += 1n; f(p); } }`,
    'Recursive call did not strictly decrease',
  ],
])('refuses a recursive function with %s (#1877)', async (_, source, message) => {
  const { verified, messages } = await recursion(source);
  expect(verified).toEqual([]);
  expect(messages).toContain(message);
});

test('old reads a field or element at entry, never a snapshot of the whole parameter', async () => {
  const source = `/** @requires b.length > 1
 * @ensures b[0] === old(b)[0] */
export function first(b: Uint8Array): void { b[0] = 8; }
/** @requires b.length > 0
 * @ensures b.every((x, i) => x === old(b)[i]) */
export function all(b: Uint8Array): void { b[0] = 8; }
/** @ensures o.n === old(o).n */
export function field(o: { n: number }): void { o.n = 8; }
/** @requires b.length > 1
 * @ensures b[0] === old(b[0]) */
export function kept(b: Uint8Array): void { b[1] = 8; }
/** @requires b.length > 1
 * @ensures b[0] === old(b[0]) */
export function changed(b: Uint8Array): void { b[0] = 8; }`;
  const report = await verify([save(source)]);
  expect(report.verified).toEqual(['kept']);
  expect(messages(report)).toEqual([
    ...Array(3).fill(expect.stringContaining('old(b[i]) or old(o.n)')),
    'Postcondition failed',
  ]);
});

test('old cannot snapshot the receiver or an object parameter of a method', async () => {
  const source = `export class Cell {
  n: number = 0;
  /** @ensures this.n === old(this).n */
  first(): void { this.n = 8; }
  /** @ensures other.n === old(other).n */
  second(other: Cell): void { other.n = 8; }
}`;
  const report = await verify([save(source)]);
  expect(messages(report)).toEqual(Array(2).fill(expect.stringContaining('old(b[i]) or old(o.n)')));
});

test('an untouched direction field can be optional on a nested object', async () => {
  const source = `type Direction = 'left' | 'right';
type Part = { width: number; direction?: Direction };
type Diagram = { direction: Direction; part: Part };
/** @ensures resetWidth: Object.is(diagram.part.width, 0) */
export function reset(diagram: Diagram): void { diagram.part.width = 0; }`;
  expect(await verify([save(source)])).toMatchObject({ verified: ['reset'], diagnostics: [] });
  const wrong = await verify([save(source.replace('width, 0', 'width, 1'))]);
  expect(wrong.diagnostics).toMatchObject([
    { line: 4, clause: 'resetWidth', message: 'Postcondition failed', counterexample: expect.any(Object) },
  ]);
  const write = await verify([save(source.replace('diagram.part.width = 0;', 'diagram.part.direction = undefined;'))]);
  expect(messages(write).join()).toContain('The field direction');
});

test('a writer checks the value after a scalar default takes effect', async () => {
  const property = 'Object.is(range.min, old(range.min) + distance)';
  await expectProofPair({
    source: `interface Range { min: number; max: number }
    /** @ensures target: ${property} */
    export function subject(range: Range, distance: number = 0): void {
      range.min += distance;
    }`,
    property,
    replacement: 'implies(distance === 2, Object.is(range.min, old(range.min)))',
    witness: { distance: '2' },
  });
});

test('a call that changes an object supplies omitted and undefined scalar arguments', async () => {
  await expectProofPair({
    source: `type Account = { value: bigint };
    /** @ensures a.value === old(a.value) + n */
    function add(a: Account, n: bigint = 3n): void { a.value += n; }
    /** @requires a.value === 0n
     * @ensures target: a.value === 8n */
    export function subject(a: Account): void {
      add(a);
      add(a, undefined);
      add(a, 2n);
    }`,
    property: 'a.value === 8n',
    replacement: 'a.value === 6n',
    witness: { 'a.value': '0' },
  });
});

test('an argument that might be undefined cannot bypass the scalar default', async () => {
  const source = `type Account = { value: bigint };
  /** @ensures a.value === n */
  function set(a: Account, n: bigint | undefined = 3n): void { a.value = n; }
  /** @requires x === undefined
   * @ensures a.value === 1n */
  export function wrong(a: Account, x: bigint | undefined): void { set(a, x); }`;
  const report = await verify([save(source)]);
  expect(report.verified).not.toContain('wrong');
  expect(messages(report)).toEqual([expect.stringContaining('Expected bigint, got bigint|undefined')]);
});

test('an object default cannot stand for a scalar', async () => {
  const source = `type Account = { value: bigint };
  /** @ensures true */
  export function reset(a: Account = { value: 0n }): void { a.value = 1n; }`;
  const report = await verify([save(source)]);
  expect(report.verified).toEqual([]);
  expect(messages(report).join()).toContain('Use a scalar literal as the default');
});

test('chained assignments store the same value in both fields', async () => {
  await expectProofPair({
    source: `interface Point { x: number; y: number }
    /** @requires point.x === 4 && point.y === 3
     * @ensures target: point.x === 1 && point.y === 1 */
    export function subject(point: Point): void { point.x = point.y = 1; }`,
    property: 'point.x === 1 && point.y === 1',
    replacement: 'point.x === 4 || point.y === 3',
    witness: { 'point.x': '4', 'point.y': '3' },
  });
});

test('a result depending only on a number survives an interface setter (#2858)', async () => {
  const source = `interface Reply {
    get length(): number;
    set length(value: number);
  }
  /** @ensures target: result === (size > 0) */
  export function measure(reply: Reply, size: number): boolean {
    reply.length = size;
    return size > 0;
  }`;
  await expectProofPair({
    source,
    name: 'measure',
    property: 'result === (size > 0)',
    replacement: 'result !== (size > 0)',
    witness: {},
  });
  const observed = await verify([save(source.replace('return size > 0', 'return reply.length > 0'))]);
  expect(messages(observed)).toContainEqual(expect.stringContaining('Expected a data field'));
  const caller = await verify([
    save(
      source +
        `
    /** @ensures true */
    export function call(size: number): boolean { return measure({length: 0}, size); }
  `,
    ),
  ]);
  expect(messages(caller)).toContainEqual(expect.stringContaining('An interface setter can change shared state'));
});

test('a chained write evaluates the right hand side once', async () => {
  const source = `type Pair = { x: bigint; y: bigint };
  /** @ensures p.x === old(p.y) + 1n && p.x === p.y && result === p.x */
  export function advance(p: Pair): bigint { return p.x = p.y = p.y + 1n; }`;
  expect(await verify([save(source)])).toEqual({ verified: ['advance'], diagnostics: [] });
});

test('a chained write keeps the outer owner across a call on the right', async () => {
  const source = `type Box = { value: bigint };
  type Parent = { child: Box; copy: bigint };
  function swap(p: Parent, next: Box): bigint { p.child = next; next.value++; return 1n; }
  /** @requires p.child !== next
   * @ensures next.value === old(next.value) + 1n
   * @ensures old(p.child).value === 1n && p.copy === 1n */
  export function update(p: Parent, next: Box): void {
    p.child.value = p.copy = swap(p, next);
  }`;
  expect(await verify([save(source)])).toEqual({ verified: ['swap', 'update'], diagnostics: [] });
});

test('a chained write cannot use an arbitrary assignment expression', async () => {
  const source = `/** @ensures true */
  export function unsupported(p: { x: bigint; y: bigint }): void { p.x = (p.y = 1n) + 2n; }`;
  expect(messages(await verify([save(source)]))).toEqual([expect.stringContaining('in a statement of its own')]);
});

test('different nested fields under the same name allow scalar writes', async () => {
  await expectProofPair({
    source: `interface Range { min: number; max: number }
interface Change { translate: number; scale: number }
/** @ensures target: Object.is(box.x.min, old(box.x.min) + delta.x.translate) */
export function subject(box: { x: Range }, delta: { x: Change }): void {
  box.x.min += delta.x.translate;
}`,
    property: 'Object.is(box.x.min, old(box.x.min) + delta.x.translate)',
    replacement: 'Object.is(box.x.min, old(box.x.min))',
    witness: { 'delta.x.translate': expect.any(String) },
  });
});

test('a helper that replaces an ancestor can invalidate different nested fields', async () => {
  const report = await verify([
    save(`type A = { x: { a: number } };
type B = { x: { b: number } };
/** @ensures true */
function replace(root: { child: A }, other: A): void { root.child = other; }
/** @ensures true */
export function subject(left: { child: A }, right: { child: B }, other: A): number {
  replace(left, other);
  return right.child.x.b;
}`),
  ]);
  expect(messages(report).join()).toContain('Declare the same fields');
});

test('a computed field read follows the current heap and checks its key', async () => {
  const source = `type Rank = { a: number; b: number };
/** @ensures target: implies(keys.length === 0, result === 0) */
export function subject(rank: Rank, keys: readonly (keyof Rank)[]): number {
 let total = 0;
 for (const key of keys) { total = rank[key]; rank.a = 0; }
 return total;
}`;
  await expectProofPair({
    source,
    property: 'implies(keys.length === 0, result === 0)',
    replacement: 'implies(keys.length === 0, result !== 0)',
    witness: { 'keys.length': '0' },
  });
  const unconstrained = source.replace('(keyof Rank)[]', 'string[]').replace('rank[key]', 'rank[key as keyof Rank]');
  expect(messages(await verify([save(unconstrained)])).join()).toContain('The value can be something other than');
});

test('a writer can change a public field of a class with a checked method', async () => {
  await expectProofPair({
    source: `export class Matrix {
      a: number = 1;
      /** @ensures one: this.a === 1 */
      identity(): void { this.a = 1; }
    }
    /** @ensures target: Object.is(matrix.a, -scale) */
    export function subject(matrix: Matrix, scale: number): void { matrix.a = -scale; }`,
    property: 'Object.is(matrix.a, -scale)',
    replacement: 'scale !== 2 || Object.is(matrix.a, scale)',
    witness: { scale: '2' },
  });
});
