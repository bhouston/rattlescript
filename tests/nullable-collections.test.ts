import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { compile, verify } from '../packages/core/src/verify.js';

const root = mkdtempSync(join(tmpdir(), 'rattlescript-nullable-collections-'));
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
  [S, 'number', 'return s?.size ?? -1;', 'result === (s == null ? -1 : s.size)'],
  [S, 'boolean', 'return s != null && s.has(1n);', 'result === (s != null && s.has(1n))'],
  [S, 'boolean | undefined', 'return s?.has(1n);', 's == null ? result === undefined : result === s.has(1n)'],
  [S, 'boolean', 'if (s) for (const x of s) if (x === 0n) return true; return false;', 's != null || !result'],
  [S, 'number', 'const xs = s ? [...s] : []; return xs.length;', 'result === (s?.size ?? 0)'],
  [`xs: readonly bigint[], ${S}`, 'boolean', 'return xs.every((x) => !s || s.has(x));', 's != null || result'],
  [S, 'number', 'return sizeS(s) + sizeS() + sizeS(null);', 'result === (s == null ? -3 : s.size - 2)'],
  ['s: ReadonlySet<bigint> | null', 'boolean', 'return hasT(s, 1n);', 'result === (s !== null && s.has(1n))'],
  ['', 'number', 'const t = new Set<bigint>(); t.add(4n); return sizeS(t);', 'result === 1'],
  ['m: Map<string, bigint> | null', 'number', 'if (m === null) return 0; return m.size;', 'm !== null || result === 0'],
  [M, 'number', 'return m?.size ?? -1;', 'result === (m == null ? -1 : m.size)'],
  [M, 'bigint', "return m?.get('a') ?? 0n;", "result === (m?.get('a') ?? 0n)"],
  [M, 'bigint | undefined', "return m?.get('a');", 'm != null || result === undefined'],
  [M, 'bigint', "if (!m || !m.has('a')) return 0n; return m.get('a')!;", "result === (m?.get('a') ?? 0n)"],
  [M, 'number', 'let n = 0; if (m) for (const [k, v] of m) n = 1; return n;', 'm != null || result === 0'],
  [M, 'number', 'return sizeM(m) + sizeM(undefined);', 'result === (m == null ? -2 : m.size - 1)'],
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
  [S, 'number', 'for (const x of s ?? []) return 1; return 0;', 'for...of is only supported over'],
  [S, 'number', 'const t = s; return t ? t.size : 0;', 'It cannot be changed or aliased'],
  [`${S}, t: ReadonlySet<bigint>`, 'boolean', 'return s === t;', 'It cannot be changed or aliased'],
  ['s: Set<bigint> | null', 'number', 'if (s) s.add(1n); return 0;', 'It cannot be changed or aliased'],
  ['m: ReadonlyMap<string | null, bigint> | null', 'number', 'return 0;', 'Map and Set keys cannot be null'],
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
