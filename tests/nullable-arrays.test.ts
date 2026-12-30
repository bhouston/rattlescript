import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { compile, verify } from '../packages/core/src/verify.js';

const root = mkdtempSync(join(tmpdir(), 'verifyscript-nullable-arrays-'));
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
    ['xs: unknown[][] | null', 'number', 'return 0;'],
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

describe('the range of the elements', () => {
  const range = `import type { int, uint8 } from '@verifyscript/core';
interface Q { v: uint8 }
interface N { q: Q | null }
`;
  // The type of the parameter, what holds for each element, a type that says less if TypeScript allows such a call, and
  // values within and outside.
  const forms: [string, string, string, string, string][] = [
    ['x: readonly uint8[] | null', 'v <= 255', 'readonly int[]', '[3]', '[300]'],
    ['x: readonly uint8[] | undefined', 'v <= 255', 'readonly int[]', '[3]', '[300]'],
    ['x?: readonly uint8[]', 'v <= 255', 'readonly int[]', '[3]', '[300]'],
    ['x?: readonly uint8[] | null', 'v <= 255', 'readonly int[]', '[3]', '[300]'],
    ['x: uint8[] | null', 'v <= 255', 'int[]', '[3]', '[300]'],
    ['x: ReadonlyArray<uint8> | null', 'v <= 255', 'readonly int[]', '[3]', '[300]'],
    ['x: (uint8 | null)[] | null', 'v === null || v <= 255', '(int | null)[]', '[null, 3]', '[null, 300]'],
    ['x?: readonly (uint8 | null)[]', 'v === null || v <= 255', 'readonly (int | null)[]', '[null, 3]', '[300]'],
    ['x: (1 | 2)[] | null', 'v === 1 || v === 2', '', '[1, 2]', '[3]'],
    ['x?: readonly (1 | 2)[]', 'v === 1 || v === 2', '', '[1, 2]', '[3]'],
    ["x: ('a' | 'b')[] | null", "v === 'a' || v === 'b'", '', '["a"]', '["c"]'],
    ['x: readonly Q[] | null', 'v.v <= 255', 'readonly { v: int }[]', '[{ v: 3 }]', '[{ v: 300 }]'],
    [
      'x: readonly (Q | null)[] | null',
      'v === null || v.v <= 255',
      'readonly { v: int }[]',
      '[null, { v: 3 }]',
      '[null, { v: 300 }]',
    ],
    [
      'x?: readonly (N | null)[]',
      'v === null || v.q === null || v.q.v <= 255',
      'readonly { q: { v: int } | null }[]',
      '[null, { q: null }, { q: { v: 3 } }]',
      '[{ q: { v: 300 } }]',
    ],
  ];
  test.each(forms)('%s', async (param, holds, wide, within, outside) => {
    const nil = param.endsWith('| null');
    const type = param.replace(/^x\??: /, '');
    const { verified, messages } = await check(`${range}/** @ensures true */
export function g(${param}): boolean { return !x; }
/** @ensures result */
export function f(${param}): boolean { return !x || x.every((v) => ${holds}); }
/** @ensures true */
export function same(x: ${type}): boolean { return g(x); }
${wide && `/** @ensures true */\nexport function wide(x: ${wide}): boolean { return g(x); }`}
/** @ensures true */
export function none(): boolean { return g(${nil ? 'null' : 'undefined'}); }`);
    expect(messages).toEqual(wide ? ['Precondition failed calling g'] : []);
    expect(verified).toEqual(['g', 'f', 'same', 'none']);

    const { f } = await load(`${range}export function f(${param}): boolean { return !x; }`);
    const run = (text: string) => f(JSON.parse(text.replace(/(\w+):/g, '"$1":')));
    expect(run(within)).toBe(false);
    expect(() => run(outside)).toThrow('precondition failed');
    if (nil) expect(f(null)).toBe(true);
    else expect(() => f(null)).toThrow('invalid argument x');
    if (/^x\?|undefined/.test(param)) expect(f()).toBe(true);
    else expect(() => f()).toThrow('invalid argument x');
  });

  test('of an object in an object that can be missing', async () => {
    const { f } = await load(
      `${range}export function f(x: N | null): boolean { return x === null || x.q === null || x.q.v < 3; }`,
    );
    expect([f(null), f({ q: null }), f({ q: { v: 3 } })]).toEqual([true, true, false]);
    expect(() => f({ q: { v: 300 } })).toThrow('precondition failed');
  });

  test('of a result', async () => {
    const result = (arg: string) =>
      check(`${range}/** @ensures true */
export function f(x: ${arg}): readonly uint8[] | null { return x; }`);
    expect(await result('readonly uint8[] | null')).toEqual({ verified: ['f'], messages: [] });
    expect((await result('readonly int[] | null')).messages).toEqual(['Return type invariant failed: uint8[]']);
  });
});

