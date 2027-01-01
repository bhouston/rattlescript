import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { afterAll, expect, test } from 'vitest';
import { compile, verify } from '../packages/core/src/verify.js';

const root = mkdtempSync(join(tmpdir(), 'verifyscript-nullable-collections-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let count = 0;
function save(source: string, extension = '.ts') {
  const file = join(root, `m${count++}${extension}`);
  writeFileSync(file, source);
  return file;
}

const callees = `/** @ensures result === (s == null ? -1 : s.size) */
export function sizeS(s?: ReadonlySet<bigint> | null): number { return s ? s.size : -1; }
/** @ensures result === (m == null ? -1 : m.size) */
export function sizeM(m?: ReadonlyMap<string, bigint> | null): number { return m ? m.size : -1; }
/** @ensures result === m.size */
export function full(m: ReadonlyMap<string, bigint>): number { return m.size; }
/** @ensures result === (s != null && s.has(x)) */
export function hasT<T>(s: ReadonlySet<T> | null, x: T): boolean { return s?.has(x) ?? false; }
/** @requires s === null || s.size > 0 */
export function filled(s: ReadonlySet<bigint> | null): number { return 0; }
`;
const one = async (param: string, result: string, body: string, post = 'true', async = false) => {
  const type = async ? `Promise<${result}>` : result;
  const file = save(
    `${callees}/** @ensures ${post} */\nexport ${async ? 'async ' : ''}function f(${param}): ${type} { ${body} }`,
  );
  const { verified, diagnostics } = await verify([file]);
  return { ok: verified.includes('f'), messages: diagnostics.map((d) => d.message) };
};
const S = 's?: ReadonlySet<bigint> | null';
const M = 'm?: ReadonlyMap<string, bigint> | null';

test.each([
  [S, 'number', 'for (const x of s ?? []) return 1; return 0;', 's != null || result === 0'],
  [S, 'number', 'return s?.size ?? -1;', 'result === (s == null ? -1 : s.size)'],
  [S, 'boolean', 'return s != null && s.has(1n);', 'result === (s != null && s.has(1n))'],
  [S, 'boolean | undefined', 'return s?.has(1n);', 's == null ? result === undefined : result === s.has(1n)'],
  [S, 'boolean', 'if (s) for (const x of s) if (x === 0n) return true; return false;', 's != null || !result'],
  [S, 'number', 'const xs = s ? [...s] : []; return xs.length;', 'result === (s?.size ?? 0)'],
  [`xs: readonly bigint[], ${S}`, 'boolean', 'return xs.every((x) => !s || s.has(x));', 's != null || result'],
  [S, 'number', 'return sizeS(s);', 'result === (s == null ? -1 : s.size)'],
  ['', 'boolean', 'return sizeS() === -1 && sizeS(null) === -1;', 'result'],
  ['s: ReadonlySet<bigint> | null', 'boolean', 'return hasT(s, 1n);', 'result === (s !== null && s.has(1n))'],
  ['', 'number', 'const t = new Set<bigint>(); t.add(4n); return sizeS(t);', 'result === 1'],
  ['m: Map<string, bigint> | null', 'number', 'if (m === null) return 0; return m.size;', 'm !== null || result === 0'],
  [M, 'number', 'return m?.size ?? -1;', 'result === (m == null ? -1 : m.size)'],
  [M, 'bigint', "return m?.get('a') ?? 0n;", "result === (m?.get('a') ?? 0n)"],
  [M, 'bigint | undefined', "return m?.get('a');", 'm != null || result === undefined'],
  [M, 'bigint', "if (!m || !m.has('a')) return 0n; return m.get('a')!;", "result === (m?.get('a') ?? 0n)"],
  [M, 'boolean', 'if (m) for (const [k, v] of m) return true; return false;', 'm != null || !result'],
  [M, 'number', 'return sizeM(m);', 'result === (m == null ? -1 : m.size)'],
  ['', 'boolean', 'return sizeM() === -1 && sizeM(null) === -1;', 'result'],
  [M, 'number', 'return m ? full(m) : 0;', 'result === (m ? m.size : 0)'],
])('f(%s): %s { %s }', async (param, result, body, post) => {
  expect(await one(param, result, body, post)).toEqual({ ok: true, messages: [] });
  expect(await one(param, result, body, `!(${post})`)).toEqual({ ok: false, messages: ['Postcondition failed'] });
});

const missing = 'can be null or undefined';
test.each([
  [S, 'number', 'return s!.size;', 's ' + missing],
  [S, 'boolean', 'return s!.has(1n);', 's ' + missing],
  [S, 'number', 'for (const x of s!) return 1; return 0;', 's ' + missing],
  [S, 'number', 'return [...s!].length;', 's ' + missing],
  [S, 'number', 'if (s === null) return 0; return s!.size;', 's ' + missing],
  [`xs: readonly bigint[], ${S}`, 'boolean', 'return xs.every((x) => s!.has(x));', 's ' + missing],
  [S, 'number', 'const g = (x: bigint): boolean => s!.has(x); return g(1n) ? 1 : 0;', 's ' + missing],
  ['s: ReadonlySet<bigint> | null', 'number', 'return s!.size;', 's can be null'],
  ['s?: ReadonlySet<bigint>', 'number', 'return s!.size;', 's can be undefined'],
  ['s: ReadonlySet<bigint> | null', 'number', 'return filled(s);', 'Precondition failed calling filled'],
  [M, 'number', 'return m!.size;', 'm ' + missing],
  [M, 'boolean', "return m!.has('a');", 'm ' + missing],
  [M, 'bigint', "return m!.get('a') ?? 0n;", 'm ' + missing],
  [M, 'number', 'for (const [k, v] of m!) return 1; return 0;', 'm ' + missing],
  [M, 'number', 'return [...m!].length;', 'm ' + missing],
  [M, 'number', 'return full(m!);', 'm ' + missing],
])('refuses f(%s): %s { %s }', async (param, result, body, message) => {
  const { ok, messages } = await one(param, result, body);
  expect(ok).toBe(false);
  expect(messages).toContain(message);
});
test('a contract cannot read a missing Set', async () => {
  expect(await one(S, 'number', 'return 0;', 's!.size >= 0')).toEqual({ ok: false, messages: ['s ' + missing] });
});

test.each([
  [S, 'number', 'const t = s; return t ? t.size : 0;', 'It cannot be changed or aliased'],
  [
    `${S.replace('?: ', ': undefined | ')}, t: ReadonlySet<bigint>`,
    'boolean',
    'return s === t;',
    'It cannot be changed or aliased',
  ],
  ['s: Set<bigint> | null', 'number', 'if (s) s.add(1n); return 0;', 'It cannot be changed or aliased'],
  ['x: ReadonlySet<bigint> | ReadonlyMap<string, bigint> | null', 'number', 'return 0;', 'A union of object types'],
  ['x: ReadonlySet<bigint> | bigint | null', 'number', 'return 0;', 'Expected bigint, number, boolean or string'],
])('rejects f(%s): %s { %s }', async (param, result, body, message) => {
  const { ok, messages } = await one(param, result, body);
  expect(ok).toBe(false);
  expect(messages.join('\n')).toContain(message);
});

// Other code can change a Map while the function waits. Whether there is one stays.
test.each([
  ['if (!m) return -1; const n = m.size; await null; return n;', 'result === old(m == null ? -1 : m.size)', true],
  ['if (!m) return -1; await null; return m.size;', 'result >= -1', true],
  ['if (!m) return -1; await null; return m.size;', 'result === old(m == null ? -1 : m.size)', false],
  ['await null; return m!.size;', 'true', false],
])('async f(m) { %s } with %s', async (body, post, ok) => {
  expect((await one(M, 'number', body, post, true)).ok).toBe(ok);
});

test('JSDoc types', async () => {
  const source = (post: string) => `/** @param {ReadonlyMap<string, bigint> | null} [m]
 * @param {?ReadonlySet<bigint>} [s]
 * @returns {number}
 * @ensures ${post} */
export function f(m, s) { return m ? m.size : s ? s.size : -1; }`;
  const run = async (post: string) => verify([save(source(post), '.js')]);
  expect(await run('m != null || s != null || result === -1')).toMatchObject({ verified: ['f'], diagnostics: [] });
  expect((await run('m != null || result === -1')).diagnostics).toMatchObject([{ message: 'Postcondition failed' }]);
});

test('a counterexample shows a missing Map', async () => {
  const { diagnostics } = await verify([
    save(`/** @ensures result !== undefined */
export function f(m?: ReadonlyMap<string, bigint>): number | undefined { return m?.size; }`),
  ]);
  expect(diagnostics.map((d) => d.counterexample)).toEqual([{ m: 'undefined', $result: 'undefined' }]);
});

test('checked exports accept a missing Map or Set', async () => {
  const { outputs, diagnostics } = await compile(
    [
      save(`/** @requires s === undefined || s.size > 0
 * @ensures result === (s?.size ?? 0) */
export function sizeS(s?: ReadonlySet<bigint>): number { return s?.size ?? 0; }
/** @requires m === null || m.has('a') */
export function sizeM(m: ReadonlyMap<string, bigint> | null): number { return m ? m.size : -1; }`),
    ],
    { checkedExports: true },
  );
  expect(diagnostics).toEqual([]);
  const { sizeS, sizeM } = await import('data:text/javascript,' + encodeURIComponent(outputs[0]!.javascript));
  expect([sizeS(), sizeS(new Set([1n])), sizeM(null), sizeM(new Map([['a', 1n]]))]).toEqual([0, 1, -1, 1]);
  expect(() => sizeS(null)).toThrow('invalid argument s');
  expect(() => sizeS([1n])).toThrow('invalid argument s');
  expect(() => sizeS(new Set([1]))).toThrow('invalid argument s');
  expect(() => sizeS(new Set())).toThrow('precondition');
  expect(() => sizeM(undefined)).toThrow('invalid argument m');
  expect(() => sizeM(new Map())).toThrow('precondition');
});

// Methods: an object of a class can be null or undefined as a parameter, and a Map or Set as a field.
const method = async (params: string, result: string, body: string, post = 'true') => {
  const file = save(
    `export class V {
  x: bigint = 0n;
  m: Map<string, bigint> | null = null;
  k: Set<bigint> | null = null;
  next: V | null = null;
  /** @ensures this.x === old(p.x) */
  need(p: V): void { this.x = p.x; }
  /** @ensures p === undefined ? this.x === old(this.x) : this.x === old(p.x) */
  take(p?: V): void { if (p) this.x = p.x; }
  /** @requires p !== null
   * @ensures this.x === old(p!.x) */
  given(p: V | null): void { this.x = p!.x; }
  /** @ensures ${post} */
  f(${params}): ${result} { ${body} }
}`,
  );
  const { verified, diagnostics } = await verify([file]);
  return { ok: verified.includes('V.f'), messages: diagnostics.map((d) => d.message) };
};
test.each([
  [
    'p?: V | null',
    'bigint',
    'if (p === undefined) return 1n; if (p === null) return 2n; return p.x;',
    'result === (p ? p.x : p === null ? 2n : 1n)',
  ],
  ['p: V | null | undefined, q?: V | null', 'boolean', 'return p === q;', 'p !== null || result === (q === null)'],
  ['p?: V', 'bigint', 'if (p === undefined) return 0n; return p.x;', 'result === (p === undefined ? 0n : p.x)'],
  ['p: V | null', 'bigint', 'return p ? p.x : 0n;', 'result === (p === null ? 0n : p.x)'],
  ['p?: V', 'bigint', 'return p?.x ?? 7n;', 'result === (p === undefined ? 7n : p.x)'],
  ['p?: V', 'void', 'const q = p ?? this; this.x = q.x + 1n;', 'this.x === old(p === undefined ? this.x : p.x) + 1n'],
  ['p?: V', 'void', 'p?.need(this);', 'p === undefined || p.x === this.x'],
  ['p?: V', 'void', 'if (p) this.need(p);', 'p === undefined || this.x === old(p.x)'],
  ['p?: V', 'void', 'this.take(p); this.take();', 'p !== undefined || this.x === old(this.x)'],
  ['p: V | null', 'void', 'if (p !== null) this.given(p);', 'p === null || this.x === old(p.x)'],
  ['p?: V', 'boolean', 'return p === this;', 'result === (p === this)'],
  ['p: V | null, q: V | null', 'boolean', 'return p === q;', 'p !== null || q !== null || result'],
  ['', 'boolean', 'return this.next ? true : false;', 'result === (this.next !== null)'],
  ['', 'number', 'return this.m?.size ?? -1;', 'result === (this.m === null ? -1 : this.m!.size)'],
  ['a: string', 'void', 'this.m?.set(a, 1n);', 'this.m === null || this.m!.has(a)'],
  [
    'v: bigint',
    'boolean',
    'if (!this.k) return false; return this.k.has(v);',
    'result === (this.k !== null && this.k!.has(v))',
  ],
])('the method f(%s): %s { %s }', async (params, result, body, post) => {
  expect(await method(params, result, body, post)).toEqual({ ok: true, messages: [] });
  expect(await method(params, result, body, `!(${post})`)).toEqual({ ok: false, messages: ['Postcondition failed'] });
});

test.each([
  ['p?: V | null', 'bigint', 'if(p===null) return 1n; return p!.x;', 'p can be null or undefined'],
  ['p?: V', 'bigint', 'return p!.x;', 'p can be undefined'],
  ['p: V | null', 'bigint', 'return p!.x;', 'p can be null'],
  ['p?: V', 'void', 'p!.need(this);', 'p can be undefined'],
  ['p?: V', 'void', 'this.need(p!);', 'p can be undefined'],
  ['p: V | null', 'void', 'this.given(p);', 'Precondition failed calling V.given'],
  ['a: string', 'void', 'this.m!.set(a, 1n);', 'can be null'],
  ['p?: readonly bigint[]', 'number', 'return p!.length;', 'p can be undefined'],
  ['p?: ReadonlyMap<string,number>', 'number', 'return p!.size;', 'p can be undefined'],
  ['p: ReadonlySet<string>|null', 'number', 'return p!.size;', 'p can be null'],
])('refuses the method f(%s): %s { %s }', async (params, result, body, message) => {
  const { ok, messages } = await method(params, result, body);
  expect(ok).toBe(false);
  expect(messages.join('\n')).toContain(message);
});

test('a contract of a method cannot read a missing object', async () => {
  const { ok, messages } = await method('p?: V', 'bigint', 'return 0n;', 'p!.x === p!.x');
  expect({ ok, messages }).toEqual({ ok: false, messages: ['p can be undefined'] });
});

test('an override takes every value that the method takes', async () => {
  const run = async (base: string, override: string, body: string) => {
    const file = save(`export class V {
  x: bigint = 0n;
  /** @writes this.x
   * @ensures result >= 0n */
  m(${base}): bigint { return 0n; }
  /** @ensures result >= 0n */
  call(p: V): bigint { return this.m(p); }
}
export class W extends V {
  /** @ensures result >= 0n */
  m(${override}): bigint { ${body} }
}`);
    const { verified, diagnostics } = await verify([file]);
    return { verified, messages: diagnostics.map((d) => d.message).join('\n') };
  };
  const square = 'return p ? p.x * p.x : 0n;';
  for (const [base, override] of [
    ['p: V | null', 'p: V | null'],
    ['p?: V', 'p?: V'],
    ['p: V', 'p: V | null'],
    ['p: V', 'p?: V'],
  ] as const) {
    expect(await run(base, override, square)).toEqual({ verified: ['V.m', 'V.call', 'W.m'], messages: '' });
    const wrong = await run(base, override, 'return p ? -1n : 0n;');
    expect(wrong.verified).not.toContain('V.call');
  }
  // TypeScript lets the parameter of an override take less.
  const less = await run('p: V | null', 'p: V', 'return p.x * p.x;');
  expect(less.verified).not.toContain('V.call');
  expect(less.messages).toContain('W.m overrides V.m, but its parameter p cannot be null');
});

// Optional access to an array, a let without a value, a returned parameter and null as a default.
const objects = `interface P { readonly id: bigint }
/** @ensures result === (xs === null ? -1 : xs.length) */
export function size(xs: readonly bigint[] | null = null): number { return xs ? xs.length : -1; }
/** @ensures result === (s === null ? -1 : s.size) */
export function sizeS(s: ReadonlySet<bigint> | null = null): number { return s ? s.size : -1; }
/** @requires p !== null
 * @ensures result === p!.id */
export function given(p: P | null = null): bigint { return p!.id; }
`;
const g = async (params: string, result: string, body: string, post = 'true') => {
  const file = save(`${objects}/** @ensures ${post} */\nexport function f(${params}): ${result} { ${body} }`);
  const { verified, diagnostics } = await verify([file]);
  return { ok: verified.includes('f'), messages: diagnostics.map((d) => d.message) };
};
const XS = 'xs?: readonly P[] | null';
const BS = 'bs?: readonly bigint[] | null';
test.each([
  ['c: boolean, p?: P', 'P | undefined', 'return c ? p : undefined;', 'c && p ? result?.id === p.id : !result'],
  ['p?: P', 'P | undefined', 'return p;', 'p ? result?.id === p.id : result === undefined'],
  ['c: boolean, p?: P', 'P | undefined', 'let b: P | undefined; if (c) b = p; return b;', 'c || result === undefined'],
  ['', 'boolean', 'let b: P | undefined; return b === undefined;', 'result'],
  [
    'p?: P',
    'bigint',
    'let b: P | undefined = undefined; b = p; const c = b; b = undefined; return c ? c.id : 0n;',
    'result === (p ? p.id : 0n)',
  ],
  [
    'xs: readonly P[]',
    'boolean',
    'let b: P | undefined; \n/** @invariant !b || b.id > 0n */\nfor (const x of xs) if (x.id > 0n) b = x; return !b || b.id > 0n;',
    'result',
  ],
  [BS, 'number', 'const ys = bs?.filter((x) => x > 0n); return ys ? 1 : 0;', 'result === (bs ? 1 : 0)'],
  [BS, 'number', 'const ys = bs?.map((x) => x + 1n); return ys?.length ?? -1;', 'result === (bs ? bs.length : -1)'],
  [BS, 'number', 'const ys = bs?.map((x) => x + 1n) ?? []; return ys.length;', 'result === (bs ? bs.length : 0)'],
  [BS, 'number', 'const ys = bs?.slice(1).map((x) => x + 1n); return ys ? 1 : 0;', 'result === (bs ? 1 : 0)'],
  [XS, 'number', 'const ys = xs?.filter((x) => x.id > 0n); return ys ? 1 : 0;', 'result === (xs ? 1 : 0)'],
  [XS, 'P[]', 'return xs?.filter((x) => x.id > 0n) ?? [];', '!!xs || result.length === 0'],
  [
    'xs?: readonly P[]',
    'readonly { id: bigint; k: bigint }[] | undefined',
    'return xs?.map((x) => ({ id: x.id, k: 1n }));',
    '(result === undefined) === (xs === undefined)',
  ],
  ['d?: Date', 'number', 'let e: Date | undefined; if (d) e = d; return e ? 1 : 0;', 'result === (d ? 1 : 0)'],
  [
    'd?: Date',
    'number',
    'let e: Date | undefined = undefined; if (d) e = d; return e ? 1 : 0;',
    'result === (d ? 1 : 0)',
  ],
  [
    'd?: Date',
    'number',
    'let e: Date | undefined = d; return e ? e.getTime() : 0;',
    'Object.is(result, d ? d.getTime() : 0)',
  ],
  [XS, 'boolean', 'return xs?.[0] === undefined;', 'result === (!xs || xs.length === 0)'],
  ['xs?: readonly (P | null)[]', 'boolean', 'return xs?.[0] === null;', 'xs !== undefined || !result'],
  [XS, 'bigint', 'return xs?.[0]?.id ?? 0n;', 'result === (xs && xs.length > 0 ? xs[0].id : 0n)'],
  [XS, 'boolean', 'const x = xs?.find((x) => x.id > 1n); return x ? x.id > 1n : true;', 'result'],
  ['', 'boolean', 'return size() === -1 && size(undefined) === -1 && size(null) === -1;', 'result'],
  ['', 'number', 'return sizeS();', 'result === -1'],
])('with objects, f(%s): %s { %s }', async (params, result, body, post) => {
  expect(await g(params, result, body, post)).toEqual({ ok: true, messages: [] });
  expect(await g(params, result, body, `!(${post})`)).toEqual({ ok: false, messages: ['Postcondition failed'] });
});
test.each([
  ['p?: P | null', 'P | undefined', 'return p!;', 'p can be null or undefined'],
  [XS, 'bigint', 'return xs![0]!.id;', 'xs can be null or undefined'],
  [XS, 'bigint', 'const x = xs?.[0]; return x!.id;', 'Array index out of bounds'],
  [BS, 'number', 'const ys = bs?.slice(1); return ys!.length;', 'ys can be undefined'],
  ['bs?: readonly bigint[]', 'number', 'return size(bs);', 'bs can be null or undefined'],
  ['', 'bigint', 'return given();', 'Precondition failed calling given'],
])('with objects, refuses f(%s): %s { %s }', async (params, result, body, message) => {
  const { ok, messages } = await g(params, result, body);
  expect(ok).toBe(false);
  expect(messages.join('\n')).toContain(message);
});
test('null as the default of an object in a method', async () => {
  const run = async (post: string) => {
    const file = save(`export class V {
  x: bigint = 1n;
  /** @ensures result === (p === null ? 0n : p.x) */
  m(p: V | null = null): bigint { return p ? p.x : 0n; }
  /** @ensures ${post} */
  f(): bigint { return this.m() + this.m(undefined) + this.m(this); }
  /** @ensures true */
  g(p?: V): bigint { return this.m(p); }
}`);
    const { verified, diagnostics } = await verify([file]);
    return { verified, messages: diagnostics.map((d) => d.message) };
  };
  const refused = 'p can be undefined';
  expect(await run('result === this.x')).toEqual({ verified: ['V.m', 'V.f'], messages: [refused] });
  expect(await run('result !== this.x')).toEqual({ verified: ['V.m'], messages: ['Postcondition failed', refused] });
});

test('an object that can be missing beside an array of objects in a method', async () => {
  const run = async (method: string, element = 'id') => {
    const file = save(`export interface Item { readonly ${element}: number }
export class C {
  n: number = 0;
  readonly items: readonly Item[] = [];
${method}
}`);
    const { verified, diagnostics } = await verify([file]);
    return { ok: verified.includes('C.m'), messages: diagnostics.map((d) => d.message).join('\n') };
  };
  const either = (post: string) => `  /** @ensures ${post} */
  m(xs: readonly Item[], p?: C): number { return p ? p.n : xs.length; }`;
  expect(await run(either('p !== undefined || result === xs.length'))).toEqual({ ok: true, messages: '' });
  expect(await run(either('result === xs.length'))).toEqual({ ok: false, messages: 'Postcondition failed' });
  const absent = (post: string) => `  /** @ensures ${post} */
  m(p: C | null = null): boolean { return p ? false : this.items.some((x) => x.id === 1); }`;
  expect(await run(absent('p === null || !result'))).toEqual({ ok: true, messages: '' });
  expect(await run(absent('!result'))).toEqual({ ok: false, messages: 'Postcondition failed' });
  // The object can be an element of the array.
  const write = await run(
    `  /** @requires xs.length > 0
   * @writes p.n
   * @ensures result */
  m(p: C | null, xs: readonly Item[]): boolean { const b = xs[0]!.n; if (p) p.n = 5; return Object.is(xs[0]!.n, b); }`,
    'n',
  );
  expect(write.ok).toBe(false);
  expect(write.messages).toContain('C.m changes p.n and reads an array of objects with n');
  for (const type of ['xs?: readonly Item[]', 'xs: readonly Item[] | null', 'xs: readonly (Item | null)[]']) {
    const { ok, messages } = await run(`  /** @ensures true */\n  m(${type}): number { return xs ? xs.length : 0; }`);
    expect({ ok, refused: messages !== '' }).toEqual({ ok: false, refused: true });
  }
});

test.each([
  ['string', "'n'", "'u'"],
  ['bigint', '1n', '3n'],
  ['number', '0', 'NaN'],
  ['boolean', 'false', 'true'],
])('a nullable %s key is distinct from null and undefined', async (base, x, y) => {
  const type = base + ' | null | undefined';
  const code = `const m = new Map<${type}, bigint>();
  m.set(null, 3n); m.set(undefined, 4n);
  m.set(${x}, 5n); m.set(${y}, 6n);
  const s = new Set<${type}>();
  s.add(null); s.add(undefined); s.add(${x}); s.add(${y});
  s.delete(null);
  return m.size === 4 && m.get(null) === 3n && m.get(undefined) === 4n &&
    m.get(${x}) === 5n && m.get(${y}) === 6n &&
    !s.has(null) && s.has(undefined) && s.size === 3;`;
  const js = ts.transpile(`function f() { ${code} }`, { target: ts.ScriptTarget.ES2022 });
  expect(new Function(js + 'return f();')()).toBe(true);
  expect(await one('', 'boolean', code, 'result')).toEqual({ ok: true, messages: [] });
  expect(await one('', 'boolean', code, '!result')).toEqual({ ok: false, messages: ['Postcondition failed'] });
});

test.each([
  [
    'm: ReadonlyMap<string | null | undefined, bigint> | null',
    'return m?.get(null) ?? 1n;',
    'result === (m == null || !m.has(null) ? 1n : m.get(null)!)',
  ],
  ['s: ReadonlySet<string | null | undefined>', 'return s.has(null) ? 1n : 0n;', 'result === (s.has(null) ? 1n : 0n)'],
  [
    's: ReadonlySet<string | null | undefined>, x: string | null | undefined',
    'return s.has(x) ? 1n : 0n;',
    'result === (s.has(x) ? 1n : 0n)',
  ],
])('a parameter with nullable keys %s', async (param, body, post) => {
  expect(await one(param, 'bigint', body, post)).toEqual({ ok: true, messages: [] });
  expect(await one(param, 'bigint', body, '!(' + post + ')')).toEqual({
    ok: false,
    messages: ['Postcondition failed'],
  });
});

test('a nullable scalar in a method can be explicitly null', async () => {
  const run = async (expected: string) =>
    verify([
      save(`export class C {
  /** @ensures result === (n ?? 2n) */
  f(n: bigint | null): bigint {return n ?? 2n;}
  /** @ensures result === ${expected} */
  g(): bigint { return this.f(null); }
  }`),
    ]);
  expect((await run('2n')).diagnostics).toEqual([]);
  expect((await run('3n')).diagnostics.map((d) => d.message)).toEqual(['Postcondition failed']);
  const f = (n: bigint | null) => n ?? 2n;
  expect(f(null)).not.toBe(3n);
});

test.each(['ReadonlyMap<string, number>', 'ReadonlySet<string>'])(
  'an isolated %s uses a presence flag beside null',
  async (type) => {
    const code = (absent: number) => `/** @param {${type} | null} m
 * @returns {number}
 * @ensures result === (m === null ? ${absent} : m.size) */
function size(m) { return m?.size ?? -1; }`;
    const run = (absent: number) => verify([save(code(absent), '.js')], { isolated: true });
    expect((await run(-1)).verified).toEqual(['size']);
    expect((await run(0)).diagnostics[0]?.message).toContain('Postcondition failed');
    expect(new Function(code(0) + '; return size(null)')()).toBe(-1);
  },
);

test.each([
  ['xs?: readonly number[]', 'xs?.length ?? -1', 'xs === undefined ? -1 : xs.length'],
  ['xs: ReadonlySet<string>|null', 'xs ? xs.size : -1', 'xs === null ? -1 : xs.size'],
  ['xs?: ReadonlyMap<string,number>', 'xs?.size ?? -1', 'xs === undefined ? -1 : xs.size'],
])('a method can read %s where present', async (params, body, post) => {
  expect(await method(params, 'number', 'return ' + body + ';', 'result === (' + post + ')')).toEqual({
    ok: true,
    messages: [],
  });
  expect(await method(params, 'number', 'return ' + body + ';', 'result >= 0')).toEqual({
    ok: false,
    messages: ['Postcondition failed'],
  });
  expect(new Function('xs', 'return ' + body)(params.includes('null') ? null : undefined)).toBe(-1);
});

test.each(['', ' = undefined'])('a nullable array let%s retains both its presence and contents', async (initial) => {
  const run = (n: number) =>
    one(
      'xs: readonly bigint[] | undefined, take: boolean',
      'number',
      `let ys: readonly bigint[] | undefined${initial}; if (take) ys = xs; return ys?.length ?? 7;`,
      `result === (take && xs ? xs.length : ${n})`,
    );
  expect(await run(7)).toEqual({ ok: true, messages: [] });
  expect(await run(0)).toEqual({ ok: false, messages: ['Postcondition failed'] });
  const pick = (xs: readonly bigint[] | undefined, take: boolean) => {
    let ys: readonly bigint[] | undefined;
    if (take) ys = xs;
    return ys?.length ?? 7;
  };
  expect(pick([1n], false)).toBe(7);
  expect(pick([], true)).toBe(0);
});

test('a nullable array let loses its old presence proof after a branch', async () => {
  const run = (value: string) =>
    one(
      'xs: readonly bigint[], clear: boolean',
      'number',
      `let ys: readonly bigint[] | null = xs; const before = ys.length;
    if (clear) ys = null; return ${value};`,
      'true',
    );
  expect(await run('ys?.length ?? before')).toEqual({ ok: true, messages: [] });
  expect((await run('ys!.length')).messages.join()).toContain('can be null');
});

test.each([
  ['readonly bigint[]', '[1n]', '[2n,3n]', 'x.length'],
  ['{ readonly value: number }', '{value:1}', '{value:2}', 'x.value'],
])('typed unset local %s needs a value on every path', async (type, yes, no, read) => {
  const run = (body: string, post: string) => one('b:boolean', 'number', body + ' return ' + read + ';', post);
  const branches = `let x: ${type}; if(b)x=${yes};else x=${no};`;
  expect(await run(branches, 'result === (b?1:2)')).toEqual({ ok: true, messages: [] });
  expect(await run(branches, 'result === 1')).toEqual({ ok: false, messages: ['Postcondition failed'] });
  expect((await run(`let x!: ${type}; if(b)x=${yes};`, 'true')).ok).toBe(false);
});

test.each(['starts', 'starts: items'])('destructure an optional Set as %s', async (binding) => {
  const name = binding.split(': ').at(-1);
  const source = `type File = { path: string; starts: ReadonlySet<number> | undefined }
  /** @ensures missing: implies(${name} === undefined, result === false) */
  export function isStart({ ${binding} }: File, at: number): boolean {
    return ${name}?.has(at) ?? false;
  }`;
  const checked = await verify([save(source)]);
  expect(checked.diagnostics).toEqual([]);
  expect(checked.verified).toEqual(['isStart']);
  expect((await verify([save(source.replace('result === false', 'result === true'))])).diagnostics).toMatchObject([
    { line: 2, clause: 'missing', message: 'Postcondition failed', counterexample: expect.any(Object) },
  ]);
  expect((await verify([save(source.replace('?.has(at) ?? false', '!.has(at)'))])).diagnostics[0]?.message).toContain(
    'can be undefined',
  );
});

test('a local name for a nullable Map field keeps its presence flag in isolated JS', async () => {
  const source = `/**
 * @param {{chunks: ReadonlyMap<string, string> | null}} store
 * @param {string} key
 * @returns {string | undefined}
 * @ensures missing: implies(store.chunks === null, result === undefined)
 */
export function get(store, key) {
  const chunks = store.chunks;
  return chunks === null ? undefined : chunks.get(key);
}`;
  const run = (text: string) => verify([save(text, '.js')], { isolated: true });
  const good = await run(source);
  expect(good.diagnostics).toEqual([]);
  expect(good.verified).toEqual(['get']);
  expect((await run(source.replace('result === undefined', 'result !== undefined'))).diagnostics).toMatchObject([
    { line: 5, clause: 'missing', message: 'Postcondition failed', counterexample: expect.any(Object) },
  ]);
  const unguarded = `/** @ensures true */
    export function get(store: { chunks: ReadonlyMap<string, string> | null }, key: string): string | undefined {
      const chunks = store.chunks;
      return chunks!.get(key);
    }`;
  expect((await verify([save(unguarded)])).diagnostics[0]?.message).toContain('can be null');
});
test('an optional collection allocated once on a branch retains presence and contents', async () => {
  const code = `/** @ensures missing: (text === '') === (result === undefined)
 * @ensures text === '' || result?.size === 1 */
export function starts(text: string): Set<number> | undefined {
  let found: Set<number> | undefined;
  if (text !== '') {
    found = new Set<number>();
    found.add(0);
  }
  return found;
}`;
  const run = (s: string) => verify([save(s)]);
  expect(await run(code)).toMatchObject({ verified: ['starts'], diagnostics: [] });
  expect((await run(code.replace('result === undefined', 'result !== undefined'))).diagnostics).toMatchObject([
    { clause: 'missing', message: 'Postcondition failed', counterexample: expect.any(Object) },
  ]);
  for (const change of ['found = new Set<number>();', 'found!.add(1);']) {
    const invalid = code.replace('  return found;', '  ' + change + '\n  return found;');
    expect((await run(invalid)).diagnostics[0]?.message).toContain('found Set');
  }
});
