import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { compile, verify } from '../packages/core/src/verify.js';

const root = mkdtempSync(join(tmpdir(), 'rattlescript-optional-chains-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let count = 0;
const types = `interface P { readonly x: bigint; readonly u?: bigint }
interface Q { readonly p: P | null; readonly k: bigint }
interface R { readonly p?: P; readonly q?: Q | null; readonly k: bigint }
`;
function save(source: string) {
  const file = join(root, `m${count++}.ts`);
  writeFileSync(file, types + source);
  return file;
}
async function check(source: string) {
  const { verified, diagnostics } = await verify([save(source)]);
  return { verified, messages: diagnostics.map((d) => d.message) };
}
const one = (param: string, body: string, post = 'true', result = 'bigint | undefined') =>
  check(`/** @ensures ${post} */\nexport function f(${param}): ${result} { ${body} }`);

describe('nested objects that can be null or undefined', () => {
  test.each([
    ['r: R', 'return r.p === undefined ? 0n : r.p.x;', 'r.p === undefined ? result === 0n : result === r.p.x'],
    ['r: R', 'return r.p?.x;', 'result === r.p?.x'],
    ['r: R', 'if (r.q && r.q.p) return r.q.p.x; return 0n;', 'r.q?.p == null ? result === 0n : result === r.q.p.x'],
    ['r: R', 'return r.q?.p?.x;', 'result === r.q?.p?.x'],
    ['r: R', 'const q = r.q; if (!q) return 0n; const { k } = q; return k;', 'r.q == null || result === r.q.k'],
    ['r: R', 'const p = r.q?.p; return p?.x;', 'result === r.q?.p?.x'],
    ['r: R', 'return r.p && r.p.x;', 'result === r.p?.x'],
    ['{ p, k }: R', 'return p?.u ?? k;', 'p === undefined || p.u === undefined || result === p.u'],
    ['rs: readonly R[]', 'return rs[0]?.p?.x;', 'rs.length === 0 || result === rs[0].p?.x'],
    ['rs: readonly R[]', 'for (const { p } of rs) if (p) return 1n; return 0n;', 'rs.length > 0 || result === 0n'],
    [
      'rs: readonly R[]',
      'const r = rs.find((s) => s.p !== undefined); return r?.p?.x;',
      'rs.every((r) => r.p === undefined) === (result === undefined)',
    ],
  ])('%s with %s', async (param, body, post) => {
    expect(await one(param, body, post)).toEqual({ verified: ['f'], messages: [] });
    const { verified, messages } = await one(param, body, `!(${post})`);
    expect([verified, messages.map((m) => m.slice(0, 20))]).toEqual([[], ['Postcondition failed']]);
  });

  test.each([
    ['return r.p!.x;', 'r.p can be undefined'],
    ['return r.q!.k;', 'r.q can be null or undefined'],
    ['return r.q?.p!.x;', 'r.q.p can be null'],
    ['const { x } = r.p!; return 0n;', 'r.p can be undefined'],
    ['const p = r.q!.p; return 0n;', 'r.q can be null or undefined'],
    ['const p = r.q?.p; return p!.x;', 'p can be null or undefined'],
  ])('%s needs a test', async (body, message) => {
    expect(await one('r: R', body)).toEqual({ verified: [], messages: [message] });
  });

  test.each([
    ['const q = r.q ?? null; return 0n;', 'Pass a record directly to a verified function'],
    ['return r.p === r.q?.p ? 1n : 0n;', 'Pass a record directly to a verified function'],
    ["return 'p' in r ? 1n : 0n;", ''],
  ])('%s is rejected', async (body, message) => {
    const { verified, messages } = await one('r: R', body);
    expect(verified).toEqual([]);
    expect(messages[0]).toContain(message);
  });

  test('calls pass them on', async () => {
    const callee = `/** @ensures r.p === undefined ? result === r.k : result === r.p.x */
function g(r: R): bigint { return r.p ? r.p.x : r.k; }
/** @ensures p == null ? result === 0n : result === p.x */
function h(p?: P | null): bigint { return p?.x ?? 0n; }
`;
    const calls = async (body: string, post: string) =>
      (await check(`${callee}/** @ensures ${post} */\nexport function f(r: R): bigint { ${body} }`)).verified.includes(
        'f',
      );
    for (const [body, right, wrong] of [
      ['return g(r);', 'r.p !== undefined || result === r.k', 'result === r.k'],
      ['return g({ k: 5n });', 'result === 5n', 'result === 4n'],
      ['return g({ k: 5n, p: undefined });', 'result === 5n', 'result === 0n'],
      ['return g({ k: 5n, p: { x: 6n } });', 'result === 6n', 'result === 5n'],
      ['return g({ k: 5n, p: r.p });', 'r.p !== undefined || result === 5n', 'result === 5n'],
      ['return h(r.p) + h(r.q ? r.q.p : null);', 'r.p !== undefined || r.q !== null || result === 0n', 'result === 0n'],
    ] as const) {
      expect([body, await calls(body, right)]).toEqual([body, true]);
      expect([body, await calls(body, wrong)]).toEqual([body, false]);
    }
  });

  test('an argument without the declared field is rejected', async () => {
    const { verified, messages } = await check(`/** @ensures true */
function g(r: R): bigint { return r.p ? r.p.x : r.k; }
/** @ensures true */
export function f(s: { readonly k: bigint }): bigint { return g(s); }`);
    expect(verified).toEqual(['g']);
    expect(messages).toEqual(['The type of the argument needs a field p of a supported type']);
  });

  test('a counterexample shows whether there is an object', async () => {
    const { diagnostics } = await verify([
      save(`/** @ensures r.q === undefined || r.q === null || result === undefined */
export function f(r: R): bigint | undefined { return r.q?.p?.x; }`),
    ]);
    expect(diagnostics[0]?.counterexample).toMatchObject({ 'r.q': '{…}', 'r.q.p': '{…}' });
  });

  test('checked exports test the fields only where there is an object', async () => {
    const { outputs, diagnostics } = await compile(
      [save(`/** @ensures result === r.q?.p?.x */\nexport function f(r: R): bigint | undefined { return r.q?.p?.x; }`)],
      { checkedExports: true },
    );
    expect(diagnostics).toEqual([]);
    const { f } = await import('data:text/javascript,' + encodeURIComponent(outputs[0]!.javascript));
    expect(f({ k: 0n })).toBe(undefined);
    expect(f({ k: 0n, q: null })).toBe(undefined);
    expect(f({ k: 0n, q: { k: 1n, p: { x: 2n } } })).toBe(2n);
    expect(() => f({ k: 0n, q: { k: 1n } })).toThrow('invalid argument r.q.p');
    expect(() => f({ k: 0n, q: { k: 1n, p: { x: 2 } } })).toThrow('invalid argument r.q.p.x');
    expect(() => f({ k: 0n, q: 5 })).toThrow('invalid argument r.q');
  });
});

describe('strings that can be null or undefined', () => {
  test.each([
    ['s?.length', 's === null ? result === undefined : result === s.length', 'number | undefined'],
    ['s?.trim().length', 's === null || result !== undefined', 'number | undefined'],
    ["s?.startsWith('a') ?? false", 's !== null || !result', 'boolean'],
    ["s?.at(0) === 'a'", 's === null || result === s.startsWith("a")', 'boolean'],
  ])('%s', async (value, post, result) => {
    const body = `return ${value};`;
    expect(await one('s: string | null', body, post, result)).toEqual({ verified: ['f'], messages: [] });
    const wrong = await one('s: string | null', body, `!(${post})`, result);
    expect(wrong).toEqual({ verified: [], messages: ['Postcondition failed'] });
  });
  test('a method that is optional itself is rejected', async () => {
    expect((await one('s: string', 'return s.trim?.().length;', 'true', 'number')).messages).toEqual([
      'Optional chaining on a method is unsupported',
    ]);
  });
});

test('a field that only an index signature declares can be missing', async () => {
  const source = (body: string) => `interface P { readonly x: bigint }
/** @ensures r.a === undefined ? result === 0n : result === r.a.x */
export function f(r: Record<string, P>): bigint { ${body} }`;
  for (const body of [
    'return r.a === undefined ? 0n : r.a.x;',
    'return r.a?.x ?? 0n;',
    'const a = r.a; return a ? a.x : 0n;',
  ])
    expect(await verify([save(source(body))])).toEqual({ verified: ['f'], diagnostics: [] });
  for (const body of ['return r.a.x;', 'return r.a?.x;', 'return r.a?.x ?? 1n;'])
    expect((await verify([save(source(body))])).verified).toEqual([]);
});
