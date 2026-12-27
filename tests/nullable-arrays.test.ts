import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { compile, verify } from '../packages/core/src/verify.js';

const root = mkdtempSync(join(tmpdir(), 'rattlescript-nullable-arrays-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let count = 0;
function save(source: string, extension = '.ts') {
  const file = join(root, `m${count++}${extension}`);
  writeFileSync(file, source);
  return file;
}
async function check(source: string, extension?: string) {
  const { verified, diagnostics } = await verify([save(source, extension)]);
  return { verified, messages: diagnostics.map((d) => d.message) };
}
// oxlint-disable-next-line typescript/no-explicit-any -- evaluated fixtures are untyped JS
async function load(source: string): Promise<any> {
  const { outputs, diagnostics } = await compile([save(source)], { checkedExports: true });
  expect(diagnostics).toEqual([]);
  return import('data:text/javascript,' + encodeURIComponent(outputs[0]!.javascript));
}

const types = `interface I { readonly id: number }
/** @ensures xs == null ? result === -1 : result === xs.length */
export function size(xs?: readonly bigint[] | null): number { return xs ? xs.length : -1; }
/** @ensures xs == null ? result === -1 : result === xs.length */
export function sizeI(xs?: readonly I[] | null): number { return xs ? xs.length : -1; }
/** @requires xs.length > 0
 * @ensures result === xs[0] */
export function first(xs: readonly bigint[]): bigint { return xs[0]; }
/** @requires xs === null || xs.length > 0 */
export function filled(xs: readonly bigint[] | null): number { return 0; }
`;
const one = async (param: string, result: string, body: string, post = 'true') => {
  const { verified, messages } = await check(
    `${types}/** @ensures ${post} */\nexport function f(${param}): ${result} { ${body} }`,
  );
  return { ok: verified.includes('f'), messages };
};
const B = 'xs?: readonly bigint[] | null';
const R = 'xs?: readonly I[] | null';

describe('tests and reads', () => {
  test.each([
    [B, 'number', 'return xs?.length ?? -1;', 'result === (xs == null ? -1 : xs.length)'],
    ['xs: bigint[] | null', 'number', 'if (xs === null) return 0; return xs.length;', 'xs !== null || result === 0'],
    [B, 'number | undefined', 'return xs?.length;', 'xs == null ? result === undefined : result === xs.length'],
    [B, 'boolean | undefined', 'return xs?.some((x) => x === 1n);', 'result === xs?.some((x) => x === 1n)'],
    [
      B,
      'boolean',
      'if (!xs) return false; for (const x of xs) if (x === 0n) return true; return false;',
      'result === (xs != null && xs.includes(0n))',
    ],
    [
      B,
      'boolean',
      'if (!xs) return true; for (let i = 0; i < xs.length; i++) { if (xs[i] <= 0n) return false; } return true;',
      'result === (xs == null || xs.every((x) => x > 0n))',
    ],
    [B, 'bigint', 'return xs && xs.length > 0 ? xs[0] : 0n;', 'xs != null || result === 0n'],
    [B, 'number', 'const ys = xs ?? []; return ys.length;', 'result === (xs?.length ?? 0)'],
    [B, 'bigint[]', 'return xs ? xs.map((x) => x + 1n) : [];', 'result.length === (xs?.length ?? 0)'],
    [R, 'boolean', 'return xs?.some((x) => x.id === 3) ?? false;', 'xs != null || !result'],
    [R, 'number', 'return xs && xs.length > 0 ? xs[0].id : 0;', 'xs != null || result === 0'],
    [R, 'number', 'const ys = xs ?? []; return ys.length;', 'result === (xs?.length ?? 0)'],
    [
      'xs: readonly (I | null)[] | null',
      'boolean',
      'if (xs) for (const x of xs) if (x === null) return true; return false;',
      'xs !== null || !result',
    ],
  ])('f(%s): %s { %s }', async (param, result, body, post) => {
    expect(await one(param, result, body, post)).toEqual({ ok: true, messages: [] });
    const wrong = await one(param, result, body, `!(${post})`);
    expect(wrong).toEqual({ ok: false, messages: [expect.stringMatching(/^Postcondition failed/)] });
  });

  const missing = 'xs can be null or undefined';
  test.each([
    [B, 'number', 'return xs!.length;', missing],
    ['xs?: readonly bigint[]', 'number', 'return xs!.length;', 'xs can be undefined'],
    ['xs: bigint[] | null', 'number', 'return xs!.length;', 'xs can be null'],
    [B, 'number', 'if (xs) { const n = xs.length; } return xs!.length;', missing],
    [B, 'number', 'if (xs === null) return 0; return xs!.length;', missing],
    [B, 'boolean', 'return xs!.some((x) => x > 0n);', missing],
    [B, 'bigint[]', 'return xs!.map((x) => x);', missing],
    [
      'k: number, xs?: readonly bigint[]',
      'number',
      'switch (k) { case 1: if (!xs) return 0; return xs.length; case 2: return xs!.length; default: return 0; }',
      'xs can be undefined',
    ],
    [R, 'number', 'return xs!.length;', missing],
    [R, 'number', 'return xs![0].id;', missing],
    [R, 'number', 'const { id } = xs![0]; return id;', missing],
  ])('refuses f(%s): %s { %s }', async (param, result, body, message) => {
    const { ok, messages } = await one(param, result, body);
    expect(ok).toBe(false);
    expect(messages).toContain(message);
  });
  test('a contract cannot read a missing array', async () => {
    expect(await one(B, 'number', 'return 0;', 'xs!.length >= 0')).toEqual({ ok: false, messages: [missing] });
  });

  test.each([
    ['xs?: bigint[]', 'number', 'if (!xs) xs = []; return xs.length;'],
    ['xs: number[][] | null', 'number', 'return 0;'],
  ])('rejects f(%s): %s { %s }', async (param, result, body) => {
    const { ok, messages } = await one(param, result, body);
    expect(ok).toBe(false);
    expect(messages).not.toEqual([]);
  });
});

describe('calls', () => {
  test.each([
    ['', 'number', 'return size() + size(null) + size(undefined);', 'result === -3'],
    [B, 'number', 'return size(xs);', 'xs == null ? result === -1 : result === xs.length'],
    ['xs: readonly bigint[]', 'number', 'return size(xs);', 'result === xs.length'],
    [R, 'number', 'return sizeI(xs);', 'xs == null ? result === -1 : result === xs.length'],
    [B, 'bigint', 'return xs && xs.length > 0 ? first(xs) : 0n;', 'xs != null || result === 0n'],
  ])('f(%s): %s { %s }', async (param, result, body, post) => {
    expect(await one(param, result, body, post)).toEqual({ ok: true, messages: [] });
    expect(await one(param, result, body, `!(${post})`)).toEqual({ ok: false, messages: ['Postcondition failed'] });
  });
  test.each([
    [B, 'bigint', 'return first(xs!);', 'xs can be null or undefined'],
    ['xs: readonly bigint[] | null', 'bigint', 'return xs ? first(xs) : 0n;', 'Precondition failed calling first'],
    ['xs: readonly bigint[] | null', 'number', 'return filled(xs);', 'Precondition failed calling filled'],
  ])('refuses f(%s): %s { %s }', async (param, result, body, message) => {
    const { ok, messages } = await one(param, result, body);
    expect(ok).toBe(false);
    expect(messages).toContain(message);
  });
});

test('JSDoc types', async () => {
  const source = (post: string) => `/** @param {bigint[] | null} [xs]
 * @returns {number}
 * @ensures ${post} */
export function f(xs) { return xs ? xs.length : -1; }`;
  expect(await check(source('xs == null ? result === -1 : result === xs.length'), '.js')).toEqual({
    verified: ['f'],
    messages: [],
  });
  expect((await check(source('result >= 0'), '.js')).messages).toEqual(['Postcondition failed']);
});

test('a counterexample shows a missing array', async () => {
  const { diagnostics } = await verify([
    save(`/** @ensures result !== undefined */
export function f(xs?: readonly bigint[]): number | undefined { return xs?.length; }`),
  ]);
  expect(diagnostics.map((d) => d.counterexample)).toEqual([{ xs: 'undefined', $result: 'undefined' }]);
});

test('checked exports accept a missing array', async () => {
  const { size, sizeI, g } = await load(`${types.slice(0, types.indexOf('/** @requires'))}
/** @requires xs === undefined || xs.length > 0 */
export function g(xs?: readonly bigint[]): number { return 0; }`);
  expect([size(), size(null), size([1n]), sizeI(null), sizeI([{ id: 1 }]), g(), g([1n])]).toEqual([
    -1, -1, 1, -1, 1, 0, 0,
  ]);
  expect(() => size([1])).toThrow('invalid argument xs');
  expect(() => size('')).toThrow('invalid argument xs');
  expect(() => sizeI([null])).toThrow('invalid argument xs');
  expect(() => g(null)).toThrow('invalid argument xs');
  expect(() => g([])).toThrow('precondition');
});

// Other code can store null in an object or an array while the function waits. Whether an array parameter is there stays.
describe('in an async function', () => {
  const run = async (param: string, result: string, body: string, post: string) => {
    const { verified, messages } = await check(`interface P { id: bigint; q: { x: bigint } | null }
/** @ensures k > 0n ? result !== null && result.id === k : result === null */
function maybe(k: bigint): { id: bigint } | null { return k > 0n ? { id: k } : null; }
/** @ensures true */
async function wait(): Promise<void> {}
/** @ensures ${post} */
export async function f(${param}): Promise<${result}> { ${body} }`);
    return { ok: verified.includes('f'), messages };
  };
  const long = 'old(xs === null ? -1 : xs.length) === result';
  test.each([
    [
      'p: P',
      'bigint',
      'if (!p.q) return 0n; const v = p.q.x; await wait(); return v;',
      'result === old(p.q ? p.q.x : 0n)',
    ],
    ['xs: bigint[] | null', 'number', 'if (!xs) return -1; const n = xs.length; await wait(); return n;', long],
    ['xs: bigint[] | null', 'number', 'if (!xs) return -1; await wait(); return xs.length;', 'result >= -1'],
    ['k: bigint', 'bigint', 'await wait(); const p = maybe(k); return p ? p.id : 0n;', 'k <= 0n || result === k'],
  ])('f(%s): %s { %s } verifies', async (...args) => {
    expect(await run(...args)).toEqual({ ok: true, messages: [] });
  });
  test.each([
    ['p: P', 'bigint', 'if (!p.q) return 0n; await wait(); return p.q.x;', 'true', 'p.q can be null'],
    [
      'xs: bigint[] | null',
      'number',
      'if (!xs) return -1; await wait(); return xs.length;',
      long,
      'Postcondition failed',
    ],
    [
      'xs: (P | null)[]',
      'bigint',
      'if (!xs.length || !xs[0]) return 0n; await wait(); return xs.length ? xs[0].id : 0n;',
      'true',
      'can be null',
    ],
    [
      'xs: bigint[] | null',
      'number',
      'const ys = xs ?? []; await wait(); return ys.length;',
      'true',
      'ys is unsupported here',
    ],
    ['k: bigint', 'bigint', 'const p = maybe(k); await wait(); return p ? p.id : 0n;', 'true', 'p is unsupported here'],
    ['k: bigint', '{ id: bigint } | null', 'await wait(); return null;', 'true', 'An async function can only return'],
  ])('f(%s): %s { %s } fails', async (param, result, body, post, message) => {
    const { ok, messages } = await run(param, result, body, post);
    expect(ok).toBe(false);
    expect(messages.join('\n')).toContain(message);
  });
});
