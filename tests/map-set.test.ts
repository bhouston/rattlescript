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
    ['export function f(): int { const d = new Date(); return 0; }', 'new Date needs one argument'],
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

test.each([['mutable parameter', "export function f(m: Map<string, T>): boolean { return m.has('a'); }"]])(
  'a range is rejected in the type of a %s',
  async (_, code) => {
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
  },
);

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

test('a loop can prove the size of its result, but adding two keys per step can exceed the bound', async () => {
  const source = (extra: string) => `/** @ensures result.size <= words.length */
export function lengths(words: readonly string[]): Map<string, number> {
  const seen = new Map<string, number>();
  for (const word of words) { seen.set(word, word.length); ${extra} }
  return seen;
}`;
  expect(await check(source(''), 'ts')).toEqual({ verified: ['lengths'], diagnostics: [] });
  const bad = source("seen.set('', 0);");
  expect((await messages(bad, 'ts')).join()).toContain('Postcondition failed');
  const { lengths } = await import(write(bad, 'ts'));
  expect(lengths(['a']).size).toEqual(2);
}, 120_000);

test.each<[string, string, string, string, unknown[]]>([
  [
    '',
    'Map<string,bigint>',
    "const m = new Map<string,bigint>(); m.set('a', 1n); return m;",
    "result.has('a') && result.get('a') === 1n",
    [],
  ],
  ['', 'ReadonlyMap<string,boolean>', 'return new Map();', 'result.size === 0', []],
  ['', 'Set<string>', "const s = new Set<string>(); s.add('x'); return s;", "result.has('x') && result.size === 1", []],
  ['', 'ReadonlySet<number>', 'return new Set<number>();', 'result.size === 0', []],
  [
    '',
    'Map<string | null | undefined, bigint>',
    'const m = new Map<string | null | undefined, bigint>(); m.set(null, 3n); m.set(undefined, 5n); return m;',
    'result.size === 2 && result.get(null) === 3n && result.get(undefined) === 5n',
    [],
  ],
  [
    'index: {readonly keys: ReadonlySet<string | null>}',
    'boolean',
    'return index.keys.has(null);',
    'result === index.keys.has(null)',
    [{ keys: new Set([null]) }],
  ],
  ['s: Set<string>', 'Set<string>', 'return s;', 'result.size === s.size', [new Set(['a'])]],
  [
    'm: ReadonlyMap<string,boolean> | null',
    'ReadonlyMap<string,boolean> | null',
    'return m;',
    'm === null ? result === null : result !== null && result.size === m.size',
    [null],
  ],
  [
    'b: boolean',
    'ReadonlySet<string> | undefined',
    'return b ? new Set<string>() : undefined;',
    'b ? result !== undefined && result.size === 0 : result === undefined',
    [false],
  ],
  [
    'index: {readonly names: ReadonlySet<string>}, name: string',
    'boolean',
    'return index.names.has(name);',
    'result === index.names.has(name)',
    [{ names: new Set(['a']) }, 'a'],
  ],
  [
    'index: {names: Map<string,bigint>}',
    'bigint',
    "return index.names.get('x') ?? 0n;",
    "result === (index.names.get('x') ?? 0n)",
    [{ names: new Map([['x', 3n]]) }],
  ],
  [
    'index: {names: Set<string>|null}',
    'boolean',
    "return index.names !== null && index.names.has('a');",
    "result === (index.names !== null && index.names.has('a'))",
    [{ names: null }],
  ],
  [
    'list: readonly ReadonlySet<string>[]',
    'number',
    'return list.length ? list[0]!.size : 0;',
    'result >= 0',
    [[new Set(['a'])]],
  ],
  [
    'list: readonly Map<string,number>[]',
    'number',
    'return list.length ? list[0]!.size : 0;',
    'result === (list.length ? list[0]!.size : 0)',
    [[new Map([['a', 2]])]],
  ],
])(
  'checks f(%s): %s { %s }',
  async (args, type, body, claim, sample) => {
    const source = (post: string) => `/** @ensures ${post} */
export function f(${args}): ${type} { ${body} }`;
    expect(await check(source(claim), 'ts')).toEqual({ verified: ['f'], diagnostics: [] });
    const wrong = `!(${claim})`;
    expect(await messages(source(wrong), 'ts')).toEqual(['Postcondition failed']);
    const { f, fails } = await import(
      write(source(wrong) + `\nexport function fails(result: ${type}, ${args}) {return ${wrong};}`, 'ts')
    );
    expect(fails(f(...sample), ...sample)).toBe(false);
  },
  120_000,
);

