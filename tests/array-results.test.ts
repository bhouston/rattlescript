import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { compile, verify } from '../packages/core/src/verify.js';
import { runCases, type Case } from './record-cases.js';

const root = mkdtempSync(join(tmpdir(), 'verifyscript-array-results-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let count = 0;
function save(source: string, ext = 'ts') {
  const file = join(root, `m${count++}.${ext}`);
  writeFileSync(file, source);
  return file;
}

const types = `interface Item { readonly id: number; readonly price: number }
interface Page<T> { readonly rows: readonly T[]; readonly total: number }
interface Items { readonly rows: readonly Item[]; readonly total: number }
interface Two { readonly a: readonly number[]; readonly b: readonly number[] }
interface Changed { a: number[]; b: number[] }
interface Deep { readonly k: number; readonly two: Two }
interface Some { readonly xs?: readonly number[]; readonly ys: readonly number[] | null }
`;
const head = `import { decreases, ensures, forall, invariant, requires } from '@verifyscript/core';
${types}export function page(rows: readonly Item[], size: number): Page<Item> { requires(Number.isSafeInteger(size) && size >= 0); ensures((r: Page<Item>) => r.rows.length <= size && r.total === rows.length && forall(0, r.rows.length, (i) => i < rows.length && r.rows[i] === rows[i])); return { rows: rows.slice(0, size), total: rows.length }; }
export function two(a: readonly number[], b: readonly number[]): Two { ensures((r: Two) => r.a.length === a.length && r.b.length === b.length); return { a, b }; }
export function copies(xs: readonly number[]): Changed { ensures((r: Changed) => r.a.length === xs.length && r.b.length === 0); return { a: xs.slice(), b: [] }; }
export function size(two: Two): number { ensures((r: number) => r === two.a.length + two.b.length); return two.a.length + two.b.length; }
export function first(xs: readonly number[]): readonly number[] { ensures((r: readonly number[]) => xs.length > 0 && r.length === 1); if (xs.length === 0) throw new Error('empty'); return [xs[0]!]; }
export function half(x: number): number { requires(x > 0); ensures((r: number) => r > 0); return x; }
`;
const rows = 'rows: readonly Item[]';
const xs = 'xs: readonly number[]';
const three = '[[{ id: 1, price: 1 }, { id: 2, price: 5 }, { id: 3, price: 1 }], 2]';
const paged = { params: `${rows}, size: number`, requires: 'Number.isSafeInteger(size) && size >= 0' };
const cut = 'return { rows: rows.slice(0, size), total: rows.length };';

const made: Case[] = [
  {
    name: 'rightDirect',
    params: xs,
    result: 'number',
    ensures: 'r === xs.length',
    body: 'return two(xs, xs).a.length;',
  },
  {
    name: 'wrongDirect',
    params: xs,
    result: 'number',
    ensures: 'r > 0',
    body: 'return two(xs, xs).a.length;',
    breaks: '[[]]',
  },
  {
    ...paged,
    name: 'right1',
    result: '{ readonly rows: readonly Item[]; readonly total: number }',
    ensures:
      'r.rows.length <= size && r.total === rows.length && forall(0, r.rows.length, (i) => Object.is(r.rows[i]!.id, rows[i]!.id))',
    body: cut,
  },
  { ...paged, name: 'wrong1', result: 'Items', ensures: 'r.rows.length === rows.length', body: cut, breaks: three },
  { ...paged, name: 'wrong2', result: 'Page<Item>', ensures: 'r.rows.length === r.total', body: cut, breaks: three },
  { ...paged, name: 'wrong3', result: 'Page<Item>', ensures: 'false && r.rows.length >= 0', body: cut, breaks: three },
  {
    name: 'right2',
    params: xs,
    result: 'Page<number>',
    ensures: 'forall(0, xs.length, (i) => Object.is(r.rows[i], xs[i]))',
    body: 'return { rows: xs, total: 0 };',
  },
  // NaN is not equal to itself.
  {
    name: 'wrong4',
    params: xs,
    result: 'Page<number>',
    ensures: 'forall(0, xs.length, (i) => r.rows[i] === xs[i])',
    body: 'return { rows: xs, total: 0 };',
    breaks: '[[NaN]]',
  },
  // Each array has a length of its own.
  {
    name: 'wrong5',
    params: `${xs}, c: boolean`,
    result: 'Two',
    ensures: 'r.a.length === r.b.length',
    body: 'return c ? { b: [], a: xs } : { a: [1], b: xs };',
    breaks: '[[1], true]',
  },
  {
    name: 'right3',
    params: `${xs}, c: boolean`,
    result: 'Two',
    ensures: 'c ? r.b.length === 0 && r.a.length === xs.length : r.a[0] === 1 && r.b.length === xs.length',
    body: 'return c ? { b: [], a: xs } : { a: [1], b: xs };',
  },
  {
    name: 'right4',
    params: xs,
    result: 'Two',
    ensures: 'r.a.every((x) => x > 0) && r.b.length === xs.length + 1',
    body: 'return { a: xs.filter((x) => x > 0), b: [...xs, 1] };',
  },
  {
    name: 'right5',
    params: rows,
    result: 'Page<Item>',
    ensures: 'r.rows.length === rows.length + 1 && r.rows[rows.length]!.price === 0',
    body: 'return { rows: [...rows, { id: 9, price: 0 }], total: 1 };',
  },
  // The function made the array, and nothing changes it later.
  {
    name: 'right6',
    params: xs,
    result: 'Changed',
    ensures: 'r.a.length === xs.length && r.b.length === xs.length',
    body: 'const out: number[] = []; for (let i = 0; i < xs.length; i++) { invariant(0 <= i && i <= xs.length && out.length === i); out.push(xs[i]!); } return { a: out, b: out };',
  },
  {
    name: 'wrong6',
    params: xs,
    result: 'Changed',
    ensures: 'r.a.length === 0',
    body: 'const out: number[] = []; for (let i = 0; i < xs.length; i++) { invariant(0 <= i && i <= xs.length && out.length === i); out.push(xs[i]!); } return { a: out, b: [] };',
    breaks: '[[1]]',
  },
  {
    name: 'right7',
    params: `${xs}, c: boolean`,
    result: 'Some',
    ensures: 'c === (r.xs !== undefined) && (r.ys === null) === c && (r.xs === undefined || r.xs.length === xs.length)',
    body: 'return c ? { xs, ys: null } : { ys: xs };',
  },
  {
    name: 'wrong7',
    params: `${xs}, c: boolean`,
    result: 'Some',
    ensures: 'r.xs !== undefined',
    body: 'return { xs: c ? xs : undefined, ys: xs };',
    breaks: '[[1], false]',
  },
  // The function is its own induction hypothesis.
  {
    name: 'right8',
    params: `${xs}, n: bigint`,
    result: 'Two',
    requires: 'n >= 0n',
    ensures: 'BigInt(r.a.length) === n && r.b.length === xs.length',
    body: 'decreases(n); if (n === 0n) return { a: [], b: xs }; const p = right8(xs, n - 1n); return { a: [...p.a, 1], b: p.b };',
  },
  {
    name: 'wrong8',
    params: `${xs}, n: bigint`,
    result: 'Two',
    requires: 'n >= 0n',
    ensures: 'BigInt(r.a.length) === n + 1n && r.b.length === xs.length',
    body: 'decreases(n); if (n === 0n) return { a: [], b: xs }; const p = wrong8(xs, n - 1n); return { a: [...p.a, 1], b: p.b };',
    breaks: '[[1], 1n]',
  },
  // A parameter with arrays that the contract does not read.
  { name: 'right9', params: 'p: Items', result: 'Items', ensures: 'Object.is(r.total, p.total)', body: 'return p;' },
];

const called: Case[] = [
  {
    name: 'right1',
    params: rows,
    result: 'number',
    ensures: 'r <= 10',
    body: 'const p = page(rows, 10); return p.rows.length;',
  },
  {
    name: 'wrong1',
    params: rows,
    result: 'number',
    ensures: 'r === rows.length',
    body: 'const p = page(rows, 1); return p.rows.length;',
    breaks: '[[{ id: 1, price: 1 }, { id: 2, price: 1 }]]',
  },
  {
    name: 'right2',
    params: rows,
    result: 'boolean',
    ensures: 'r',
    body: 'const { rows: few, total } = page(rows, 1); return few.length === 0 || few[0] === rows[0];',
  },
  {
    name: 'right3',
    params: `${xs}, ys: readonly number[]`,
    result: 'number',
    ensures: 'r === xs.length + ys.length',
    body: 'const p = two(xs, ys); return size(p);',
  },
  {
    name: 'wrong2',
    params: `${xs}, ys: readonly number[]`,
    result: 'boolean',
    ensures: 'r',
    body: 'const p = two(xs, ys); return p.a.length === p.b.length;',
    breaks: '[[1], []]',
  },
  {
    name: 'right4',
    params: xs,
    result: 'Deep',
    ensures: 'r.two.a.length === xs.length && r.two.b.length === xs.length',
    body: 'const p = two(xs, xs); return { k: 1, two: p };',
  },
  {
    name: 'right5',
    params: xs,
    result: 'Changed',
    ensures: 'r.a.length === xs.length',
    body: 'const p = copies(xs); return { a: p.a, b: p.b };',
  },
  { name: 'right6', params: xs, result: 'Changed', ensures: 'r.b.length === 0', body: 'return copies(xs);' },
  {
    name: 'wrong3',
    params: xs,
    result: 'Two',
    ensures: 'r.b.length === r.a.length',
    body: 'return copies(xs);',
    breaks: '[[1]]',
  },
];

test('a function returns an object with arrays', () => runCases(head, made), 180_000);
test('a caller reads and passes on the arrays of a result', () => runCases(head, called), 180_000);

const refused: [params: string, result: string, body: string, message: string][] = [
  // A caller could change the array of this one.
  ['xs: number[]', 'Changed', 'return { a: xs.map((x) => x), b: xs };', 'copy it, as in [...xs]'],
  ['p: Changed', 'Changed', 'return p;', 'Return a new object that holds a copy, such as p.a.slice()'],
  [xs, 'number', 'const p = copies(xs); p.a.push(1); return p.a.length;', 'push is supported only on a local array'],
  [
    xs,
    'number',
    'const p = copies(xs); const a = p.a; a.push(1); return 1;',
    'Only an array literal or a copy such as xs.slice()',
  ],
  // The result could hold the array that changes.
  [
    xs,
    'number',
    'const out: number[] = [1]; const p = two(out, xs); out.push(2); return p.a.length;',
    'A mutable local array cannot be passed to a function that returns an array',
  ],
  [
    rows,
    'number',
    'const out: Item[] = [{ id: 1, price: 1 }]; const p = page(out, 5); out.push({ id: 2, price: 1 }); return p.rows.length;',
    'A mutable local array cannot be passed to a function that returns an array',
  ],
  [
    xs,
    'Two',
    'const out: number[] = [1]; try { return { a: out, b: xs }; } finally { out.push(2); }',
    'A finally block cannot write to an array',
  ],
  // The call on the left runs first, so it cannot rely on what the other one shows.
  [
    xs,
    'Page<number>',
    'return { total: half(xs.length), rows: first(xs) };',
    'JavaScript evaluates what is to the left of first(xs) first',
  ],
  [
    xs,
    'number',
    'return half(xs.length) + two(xs, xs).a.length;',
    'JavaScript evaluates what is to the left of two(xs, xs) first',
  ],
  [xs, 'Two', 'const p: Two = { a: xs, b: xs }; return p;', 'Give a parameter, the result of a function or an object'],
  [xs, 'Two | null', 'return { a: xs, b: xs };', 'An array in a field can be read only in'],
  [xs, 'Two | undefined', 'return { a: xs, b: xs };', 'The arrays in this result cannot be read'],
  [
    xs,
    '{ readonly a: readonly (readonly number[])[] }',
    'return { a: [xs] };',
    'An array in a field needs elements that are',
  ],
];
test.each(refused)('%s: %s is rejected: %s', async (params, result, body, message) => {
  // Only a contract that reads an array gives the callers the arrays.
  const claim =
    result === 'number'
      ? 'true'
      : result.includes('|')
        ? 'r === null || r === undefined || r.a.length >= 0'
        : /Page/.test(result)
          ? 'r.rows.length >= 0'
          : 'r.a.length >= 0';
  const { verified, diagnostics } = await verify([
    save(`${head}export function f(${params}): ${result} { ensures((r: ${result}) => ${claim}); ${body} }`),
  ]);
  expect(verified).not.toContain('f');
  expect(diagnostics.map((d) => d.message).join('\n')).toContain(message);
});

test('a result that can be an element of an array has no arrays to read', async () => {
  const { verified, diagnostics } = await verify([
    save(
      `${head}export function f(ps: readonly Items[]): Items { requires(ps.length > 0); ensures((r: Items) => r.rows.length >= 0); return ps[0]!; }`,
    ),
  ]);
  expect(verified).not.toContain('f');
  expect(diagnostics[0]!.message).toContain('The arrays in this result cannot be read');
});

test('a pattern gives an array of an object a second name', async () => {
  const { verified } = await verify([
    save(
      `${head}export function f(p: Two): number { ensures((r: number) => r === p.a.length); const { a } = p; const b = a; return b.length; }`,
    ),
  ]);
  expect(verified).toContain('f');
});

test('an element of an array keeps its identity', async () => {
  const { verified } = await verify([
    save(
      `${head}export function f(ps: readonly Items[]): Items { requires(ps.length > 0); ensures((r: Items) => r === ps[0]); const p = ps[0]!; return p; }`,
    ),
  ]);
  expect(verified).toContain('f');
});

test('--checked-exports checks the arrays of a result', async () => {
  const { outputs, diagnostics } = await compile(
    [
      save(`${types}
/** @ensures result.a.length === xs.length */
export function f(xs: readonly number[]): Two { return { a: xs, b: [] }; }
/** @ensures result.rows.length === rows.length */
export function g(rows: readonly Item[]): Page<Item> { return { rows, total: rows.length }; }`),
    ],
    { checkedExports: true },
  );
  expect(diagnostics).toEqual([]);
  const { javascript } = outputs[0]!;
  const load = (code: string) => import('data:text/javascript,' + encodeURIComponent(code));
  const { f, g } = await load(javascript);
  expect(f([1, NaN, -0])).toEqual({ a: [1, NaN, -0], b: [] });
  expect(g([{ id: 1, price: 2 }]).total).toBe(1);
  // A body that breaks its types.
  const broken = await load(
    javascript.replace('b: []', "b: ['1']").replace('total: rows.length', 'total: 1, rows: [{}]'),
  );
  expect(() => broken.f([1])).toThrow('invalid result.b');
  expect(() => broken.g([{ id: 1, price: 2 }])).toThrow('invalid result.rows');
});

test('JavaScript with an inline @returns type verifies with --isolated', async () => {
  const source = (post: string) => `/** @typedef {{ id: number }} Item */
/**
 * @param {readonly Item[]} rows
 * @param {number} size
 * @returns {{ rows: Item[], total: number }}
 * @requires Number.isSafeInteger(size) && size >= 0
 * @ensures ${post}
 */
export function page(rows, size) { return { rows: rows.slice(0, size), total: rows.length }; }`;
  const right = 'result.rows.length <= size && result.total === rows.length';
  const good = await verify([save(source(right), 'js')], { isolated: true });
  expect(good.diagnostics).toEqual([]);
  expect(good.verified).toEqual(['page']);
  const bad = await verify([save(source('result.rows.length === rows.length'), 'js')], { isolated: true });
  expect(bad.verified).toEqual([]);
  expect(bad.diagnostics[0]).toHaveProperty('counterexample');
});

const orders = `interface Order { readonly id: number; readonly items: readonly number[] }
interface MOrder { id: number; items: number[] }
/** @ensures Object.is(result.id, id) */
export function make(id: number): Order { return { id, items: [] }; }
/** @ensures Object.is(result.id, id) && result.items.length === 1 */
export function one(id: number): Order { return { id, items: [id] }; }
`;
const functions = async (code: string, ext?: string, options = {}) => {
  const { verified, diagnostics } = await verify([save(code, ext)], options);
  return { verified, messages: diagnostics.map((d) => d.message).join('\n') };
};

// Such a result is like an element of an array.
test('a result whose contract reads no array can be used like any other object', async () => {
  const { verified, messages } = await functions(`${orders}
/** @ensures orders.length > 0 || Object.is(result.id, id) */
export function firstOr(orders: readonly Order[], id: number): Order { return orders.length > 0 ? orders[0] : make(id); }
/** @ensures Object.is(result.id, id) */
export function named(id: number): Order { const r: Order = { id, items: [] }; return r; }
/** @ensures result === 2 */
export function pair(id: number): number { const p = make(id); const all = [p, p]; return all.length; }
/** @ensures Object.is(result.id, o.id) */
export function same(o: MOrder): MOrder { return o; }
/** @ensures Object.is(result.id, id) */
export function rename(o: MOrder, id: number): MOrder { return { id, items: o.items }; }
/** @ensures b || result === undefined */
export function maybe(id: number, b: boolean): Order | undefined { if (!b) return undefined; return make(id); }
/** @ensures Object.is(result, id) */
export function later(id: number): number { let o: Order | null = null; o = make(id); return o.id; }
/** @ensures result >= 0 || result !== result */
export function best(orders: readonly Order[]): number { let b = make(0); for (const o of orders) if (o.id > b.id) b = o; return b.id * b.id; }`);
  expect(messages).toBe('');
  expect(verified).toEqual(
    expect.arrayContaining(['firstOr', 'named', 'pair', 'same', 'rename', 'maybe', 'later', 'best']),
  );
}, 60_000);

test('a function that reads no array of its result can return one from a function that does', async () => {
  const { verified, messages } = await functions(`${orders}
/** @ensures Object.is(result.id, id) */
export function pass(id: number): Order { return one(id); }
/** @ensures orders.length > 0 || Object.is(result.id, id) */
export function firstOr(orders: readonly Order[], id: number): Order { return orders.length > 0 ? orders[0]! : one(id); }
/** @ensures result === 2 */
export function pair(id: number): number { const p = one(id); const all = [p, p]; return all.length; }
/** @ensures orders.length === 0 || result !== orders[0] */
export function wrong1(orders: readonly Order[], id: number): Order { return orders.length > 0 ? orders[0]! : one(id); }
/** @ensures Object.is(result.id, id) */
export function wrong2(orders: readonly Order[], id: number): Order { return orders.length > 0 ? orders[0]! : one(id); }
/** @ensures result.items.length === 1 */
export function wrong3(id: number): Order { return make(id); }
/** @ensures result === 1 */
export function wrong4(id: number): number { const p = one(id); const all = [p, p]; return all[0]!.items.length; }`);
  expect(verified.toSorted()).toEqual(['firstOr', 'make', 'one', 'pair', 'pass']);
  expect(messages).toContain('Add a claim to it, such as @ensures result.items.length >= 0');
  expect(messages).toContain('Of an array inside an element, only the length can be read');
}, 60_000);

test('the contracts of functions that call each other decide on their own', async () => {
  const { verified } = await functions(`${orders}
/** @requires n >= 0n
 * @decreases n
 * @ensures result.items.length === 0 */
export function reads(n: bigint): Order { if (n === 0n) return { id: 0, items: [] }; const p = reads(n - 1n); return { id: 1, items: p.items }; }
/** @requires n >= 0n
 * @decreases n
 * @ensures result.id === 0 || result.id === 1 */
export function either(n: bigint): Order { return n === 0n ? reads(0n) : either(n - 1n); }
/** @requires n >= 0n
 * @decreases n
 * @ensures result.items.length === 0 */
export function wrong(n: bigint): Order { return n === 0n ? { id: 0, items: [1] } : wrong(n - 1n); }`);
  expect(verified).toContain('reads');
  expect(verified).not.toContain('wrong');
}, 60_000);

test.each([
  ['return p.items.length;', 'result.items.length >= 0'],
  ['const { items } = p; return items.length;', 'result.items.length >= 0'],
  ['let n = 0; for (const x of p.items) n = 1; return n;', 'result.items.length >= 0'],
  ['const all = [...p.items]; return all.length;', 'result.items.length >= 0'],
  ['const all = p.items.map((x) => x); return all.length;', 'result.items.length >= 0'],
  ['return count(p);', 'result.items.length >= 0'],
  ['return p.more ? p.more.length : 0;', 'result.more == null || result.more.length >= 0'],
  ['return p.in.deep.length;', 'result.in.deep.length >= 0'],
])(
  'a caller that needs a claim gets one that helps: %s',
  async (body, claim) => {
    const code = (post: string) => `
interface Big { readonly id: number; readonly items: readonly number[]; readonly more?: readonly number[]; readonly in: { readonly deep: readonly number[] } }
/** @ensures ${post} */
export function big(id: number): Big { return { id, items: [], in: { deep: [id] } }; }
/** @ensures result === b.items.length */
export function count(b: Big): number { return b.items.length; }
/** @ensures result >= 0 */
export function f(id: number): number { const p = big(id); ${body} }`;
    const without = await functions(code('Object.is(result.id, id)'));
    expect(without.verified).not.toContain('f');
    expect(without.messages).toContain(`Add a claim to it, such as @ensures ${claim}`);
    const { verified, messages } = await functions(code(claim));
    expect(messages).toBe('');
    expect(verified).toContain('f');
  },
  60_000,
);

test('the fields of a parameter with a mutable array need a new object', async () => {
  const { messages } = await functions(
    `${orders}/** @ensures result.items.length === o.items.length */ export function f(o: MOrder): MOrder { return o; }`,
  );
  expect(messages).toContain('Return a new object that holds a copy, such as o.items.slice()');
});

test('JavaScript functions with scalar parameters return an object with an array', async () => {
  const code = (post: string) => `
/**
 * @param {number} id
 * @returns {{ id: number, items: number[] }}
 * @ensures ${post}
 */
export function make(id) { return { id, items: [id] }; }
/**
 * @param {number} id
 * @returns {number}
 * @ensures result === 1
 */
export function f(id) { const p = make(id); return p.items.length; }`;
  for (const isolated of [true, false]) {
    const good = await functions(code('Object.is(result.id, id) && result.items.length === 1'), 'js', { isolated });
    expect(good).toEqual({ verified: ['make', 'f'], messages: '' });
    const bad = await functions(code('result.id === id && result.items.length === 1'), 'js', { isolated });
    expect(bad.verified).not.toContain('make');
    expect(bad.messages).toContain('Postcondition failed');
    const none = await functions(code('Object.is(result.id, id)'), 'js', { isolated });
    expect(none.messages).toContain(
      isolated
        ? 'unless the contract reads an array in it, such as result.rows.length'
        : 'Add a claim to it, such as @ensures result.items.length >= 0',
    );
    expect(none.verified).not.toContain('f');
  }
}, 60_000);

test('a claim about an array of a result does not change what a caller must know of elements', async () => {
  const code = (body: string, post = 'result === orders.length + 1') => `
interface Pg { readonly id: number; readonly rows: readonly number[] }
/** @ensures result.rows.length === rows.length */
export function mk(id: number, rows: readonly number[]): Pg { return { id, rows }; }
/** @ensures ${post} */
export function count(orders: readonly Pg[], rows: readonly number[]): number { const q = mk(1, rows); ${body} }`;
  const all = 'const all = [...orders, q]; return all.length;';
  expect(await functions(code(all))).toEqual({ verified: ['mk', 'count'], messages: '' });
  const wrong = await functions(code(all, 'result === orders.length'));
  expect(wrong.verified).toEqual(['mk']);
  expect(wrong.messages).toContain('Postcondition failed');
  // The length of an array in an element still counts, and it is not the length in the result.
  const read = 'return orders.length > 0 ? orders[0].rows.length + 0 * q.rows.length : 0;';
  expect(await functions(code(read, 'result === (orders.length > 0 ? orders[0].rows.length : 0)'))).toEqual({
    verified: ['mk', 'count'],
    messages: '',
  });
  const mixed = await functions(code(read, 'orders.length === 0 || result === rows.length'));
  expect(mixed.verified).toEqual(['mk']);
  expect(mixed.messages).toContain('Postcondition failed');
}, 60_000);

test.each([
  ['readonly rows: readonly number[]', 'result.rows.length >= 0'],
  ['readonly rows?: readonly number[]', 'result.rows == null || result.rows.length >= 0'],
])('a result type written in place asks for a claim that helps: %s', async (field, claim) => {
  const code = (post: string) =>
    `/** @ensures ${post} */ export function inline(id: number): { readonly id: number; ${field} } { return { id, rows: [] }; }`;
  const none = await functions(code('Object.is(result.id, id)'));
  expect(none.verified).toEqual([]);
  expect(none.messages).toContain(`only if the contract reads one. Add a claim, such as @ensures ${claim}`);
  expect(await functions(code(claim))).toEqual({ verified: ['inline'], messages: '' });
});

test('float64 mode refuses a result with an array, also in isolated mode', async () => {
  const code = `
/**
 * @param {number} a
 * @returns {{ id: number, xs: number[] }}
 * @ensures result.xs.length === 1
 */
export function ob(a) { return { id: a, xs: [a] }; }`;
  for (const isolated of [true, false]) {
    const { verified, messages } = await functions(code, 'js', { isolated, numericMode: 'float64' });
    expect(verified).toEqual([]);
    expect(messages).toContain('Array results are unsupported in float64 mode');
  }
});

test('a result type with only arrays needs no claim', async () => {
  const code = (post: string) => `
interface Two { readonly a: readonly number[]; readonly b: readonly number[] }
export function split(xs: readonly number[]): Two { return { a: xs.filter((x) => x > 0), b: [] }; }
/** @ensures ${post} */
export function f(xs: readonly number[]): number { const { a, b } = split(xs); return a.length + b.length; }`;
  expect(await functions(code('result >= 0'))).toEqual({ verified: ['split', 'f'], messages: '' });
  const wrong = await functions(code('result < xs.length'));
  expect(wrong.verified).toEqual(['split']);
  expect(wrong.messages).toContain('Postcondition failed');
});

test('an object with only arrays needs no claim, also inside another object', async () => {
  const code = (post: string) => `
interface Nested { readonly in: { readonly xs: readonly number[] } }
/** @ensures true */
export function nest(xs: readonly number[]): Nested { return { in: { xs } }; }
/** @ensures ${post} */
export function f(xs: readonly number[]): number { const n = nest(xs); return n.in.xs.length; }`;
  expect(await functions(code('result >= 0'))).toEqual({ verified: ['nest', 'f'], messages: '' });
  const wrong = await functions(code('result === 0'));
  expect(wrong.verified).toEqual(['nest']);
  expect(wrong.messages).toContain('Postcondition failed');
});

const pages = `
interface Pg { readonly id: number; readonly rows: readonly number[] }
/** @ensures result.rows.length === rows.length */
export function mk(id: number, rows: readonly number[]): Pg { return { id, rows }; }
/** @ensures Object.is(result.id, id) */
export function old(id: number, rows: readonly number[]): Pg { return { id, rows }; }
`;
test.each([
  ['const q = mk(1, rows);', 'q', 'rows.length'],
  ['', '{ id: 1, rows }', 'rows.length'],
  ['', '{ id: 1, rows: [] }', '0'],
  ['const q = mk(1, rows);', '{ id: 1, rows: q.rows }', 'rows.length'],
])(
  'a new element has the length of its array: %s [...ps, %s]',
  async (made, element, length) => {
    const code = (at: string, post: string) => `${pages}/** @requires ps.length > 0
 * @ensures ${post} */
export function f(ps: readonly Pg[], rows: readonly number[]): number { ${made} const all = [...ps, ${element}]; return all[${at}].rows.length; }`;
    const own = `result === ${length}`;
    expect(await functions(code('ps.length', own))).toEqual({ verified: ['mk', 'old', 'f'], messages: '' });
    expect(await functions(code('0', 'result === ps[0].rows.length'))).toEqual({
      verified: ['mk', 'old', 'f'],
      messages: '',
    });
    for (const [at, post] of [
      ['0', own],
      ['ps.length', 'result === ps[0].rows.length'],
    ]) {
      const { verified, messages } = await functions(code(at!, post!));
      expect(verified).toEqual(['mk', 'old']);
      expect(messages).toContain('Postcondition failed');
    }
  },
  60_000,
);

test.each([
  ['const q = old(1, rows); const all = [...ps, q];', 'Add a claim to it, such as @ensures result.rows.length >= 0'],
  ['const all = [...ps, p];', 'Read it first, as in const size = p.rows.length'],
  ['const m = [1]; const all = [...ps, { id: 1, rows: m }]; m.push(2);', 'cannot hold a mutable local array'],
])('a new element without a known length: %s', async (body, message) => {
  const { verified, messages } = await functions(
    `${pages}/** @ensures result === 1 */\nexport function f(ps: readonly Pg[], rows: readonly number[], p: Pg): number { ${body} return all[ps.length].rows.length; }`,
  );
  expect(verified).toEqual(['mk', 'old']);
  expect(messages).toContain(message);
});

test('float64 mode refuses an array in a result before it asks for a claim', async () => {
  const code = `
/**
 * @param {number} a
 * @returns {{ id: number, xs: number[] }}
 * @ensures Object.is(result.id, a)
 */
export function ob(a) { return { id: a, xs: [a] }; }`;
  for (const isolated of [true, false]) {
    const { messages } = await functions(code, 'js', { isolated, numericMode: 'float64' });
    expect(messages).toBe('Array results are unsupported in float64 mode');
  }
  const { messages } = await functions(code, 'js', { isolated: true });
  expect(messages).toContain('unless the contract reads an array in it');
});

test('the elements of a parameter can have only arrays', async () => {
  const code = (post: string, body: string, result = 'number') => `
interface O { readonly rows: readonly number[] }
/** @ensures result === ps.length */
export function count(ps: readonly O[]): number { return ps.length; }
/** @requires ps.length === 2
 * @ensures ${post} */
export function f(ps: readonly O[], o: O): ${result} { ${body} }`;
  for (const [body, right, wrong, result] of [
    ['const all = [...ps, o]; return count(all);', 'result === 3', 'result === 2'],
    ['return ps[1];', 'result === ps[1]', 'result === ps[0]', 'O'],
    ['return [ps[1], ...ps];', 'result.length === 3 && result[0] === ps[1]', 'result[0] === ps[0]', 'readonly O[]'],
    ['return ps[0] === ps[1];', 'result === (ps[0] === ps[1])', 'result', 'boolean'],
  ] as const) {
    expect(await functions(code(right, body, result))).toEqual({ verified: ['count', 'f'], messages: '' });
    const { verified, messages } = await functions(code(wrong, body, result));
    expect(verified).toEqual(['count']);
    expect(messages).toContain('Postcondition failed');
  }
  const { messages } = await functions(code('result >= 0', 'const all = [o, ...ps]; return all[0].rows.length;'));
  expect(messages).toContain('a new array that starts with a spread of one');
}, 60_000);

test('integers given where any number fits stay the same array', async () => {
  const code = (ensures: string, body: string) => `import type { int } from '@verifyscript/core';
/** @ensures result === zs */
function id(zs: readonly number[]): readonly number[] { return zs; }
/** @ensures ${ensures} */
export function f(xs: readonly int[], ys: readonly int[], a: boolean): readonly number[] { ${body} }`;
  for (const [body, right, wrong] of [
    ['return xs;', 'result === xs', 'result !== xs'],
    ['return id(xs);', 'result === xs', 'result === ys'],
    ['const zs: readonly number[] = xs; return zs;', 'result === xs', 'result === ys'],
    ['return a ? xs : ys;', 'result === xs || result === ys', 'result === xs'],
    ['return xs.map((x) => x);', 'result.length === xs.length', 'result === xs'],
  ] as const) {
    expect(await functions(code(right, body)), body).toEqual({ verified: ['id', 'f'], messages: '' });
    const { verified, messages } = await functions(code(wrong, body));
    expect(verified, body).toEqual(['id']);
    expect(messages, body).toContain('Postcondition failed');
  }
}, 60_000);