test('isolated mode takes an array of numbers that can be missing', async () => {
  const run = (post: string) =>
    verify(
      [
        save(
          `/** @param {readonly number[]|undefined} a
 * @returns {number}
 * @ensures ${post} */
export function f(a) { return a === undefined ? -1 : a.length; }`,
          '.js',
        ),
      ],
      { isolated: true, numericMode: 'float64' },
    );
  expect(await run('a === undefined || result === a.length')).toMatchObject({ verified: ['f'], diagnostics: [] });
  expect((await run('result >= 0')).diagnostics.map((d) => d.message)).toEqual(['Postcondition failed']);
});

test('a default cannot break the element type of an array that can be null', async () => {
  const body = 'xs !== null && xs.length > 0 ? xs[0]! : 0';
  const inFunction = await check(`import { type uint8 } from '@verifyscript/core';
/** @ensures result <= 255 */
export function f(xs: readonly uint8[] | null = [300]): number { return ${body}; }`);
  expect(inFunction.verified).toEqual([]);
  expect(inFunction.messages.join()).toContain('Parameter defaults must be closed constant expressions');
  const inMethod = await check(`import { type uint8 } from '@verifyscript/core';
export class V {
  /** @ensures result <= 255 */
  f(xs: readonly uint8[] | null = [300]): number { return ${body}; }
}`);
  expect(inMethod.verified).toEqual([]);
  expect(inMethod.messages).toHaveLength(1);
});

test('a name of an array that can be null can mean another array in a later block', async () => {
  const { verified, messages } = await check(`
export function f(ys: readonly number[] | null, c: boolean): number {
  if (c) { const xs = ys?.map((y) => y + 1); return xs ? xs.length : 0; }
  const xs = [1, 2];
  return xs.length;
}
export function wrong(ys: readonly number[] | null, c: boolean): number {
  if (c) { const xs = [1, 2]; return xs.length; }
  const xs = ys?.map((y) => y + 1);
  return xs!.length;
}`);
  expect(verified).toEqual(['f']);
  expect(messages).toEqual(['xs can be undefined']);
});

test('a shorthand field takes an array that can be null', async () => {
  const head = `interface Lists { readonly a: readonly number[] | null }
interface Full { readonly a: readonly number[] }
/** @ensures (result === -1) === (l.a === null) */
export function size(l: Lists): number { return l.a ? l.a.length : -1; }
`;
  const can = 'result.a === null || result.a.length >= ';
  const forms: [name: string, params: string, result: string, code: string, right: string, wrong: string][] = [
    ['returned', 'a: readonly number[] | null', 'Lists', 'return { a };', `${can}0`, 'result.a !== null'],
    ['pattern', 'o: Lists', 'Lists', 'const { a } = o; return { a };', `${can}0`, 'result.a !== null'],
    [
      'argument',
      'a: readonly number[] | null',
      'number',
      'return size({ a });',
      'a !== null || result === -1',
      'result !== -1',
    ],
    [
      'local',
      'c: boolean',
      'Lists',
      'const a: readonly number[] | null = c ? [1] : null; return { a };',
      `${can}1`,
      `${can}2`,
    ],
    [
      'tested',
      'a: readonly number[] | null',
      'Full',
      'if (a) return { a }; return { a: [] };',
      'result.a.length >= 0',
      'result.a.length >= 1',
    ],
    // The proof in the first branch does not hold after it.
    [
      'branch',
      'a: readonly number[] | null, b: boolean',
      'Lists',
      'if (b) { if (a) return { a }; return { a: [1] }; } return { a };',
      '!b || result.a !== null',
      'result.a !== null',
    ],
  ];
  const { verified, messages } = await check(
    head +
      forms
        .flatMap(([name, params, result, code, right, wrong]) => [
          `/** @ensures ${right} */\nexport function ${name}(${params}): ${result} { ${code} }`,
          `/** @ensures ${wrong} */\nexport function ${name}Wrong(${params}): ${result} { ${code} }`,
        ])
        .join('\n'),
  );
  expect(verified.toSorted()).toEqual(['size', ...forms.map(([name]) => name)].toSorted());
  expect(messages).toEqual(forms.map(() => 'Postcondition failed'));
});