test('a returned Set may alias its argument', async () => {
  const report = await check(
    `/** @ensures result.size === s.size */
export function same(s: Set<string>): Set<string> { return s; }
/** @ensures result === 0 */
export function f(): number {
  const s = new Set<string>();
  const a = same(s);
  a.add('x');
  return s.size;
}`,
    'ts',
  );
  expect(report.verified).toEqual(['same']);
  expect(report.diagnostics[0]?.message).toContain('share storage');
});

test.each([
  ['Set<string>', "s.add('x');"],
  ['Map<string, boolean>', "s.set('x', true);"],
])('finally cannot mutate a returned %s', async (type, update) => {
  const source = `/** @ensures result.size === 0 */
export function f(): ${type} {
  const s = new ${type}();
  try { return s; } finally { ${update} }
}`;
  expect((await messages(source, 'ts')).join()).toContain('A finally block cannot change a Map or Set');
  const { f } = await import(write(source, 'ts'));
  expect(f().size).toBe(1);
});

test.each(['Set<string>', 'Map<string, boolean>'])('non-null assertions on a %s must be proved', async (type) => {
  const report = await check(
    `/** @ensures result.size >= 0 */
export function f(s: ${type} | null): ${type} { return s!; }
/** @ensures result >= 0 */
export function g(o: {s: ${type} | null}): number { return o.s!.size; }`,
    'ts',
  );
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.map((d) => d.message)).toEqual([
    expect.stringContaining('can be null'),
    expect.stringContaining('can be null'),
  ]);
});

test('a collection in an array exposes only its size', async () => {
  const source = `/** @ensures result */
export function f(xs: readonly Set<string>[]): boolean { return xs[0]!.has('x'); }`;
  expect((await messages(source, 'ts')).join()).toContain('Only size can be read');
});

test.each([
  ['nullable value', "const m = new Map<string, T | null>(); m.set('a', null); m.set('a', V);"],
  ['declared local', "const m: Map<string, T> = new Map(); m.set('a', V);"],
  ['key', "const m = new Map<T, string>(); m.set(V, 'a');"],
  ['element of a Set', 'const m = new Set<T>(); m.add(V);'],
])('checks each ranged local collection store for %s', async (_, body) => {
  const source = (type: string, value: string) => `import type { FiniteNumber, int, uint8 } from '@verifyscript/core';
export function f(): void { ${body.replace(/\bT\b/, type).replace('V', value)} }`;
  for (const [type, bad] of [
    ['int', '0.5'],
    ['uint8', '256'],
    ['FiniteNumber', 'Infinity'],
  ] as const) {
    expect(await check(source(type, '1'), 'ts')).toEqual({ verified: ['f'], diagnostics: [] });
    const report = await check(source(type, bad), 'ts');
    expect(report.verified).toEqual([]);
    if (type !== 'int') expect(report.diagnostics[0]?.message).toContain(type);
  }
});

test('both collection annotations constrain writes but do not restrict lookups', async () => {
  const source = (value: string) => `import type { uint8,uint32 } from '@verifyscript/core';
 export function f():void { const m: Set<uint8> = new Set<uint32>(); m.add(${value}); m.delete(256); }`;
  expect(await check(source('1'), 'ts')).toEqual({ verified: ['f'], diagnostics: [] });
  for (const value of ['256', '-1']) expect((await check(source(value), 'ts')).verified).toEqual([]);
});

test.each([
  ['float32', '0.1'],
  ['uint32', '-1'],
])('checks a replacement of a local Map %s value', async (type, wrong) => {
  const source = (value: string) => `import type { ${type} } from '@verifyscript/core';
 export function f():number { const m = new Map<string,${type}>(); m.set('x',1); m.set('x',${value}); return m.get('x')!; }`;
  expect((await check(source('2'), 'ts')).verified).toEqual(['f']);
  const bad = await check(source(wrong), 'ts');
  expect(bad.verified).toEqual([]);
  expect(bad.diagnostics[0]?.message).toContain(type);
});

test.each(['new Set(names)', '{ const out = new Map(names.map((name, position) => [name, position])); return out; }'])(
  'infer collection built from a string array: %s',
  async (body) => {
    const code = `/** @ensures empty: names.length > 0 || result.size === 0
 * @ensures names.length === 0 || result.size > 0
 * @ensures result.size <= names.length */
export const build = (names:readonly string[]) => ${body};`;
    expect(await check(code, 'ts')).toMatchObject({ verified: ['build'], diagnostics: [] });
    for (const wrong of [code.replace('===', '!=='), code.replace('names.length > 0 || ', '')])
      expect((await check(wrong, 'ts')).diagnostics).toMatchObject([
        {
          clause: 'empty',
          message: expect.stringMatching(/^Postcondition failed/),
          counterexample: expect.any(Object),
        },
      ]);
  },
);

