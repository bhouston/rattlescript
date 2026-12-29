import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { compile, verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-map-set-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

let count = 0;
function write(source: string, extension = 'vts') {
  const file = join(dir, `collection${count++}.${extension}`);
  writeFileSync(file, source);
  return file;
}
const check = (source: string, extension = 'vts') => verify([write(source, extension)]);
const messages = async (source: string, extension = 'vts') =>
  (await check(source, extension)).diagnostics.map((d) => d.message);
const execute = (js: string) => import(/* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(js));

// SameValueZero, written independently of Map and Set.
const same = (a: number, b: number) => a === b || (a !== a && b !== b);

test('verifies the Map and Set examples and agrees with real collections in Node', async () => {
  expect(await verify(['examples/stock.js'])).toEqual({ verified: ['stockOrZero'], diagnostics: [] });
  const report = await compile(['examples/native/inventory.vts']);
  expect(report.diagnostics).toEqual([]);
  expect(report.verified.toSorted()).toEqual(['distinct', 'stock', 'stockOrZero']);
  const { distinct, stock, stockOrZero } = await execute(report.outputs[0]!.javascript);
  const counts = new Map([
    ['apple', 3],
    ['pear', 0],
  ]);
  expect(stock(counts, 'apple')).toBe(3);
  expect(stockOrZero(counts, 'pear')).toBe(0);
  expect(stockOrZero(counts, 'plum')).toBe(0);
  const pool = [0, -0, NaN, 1, -1, 0.5, Infinity, -Infinity];
  let seed = 11;
  const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648);
  for (let round = 0; round < 300; round++) {
    const xs = Array.from({ length: next() % 8 }, () => pool[next() % pool.length]!);
    const unique: number[] = [];
    for (const x of xs) if (!unique.some((u) => same(u, x))) unique.push(x);
    const result = distinct(xs);
    expect(result).toBe(unique.length);
    // The verified guarantees hold on every sampled input.
    expect(0 <= result && result <= xs.length && (xs.length === 0 || result > 0)).toBe(true);
  }
}, 120_000);

test('keys compare by SameValueZero, and size tracks distinct keys exactly', async () => {
  const report = await check(`
export function zeros(): boolean
  ensures result;
{
  const m = new Map<number, string>();
  m.set(-0, 'a');
  m.set(NaN, 'b');
  m.set(0 / 0, 'c');
  return m.has(0) && m.get(0)! === 'a' && m.get(NaN)! === 'c' && m.size === 2;
}

export function integerZeros(): boolean
  ensures result;
{
  const s = new Set<int>();
  s.add(-0);
  s.add(0);
  return s.size === 1 && s.has(0);
}

export function exactSize(k: string, j: string): int
  ensures result === (k === j ? 1 : 2);
{
  const m = new Map<string, bigint>();
  m.set(k, 1n);
  m.set(j, 2n);
  m.set(k, 3n);
  return m.size;
}

export function deletes(k: bigint, j: bigint): boolean
  ensures result;
{
  const s = new Set<bigint>();
  s.add(k);
  s.delete(j);
  s.delete(j);
  if (k === j) return s.size === 0 && !s.has(k);
  s.delete(k);
  s.clear();
  return s.size === 0;
}

export function booleans(s: ReadonlySet<boolean>): boolean
  ensures result;
{
  return s.size <= 2 && (s.size !== 2 || (s.has(true) && s.has(false)));
}

export function annotated(k: string): int
  ensures result === 1;
{
  const m: Map<string, bigint> = new Map();
  m.set(k, 1n);
  return m.size;
}

export function branches(k: string, c: boolean): bigint
  ensures c ? result === 2n : result === 0n;
{
  const m = new Map<string, bigint>();
  if (c) m.set(k, 2n);
  return m.get(k) ?? 0n;
}

export function floats(m: ReadonlyMap<string, number>, k: string): boolean
  requires m.has(k);
  ensures result;
{
  const x = m.get(k)!;
  return Object.is(x, m.get(k)!);
}

export function singles(m: ReadonlyMap<string, float32>, k: string): float32 {
  return m.get(k) ?? 0;
}

export function widened(m: ReadonlyMap<number, string>, i: int): boolean
  requires m.has(i);
  ensures result;
{
  return m.has(i) && m.get(i)! === m.get(i * 1)!;
}

export function present(m: ReadonlyMap<int, boolean>, k: int): boolean
  ensures !m.has(k) || m.size > 0;
  ensures m.size !== 0 || !result;
{
  return m.has(k) && (m.get(k) ?? false);
}

export function counts(n: int): int
  requires 0 <= n && n <= 100;
  ensures result === n;
{
  const seen = new Set<int>();
  for (let i = 0; i < n; i++)
    invariant 0 <= i && i <= n && seen.size === i;
    invariant forall(i, n, k => !seen.has(k));
  {
    seen.add(i);
  }
  return seen.size;
}

function lookup(m: ReadonlyMap<string, int>, k: string): int
  requires m.has(k);
  ensures result === m.get(k)!;
{
  return m.get(k)!;
}

export function caller(k: string, v: int): int
  ensures result === v;
{
  const m = new Map<string, int>();
  m.set(k, v);
  return lookup(m, k);
}`);
  expect(report.diagnostics).toEqual([]);
  expect(report.verified.toSorted()).toEqual([
    'annotated',
    'booleans',
    'branches',
    'caller',
    'counts',
    'deletes',
    'exactSize',
    'floats',
    'integerZeros',
    'lookup',
    'present',
    'singles',
    'widened',
    'zeros',
  ]);
  // Node agrees on the keys used above.
  const m = new Map<number, string>();
  m.set(-0, 'a');
  m.set(NaN, 'b');
  m.set(0 / 0, 'c');
  expect([m.has(0), m.get(0), m.get(NaN), m.size]).toEqual([true, 'a', 'c', 2]);
}, 120_000);

test('JavaScript can build a Set annotated with JSDoc', async () => {
  const report = await check(
    `/**
 * @param {string} k
 * @returns {int}
 * @ensures result === 1
 */
export function f(k) {
  /** @type {Set<string>} */
  const s = new Set();
  s.add(k);
  s.add(k);
  return s.size;
}`,
    'js',
  );
  expect(report).toEqual({ verified: ['f'], diagnostics: [] });
}, 60_000);

test('wrong claims about Map and Set produce counterexamples', async () => {
  const missing = await check(`
export function f(prices: ReadonlyMap<string, int>, item: string): int {
  return prices.get(item)!;
}`);
  expect(missing.diagnostics).toMatchObject([{ message: 'Map key may be missing', counterexample: {} }]);
  // Signed zeros and NaN are single keys, so a size of two is wrong.
  for (const [a, b] of [
    ['0', '-0'],
    ['NaN', 'NaN'],
    ['NaN', '0 / 0'],
  ])
    expect(
      await messages(`
export function f(): boolean
  ensures result;
{
  const s = new Set<number>();
  s.add(${a});
  s.add(${b});
  return s.size === 2;
}`),
    ).toEqual(['Postcondition failed']);
  const { f } = await execute('export function f(a, b) { const s = new Set(); s.add(a); s.add(b); return s.size; }');
  expect([f(0, -0), f(NaN, NaN), f(NaN, 0 / 0)]).toEqual([1, 1, 1]);
  // Deleting another key keeps the size.
  const deleted = await check(`
export function f(k: bigint, j: bigint): boolean
  ensures result;
{
  const s = new Set<bigint>();
  s.add(k);
  s.delete(j);
  return s.size === 0;
}`);
  expect(deleted.diagnostics).toMatchObject([{ message: 'Postcondition failed' }]);
  const { k, j } = deleted.diagnostics[0]!.counterexample!;
  expect(k).not.toBe(j);
  // Setting a present key keeps the size.
  expect(
    await messages(`
export function f(k: string): int
  ensures result === 2;
{
  const m = new Map<string, int>();
  m.set(k, 1);
  m.set(k, 2);
  return m.size;
}`),
  ).toEqual(['Postcondition failed']);
  // The fallback is used exactly when the key is missing.
  expect(
    await messages(`
export function f(m: ReadonlyMap<string, int>, k: string): int
  ensures result === 0;
{
  return m.get(k) ?? 0;
}`),
  ).toEqual(['Postcondition failed']);
  // A loop forgets the collection unless an invariant describes it.
  expect(
    await messages(`
export function f(n: int): int
  requires 0 <= n && n <= 100;
  ensures result === n;
{
  const seen = new Set<int>();
  for (let i = 0; i < n; i++)
    invariant 0 <= i && i <= n && seen.size === i;
  {
    seen.add(i);
  }
  return seen.size;
}`),
  ).toEqual(['Loop invariant not preserved']);
}, 120_000);

test('aliasing, iteration and unsupported Map and Set forms are rejected', async () => {
  const cases: [string, string][] = [
    [
      'export function f(m: ReadonlyMap<string, int>, k: string): int { return m.get(k); }',
      "Type 'undefined' is not assignable to type 'number'",
    ],
    [
      'export function f(m: ReadonlyMap<string, int>): int { let t = 0; for (const x of m) { t = t + 1; } return t; }',
      'Name the key and the value of an entry',
    ],
    [
      'export function f(s: ReadonlySet<string>): int { s.forEach((x) => x); return 0; }',
      'supports only size, has, for...of, [...set]',
    ],
    [
      'export function f(m: ReadonlyMap<string, int>): boolean { return m.values() === m.values(); }',
      'supports only size, has, get',
    ],
    [
      'export function f(m: ReadonlyMap<string, int>): int { const n = m; return n.size; }',
      'cannot be changed or aliased',
    ],
    [
      'export function f(): ReadonlyMap<string, int> { return new Map<string, int>(); }',
      'Map and Set results are unsupported',
    ],
    ["export function f(): int { const m = new Map<string, int>([['a', 1]]); return m.size; }", 'Create an empty Map'],
    ['export function f(): int { const m = new Map(); return m.size; }', 'Annotate the key and value types'],
    ['export function f(m: ReadonlyMap<{ x: int }, int>): int { return m.size; }', 'Object keys are unsupported'],
    [
      "export function f(): boolean { const s = new Set<string>(); return s.delete('a'); }",
      'Call delete only as a statement',
    ],
    [
      'export function f(): int { let m = new Map<string, int>(); m = new Map<string, int>(); return m.size; }',
      'cannot be reassigned',
    ],
    ["export function f(m: ReadonlyMap<string, int>): int { return m['size']; }", 'supports only size, has, get'],
    [
      'export function f(m: ReadonlyMap<string, int>, k: string): int { m.has(k); return 0; }',
      'supports only size, has, get',
    ],
    ['export function f(): int { const s = new Set(); return s.size; }', 'Annotate the element type'],
    ['export function f(): int { const d = new Date(); return 0; }', 'new Date is supported only with one argument'],
    ['export function f(m: globalThis.ReadonlyMap<string, int>): int { return m.size; }', 'without an alias'],
    [
      'export function f(m: ReadonlyMap<string, int>, k: string): int { return m?.get(k) ?? 0; }',
      'Expected m.get(key)',
    ],
    [
      'export function f(k: string): int { const m = new Map<string, int>(); m?.set(k, 1); return 0; }',
      'Expected m.set(key, value)',
    ],
    [
      'function g(m: ReadonlyMap<string, int>): int { return m.size; }\nexport function f(): int { return g(new Map<string, int>()); }',
      'Expected the name of a Map',
    ],
    [
      'export function f(): int { const m: Map<string, number> = new Map<string, int>(); return m.size; }',
      'Mismatched Map or Set type arguments',
    ],
  ];
  for (const [source, message] of cases) {
    const found = await messages(source);
    expect(found.join('\n'), source).toContain(message);
  }
}, 120_000);

test.each([
  ['mutable parameter', "export function f(m: Map<string, T>): boolean { return m.has('a'); }"],
  ['nullable value', "export function f(): void { const m = new Map<string, T | null>(); m.set('a', 1); }"],
  ['declared local', "export function f(): void { const m: Map<string, T> = new Map(); m.set('a', 1); }"],
  ['key', "export function f(): void { const m = new Map<T, string>(); m.set(1, 'a'); }"],
  ['element of a Set', 'export function f(): void { const m = new Set<T>(); m.add(1); }'],
])('a range is rejected in the type of a %s', async (_, code) => {
  const source = (type: string) =>
    `import type { FiniteNumber, int, uint8 } from '@verifyscript/core';\n${code.replace(/\bT\b/, type)}`;
  expect(await check(source('int'), 'ts')).toEqual({ verified: ['f'], diagnostics: [] });
  for (const [range, instead] of [
    ['uint8', 'int'],
    ['FiniteNumber', 'number'],
  ] as const) {
    const report = await check(source(range), 'ts');
    expect(report.verified).toEqual([]);
    expect(report.diagnostics[0]!.message).toContain(`cannot have the range of ${range}. Declare ${instead} `);
  }
});

test('a range is checked in the JSDoc type of a readonly Map', async () => {
  const source = `/** @param {ReadonlyMap<string, uint8>} m
 * @returns {boolean} */
export function f(m) { return m.has('a'); }`;
  expect(await messages(source, 'js')).toEqual([]);
});

test.each([
  ['ReadonlyMap<string, uint8>', "m.get('k') ?? 0", 'new Map<string, int>()', "m.set('k', V);"],
  ['ReadonlySet<uint8>', 'm.has(256) ? 256 : 0', 'new Set<int>()', 'm.add(V);'],
  ['ReadonlyMap<uint8, string>', 'm.has(256) ? 256 : 0', 'new Map<int, string>()', "m.set(V, 'v');"],
])('checks the range of every entry passed to %s', async (type, read, made, add) => {
  const source = (value: string) => `import type {uint8, int} from '@verifyscript/core';
/** @ensures result >= 0 && result <= 255 */
function read(m: ${type}): int { return ${read}; }
export function f(): int { const m = ${made}; ${add.replace('V', value)} return read(m); }`;
  expect((await check(source('255'), 'ts')).diagnostics).toEqual([]);
  const bad = await check(source('256'), 'ts');
  expect(bad.verified).not.toContain('f');
  expect(bad.diagnostics[0]?.message).toContain('Precondition failed');
});

test('checked exports reject out-of-range map and set entries', async () => {
  const file = write(
    `import type {uint8, uint32} from '@verifyscript/core';
export function has(m:ReadonlySet<uint32>, k:uint32):boolean { return m.has(k); }
export function valid(m:ReadonlyMap<string,uint8>):boolean { return m.has('k'); }`,
    'ts',
  );
  const result = await compile([file], { checkedExports: true });
  expect(result.diagnostics).toEqual([]);
  const { has, valid } = await execute(result.outputs[0]!.javascript);
  expect(has(new Set([1]), 1)).toBe(true);
  expect(valid(new Map([['k', 255]]))).toBe(true);
  expect(() => has(new Set([-1]), 1)).toThrow();
  expect(() => valid(new Map([['k', 256]]))).toThrow();
});