test.each(['null', 'undefined'])('read an array that can be %s on a call result', async (absent) => {
  const source = `interface Box { readonly items: readonly number[] | null }
/** @ensures (result.items === null) === x */
export function make(x: boolean): Box { return { items: x ? null : [1] }; }
/** @ensures x === (result === -1) */
export function local(x: boolean): number { const t = make(x).items; return t?.length ?? -1; }
/** @ensures x === (result === -1) */
export function chain(x: boolean): number { return make(x).items?.length ?? -1; }
/** @ensures result !== -1 */
export function wrongLocal(x: boolean): number { const t = make(x).items; return t?.length ?? -1; }
/** @ensures result === -1 */
export function wrongChain(x: boolean): number { return make(x).items?.length ?? -1; }
export function unguarded(x: boolean): number { return make(x).items!.length; }`;
  const { verified, messages } = await check(source.replaceAll('null', absent));
  expect(messages.toSorted()).toEqual(['Postcondition failed', 'Postcondition failed', `items can be ${absent}`]);
  expect(verified.toSorted()).toEqual(['chain', 'local', 'make']);
});

test('an argument coalesces a missing array to null', async () => {
  const code = (value: number) => `/** @ensures result === (xs?.length ?? 7) */
function len(xs: readonly bigint[] | null): number {return xs?.length ?? 7;}
/** @ensures result === (xs?.length ?? ${value}) */
function probe(xs?: readonly bigint[] | null): number {return len(xs ?? null);}`;
  expect((await verify([save(code(7))])).verified).toContain('probe');
  expect((await verify([save(code(0))])).diagnostics[0]?.message).toContain('Postcondition failed');
});

test.each(['null', 'undefined'])('scalar element aliases preserve %s', async (missing) => {
  const union = `bigint | ${missing}`;
  const file = save(`export type Imported = ${union};`);
  const name = `./${basename(file, '.ts')}.js`;
  for (const element of [`(${union})`, 'Maybe', 'Imported']) {
    const xs = `xs: readonly ${element}[]`;
    const { verified, messages } = await check(`import type { Imported } from '${name}';
type Maybe = ${union};
/** @ensures result >= 0 */
export function size(${xs}): number { return xs.length; }
/** @requires xs.length > 0
 * @ensures result === (xs[0] ?? 0n) */
export function first(${xs}): bigint { return xs[0] ?? 0n; }
/** @requires xs.length > 0
 * @ensures xs[0] !== ${missing} */
export function wrong(${xs}): number { return xs.length; }
/** @requires xs.length > 0 */
export function unsafe(${xs}): bigint { return xs[0]!; }`);
    expect(verified.toSorted()).toEqual(['first', 'size']);
    expect(messages.toSorted()).toEqual(['Postcondition failed', `The value can be ${missing}`]);
  }
});

describe('an array in an object that can be missing', () => {
  const holders = `interface O { readonly xs: readonly bigint[]; readonly ys?: readonly bigint[]; readonly n: number }
interface P { readonly is?: readonly I[]; readonly o?: O }
/** @ensures o === undefined ? result === -1 : result === o.xs.length */
export function lengthOf(o?: O): number { return o === undefined ? -1 : o.xs.length; }
/** @ensures o !== undefined || result === false */
export function allowed(x: bigint, o?: { readonly ys?: readonly bigint[] }): boolean {
  return o !== undefined && o.ys ? o.ys.includes(x) : false;
}
`;
  test.each([
    ['o?: O', 'return o ? o.xs.length : 0;', 'result === (o === undefined ? 0 : o.xs.length)', true],
    ['o?: O', 'return o ? o.xs.length : 0;', 'result === 0', false],
    ['o?: O', 'return o!.xs.length;', 'true', false],
    ['o?: O', 'return o ? o.ys!.length : 0;', 'true', false],
    ['o?: O', 'return o && o.ys ? o.ys.length : 0;', 'o !== undefined || result === 0', true],
    ['o: O | null, p: O | null', 'return p ? o!.xs.length : 0;', 'true', false],
    [
      'o: O | null',
      'if (o === null) return 0; const { xs } = o; return xs.length;',
      'o === null || result === o.xs.length',
      true,
    ],
    [
      'o: O | null',
      'let n = 0; if (o) for (const x of o.xs) n++; return n;',
      'o === null || result === o.xs.length',
      true,
    ],
    ['o: O | null', 'let n = 0; for (const x of o!.xs) n++; return n;', 'true', false],
    [
      'p?: P',
      'return p !== undefined && p.is && p.is.length > 0 ? p.is[0]!.id : 0;',
      'p !== undefined || result === 0',
      true,
    ],
    ['p?: P', 'return p!.is!.length;', 'true', false],
    ['p: P', 'return p.o ? p.o.xs.length : 0;', 'true', false],
    ['xs: readonly bigint[]', 'return lengthOf({ xs, n: 1 });', 'result === xs.length', true],
    ['x: bigint', 'return lengthOf() + lengthOf(undefined);', 'result === -2', true],
    ['x: bigint', 'return lengthOf();', 'result >= 0', false],
    ['x: bigint', 'return allowed(x) || allowed(x, {}) ? 1 : 0;', 'result === 0', false],
    ['x: bigint', 'return allowed(x) || allowed(x, undefined) ? 1 : 0;', 'result === 0', true],
    ['x: bigint, ys: readonly bigint[]', 'return allowed(x, { ys }) ? 1 : 0;', 'result === 0', false],
  ])('f(%s) { %s } with %s', async (param, body, post, ok) => {
    const { verified, messages } = await check(
      `${types}${holders}/** @ensures ${post} */\nexport function f(${param}): number { ${body} }`,
    );
    expect({ ok: verified.includes('f'), messages }).toMatchObject({ ok });
    if (ok) expect(messages).toEqual([]);
  });

  test('a contract that reads the array needs a test of the object', async () => {
    const claim = (post: string) =>
      check(`${types}${holders}/** @ensures ${post} */\nexport function f(o?: O): number { return 0; }`);
    expect((await claim('o === undefined || o.xs.length >= 0')).verified).toContain('f');
    expect((await claim('o!.xs.length >= 0')).verified).not.toContain('f');
  });
});