test('a returned set parameter has the identity of its argument', async () => {
  const code = `/** @ensures same: result === names */
export const keep = (names:ReadonlySet<string>) => names;`;
  expect(await check(code, 'ts')).toMatchObject({ verified: ['keep'], diagnostics: [] });
  expect((await check(code.replace('===', '!=='), 'ts')).diagnostics).toMatchObject([
    { clause: 'same', message: 'Postcondition failed', counterexample: expect.any(Object) },
  ]);
  const changed = code.replace('=> names;', '=> { if(names.size) return new Set<string>(); return names; };');
  expect((await check(changed, 'ts')).verified).not.toContain('keep');
});
test('a symbol sentinel can replace a string without inserting a new key', async () => {
  const code = `const MANY:unique symbol=Symbol('many');
/** @ensures empty: implies(names.length === 0, result.size === 0) */
export function byName(names: readonly string[]): Map<string, string | typeof MANY> {
  const all = new Map<string, string | typeof MANY>();
  for (const name of names) all.set(name, all.has(name) ? MANY : name);
  return all;
}`;
  expect(await check(code, 'ts')).toMatchObject({ verified: ['byName'], diagnostics: [] });
  expect((await check(code.replace('size ===', 'size !=='), 'ts')).diagnostics).toMatchObject([
    { clause: 'empty', message: expect.stringMatching(/^Postcondition failed/), counterexample: expect.any(Object) },
  ]);
  const twice = code
    .replace(
      'for (const name of names) all.set(name, all.has(name) ? MANY : name);',
      "all.set('a','a'); all.set('a', MANY);",
    )
    .replace('implies(names.length === 0, result.size === 0)', "result.size === 1 && result.has('a')");
  expect(await check(twice, 'ts')).toMatchObject({ verified: ['byName'], diagnostics: [] });
  const invalid = twice.replace("all.set('a', MANY);", "all.set('a', 3 as any);");
  expect((await check(invalid, 'ts')).diagnostics[0]?.message).toMatch(/string|symbol|any/);
  const bad = twice.replace("all.set('a', MANY);", "all.set('a', names[0]);");
  expect((await check(bad, 'ts')).diagnostics[0]?.message).toMatch(/bounds|index|length/);
});
test('a local Set accepts a fixed list, with inferred or declared element type', async () => {
  const source = (type: string, claim: string) => `/** @ensures target: ${claim} */
export function isEnd(from: string, to: string, id: string): boolean {
  const ends = new Set${type}([from, to, from]);
  return ends.size <= 2 && ends.has(id);
}`;
  for (const type of ['', '<string>']) {
    const valid = await check(source(type, 'result === (id === from || id === to)'), 'ts');
    expect(valid.diagnostics).toEqual([]);
    expect(valid.verified).toEqual(['isEnd']);
    const bad = await check(source(type, 'result === (id === from)'), 'ts');
    expect(bad.diagnostics).toMatchObject([
      {
        clause: 'target',
        line: 1,
        message: 'Postcondition failed',
        counterexample: { from: expect.any(String), to: expect.any(String), id: expect.any(String) },
      },
    ]);
  }
  expect(await messages(source('<string>', 'true').replace('[from, to, from]', '[...[from, to]]'), 'ts')).toEqual([
    'List each Set element explicitly, without holes or spreads',
  ]);
});

test('a split part can match a fixed string Set only at part boundaries', async () => {
  const source = String.raw`/** @ensures parts: result === /(^|\.)(__proto__|constructor|prototype)(\.|$)/.test(path) */
export function hasUnsafeKeySegment(path: string): boolean {
  const unsafe = new Set<string>(['__proto__', 'constructor', 'prototype']);
  return path.split('.').find(key => unsafe.has(key)) !== undefined;
}`;
  const valid = await check(source, 'ts');
  expect(valid.diagnostics).toEqual([]);
  expect(valid.verified).toEqual(['hasUnsafeKeySegment']);
  const bad = await check(source.replace('result === /', 'result !== /'), 'ts');
  expect(bad.diagnostics).toMatchObject([
    {
      clause: 'parts',
      line: 1,
      message: 'Postcondition failed',
      counterexample: { path: expect.any(String) },
    },
  ]);
  const changed = source
    .replace('@ensures', "@requires path === 'prototype'\n * @ensures")
    .replace('return path', 'unsafe.clear(); return path');
  expect((await check(changed, 'ts')).diagnostics).toMatchObject([
    { clause: 'parts', line: 2, message: 'Postcondition failed', counterexample: { path: '"prototype"' } },
  ]);
});
