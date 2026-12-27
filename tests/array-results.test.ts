import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { compile, verify } from '../packages/core/src/verify.js';
import { runCases, type Case } from './record-cases.js';

const root = mkdtempSync(join(tmpdir(), 'rattlescript-array-results-'));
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
const head = `import { decreases, ensures, forall, invariant, requires } from '@rattlescript/core';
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
    ...paged,
    name: 'right1',
    result: '{ readonly rows: readonly Item[]; readonly total: number }',
    ensures:
      'r.rows.length <= size && r.total === rows.length && forall(0, r.rows.length, (i) => Object.is(r.rows[i]!.id, rows[i]!.id))',
    body: cut,
  },
  { ...paged, name: 'wrong1', result: 'Items', ensures: 'r.rows.length === rows.length', body: cut, breaks: three },
  { ...paged, name: 'wrong2', result: 'Page<Item>', ensures: 'r.rows.length === r.total', body: cut, breaks: three },
  { ...paged, name: 'wrong3', result: 'Page<Item>', ensures: 'false', body: cut, breaks: three },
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
  ['p: Changed', 'Changed', 'return p;', 'A caller can change the array in a'],
  [xs, 'number', 'const p = copies(xs); p.a.push(1); return p.a.length;', 'push is supported only on a local array'],
  [
    xs,
    'number',
    'const p = copies(xs); const a = p.a; a.push(1); return 1;',
    'Only an array literal assigned to a local',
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
  [xs, 'number', 'return two(xs, xs).a.length;', 'Bind a call that returns an object directly to a const'],
  [xs, 'Two', 'const p: Two = { a: xs, b: xs }; return p;', 'An array in a field can be read only in'],
  [xs, 'Two | null', 'return { a: xs, b: xs };', 'An array in a field can be read only in'],
  [xs, 'Two | undefined', 'return { a: xs, b: xs };', 'An array in a field can be read only in'],
  [
    xs,
    '{ readonly a: readonly (readonly number[])[] }',
    'return { a: [xs] };',
    'An array in a field needs elements that are',
  ],
];
test.each(refused)('%s: %s is rejected: %s', async (params, result, body, message) => {
  const { verified, diagnostics } = await verify([
    save(`${head}export function f(${params}): ${result} { ensures((r: ${result}) => true); ${body} }`),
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