test('a checked export reads an array only in an object that is there', async () => {
  const { f } = await load(`import type { uint8 } from '@verifyscript/core';
/** @ensures result >= 0 */
export function f(o?: { readonly xs: readonly uint8[]; readonly ys?: readonly uint8[] }): number { return o ? o.xs.length + (o.ys ? o.ys.length : 0) : 0; }`);
  expect([f(), f({ xs: [] }), f({ xs: [1], ys: [2] })]).toEqual([0, 0, 2]);
  expect(() => f({ xs: [300] })).toThrow('precondition failed');
  expect(() => f({ xs: [], ys: [300] })).toThrow('precondition failed');
  expect(() => f(null)).toThrow('invalid argument o');
});

test('isolated mode creates an object with a constructor that keeps an array (#2057)', async () => {
  const run = async (
    body: string,
    post = 'Object.is(result.s, s)',
    store = 'this.d = d;',
    more = '',
    type = 'number[] | null',
  ) => {
    const { verified, diagnostics } = await verify(
      [
        save(
          `class Dec {
  /** @param {number} s
   * @param {${type}} d
   * @param {readonly string[]} [t] */
  constructor(s, d, t) { this.s = s; ${store} this.t = t; }
  ${more}
}
/** @param {number} s
 * @param {readonly number[]} xs
 * @returns {Dec}
 * @ensures ${post} */
export function f(s, xs) { ${body} }`,
          '.js',
        ),
      ],
      { isolated: true, numericMode: 'float64' },
    );
    return verified.includes('f') ? 'verified' : diagnostics.map((d) => d.message).join('\n');
  };
  for (const args of ['null', '[]', 'null, undefined', 'null, []'])
    expect(await run(`return new Dec(s, ${args});`)).toBe('verified');
  expect(await run('return new Dec(s, null);', 'result.s === 1')).toBe('Postcondition failed');
  // Nothing checks an element against the type of the parameter.
  for (const [type, value] of [
    ['readonly number[]', "['a']"],
    ['readonly number[]', '[1]'],
    ['readonly number[]', '[1n]'],
    ['readonly number[]', '[/a/]'],
    ['readonly int[]', '[1.5]'],
    ['readonly uint8[] | null', '[300]'],
    ["readonly ('a' | 'b')[]", "['c']"],
  ] as const)
    expect(await run(`return new Dec(s, ${value});`, 'true', undefined, undefined, type)).toContain(
      'The constructor only keeps d',
    );
  for (const value of ['[]', "['a']"])
    expect(await run(`const o = new Dec(s, ${value}); o.s = o.d[0]; return o;`, 'true')).not.toBe('verified');
  expect(await run('return new Dec(s, []);', 'true', undefined, undefined, 'readonly uint8[]')).toContain(
    'whose element type has a range',
  );
  expect(await run('return new Dec(s, []);', 'true', undefined, undefined, 'readonly [number, number]')).not.toBe(
    'verified',
  );
  // The object would share the array with other code.
  expect(await run('return new Dec(s, xs);')).toContain('The constructor only keeps d');
  expect(await run('return new Dec(s, undefined);')).toBe('Expected every argument of Dec');
  // Nothing is known about the array after the constructor.
  expect(await run('return new Dec(s, null);', 'result.d === null')).not.toBe('verified');
  expect(await run('return new Dec(s, null);', undefined, 'this.d = d; this.n = d.length;')).not.toBe('verified');
  const used = '/** @type {number[] | null} */ this.d = d; if (d) this.s = d.length;';
  expect(await run('return new Dec(s, null);', 'true', used)).not.toBe('verified');
  const setter = 'set d(v) { this.s = 1; }';
  expect(await run('return new Dec(s, null);', undefined, 'this.d = d;', setter)).not.toBe('verified');
});
