import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { compile, verify } from '../packages/core/src/verify.js';
import { runCases, type Case } from './record-cases.js';

// New arrays of objects, and names for them, where an element can be null or undefined.
const dir = mkdtempSync(join(tmpdir(), 'verifyscript-nullable-storage-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let count = 0;
const save = (source: string) => {
  const file = join(dir, `m${count++}.ts`);
  writeFileSync(file, head + source);
  return file;
};

const head = `/// <reference lib="es2023" />
import { ensures, invariant, requires, type int, type uint8 } from '@verifyscript/core';
type I = { readonly id: int; readonly n?: string };
type B = { readonly v: uint8 };
type W = { readonly v: int };
type N = { readonly b: B | null };
type R = { readonly a: number };
type U = (I | undefined)[];
/** @ensures n > 0n ? result === n : result === undefined */
async function later(n: bigint): Promise<bigint | undefined> { return n > 0n ? n : undefined; }
/** @ensures result.length === 2 && result[0] === null && result[1] === n */
async function pair(n: bigint): Promise<(bigint | null)[]> { return [null, n]; }
/** @ensures n > 0n ? result !== null && result.length === 1 : result === null */
function list(n: bigint): bigint[] | null { return n > 0n ? [n] : null; }
`;
const [XS, YS] = ['xs: readonly (I | null)[]', 'ys: readonly (I | null)[]'];
const a = '{ id: 1 }';

/** Each entry has the parameters, the type of the result, the body, a right contract, a wrong one and what breaks it. */
type Row = [params: string, result: string, body: string, right: string, wrong: string, breaks: string];
const cases = (rows: Record<string, Row>): Case[] =>
  Object.entries(rows).flatMap(([name, [params, result, body, right, wrong, breaks]]) => [
    { name: 'right' + name, params, result, body, ensures: right },
    { name: 'wrong' + name, params, result, body, ensures: wrong, breaks },
  ]);

test(
  'a new array can hold elements that are missing',
  () =>
    runCases(
      head,
      cases({
        Compared: [
          XS,
          'boolean',
          'const k = [...xs, null]; return k[0] === k[1];',
          'xs.length !== 0 || !r',
          'r',
          '[[]]',
        ],
        Spread: [
          XS,
          '(I | null)[]',
          'return [...xs, null];',
          'r.length === xs.length + 1 && r[xs.length] === null',
          'r[0] !== null',
          '[[]]',
        ],
        Listed: [
          'p: I | null, q: I',
          '(I | null)[]',
          'return [p, q];',
          'p === null ? r[0] === null : r[0]!.id === p.id',
          'r[0] !== null',
          `[null, ${a}]`,
        ],
        Choice: [
          'c: boolean, q: I',
          '(I | null)[]',
          'return [c ? q : null];',
          'c ? r[0]!.id === q.id : r[0] === null',
          'r[0] === null',
          `[true, ${a}]`,
        ],
        Declared: [
          '',
          '(I | null)[]',
          "const k: (I | null)[] = [{ id: 1 }, null, { id: 2, n: 'x' }]; return k;",
          "r[0]!.id === 1 && r[1] === null && r[2]!.n === 'x'",
          'r[1] !== null',
          '[]',
        ],
        Wider: [
          'xs: readonly I[]',
          '(I | null)[]',
          'return [...xs];',
          'r.every((x) => x !== null)',
          'r.some((x) => x === null)',
          '[[]]',
        ],
        Outside: [
          'xs: readonly I[]',
          'U',
          'return [xs.at(3), undefined];',
          'r[1] === undefined && (xs.length > 3 || r[0] === undefined)',
          'r[0] !== undefined',
          '[[]]',
        ],
        Pushed: [
          XS,
          '(I | null)[]',
          'const k: (I | null)[] = []; for (const x of xs) if (x === null || x.id > 3) k.push(x); return k;',
          'r.every((x) => x === null || x.id > 3)',
          'r.every((x) => x !== null)',
          '[[null]]',
        ],
        PushedNone: [
          'xs: readonly I[]',
          'boolean',
          'const k: (I | null)[] = [null]; k.push(null, { id: 4 }); return k[0] === null && k[1] === null && k[2]!.id === 4;',
          'r',
          '!r',
          '[[]]',
        ],
        Narrowed: [
          XS,
          'I[]',
          'const k: I[] = []; for (const x of xs) if (x !== null) k.push(x); return k;',
          'xs.length > 0 || r.length >= 0',
          'r.length === xs.length',
          '[[null]]',
        ],
        Mapped: [
          XS,
          '(I | null)[]',
          'return xs.map((x) => (x ? { id: x.id > 5 ? 5 : x.id } : null));',
          'r.length === xs.length && r.every((y, i) => xs[i] === null ? y === null : y!.id <= 5)',
          'r.every((y) => y !== null)',
          '[[null]]',
        ],
        MappedSame: [
          XS,
          '(I | null)[]',
          'return xs.map((x) => x);',
          'r.every((y, i) => (y === null) === (xs[i] === null))',
          'r.every((y) => y !== null)',
          '[[null]]',
        ],
      }),
    ),
  400_000,
);

test(
  'filter, slice, find and at work on new arrays with elements that are missing',
  () =>
    runCases(
      head,
      cases({
        Filter: [
          XS,
          '(I | null)[]',
          'return [...xs.filter((x) => x !== null && x.id > 0), { id: 4 }];',
          'r.every((x) => x !== null && x.id > 0)',
          'r.every((x) => x !== null && x.id > 4)',
          '[[]]',
        ],
        FilterNew: [
          XS,
          'I[]',
          'const k = [...xs, null]; return k.filter((x) => x !== null);',
          'r.length <= xs.length + 1',
          'r.length === xs.length',
          '[[null]]',
        ],
        Slice: [
          XS,
          '(I | null)[]',
          'const k: (I | null)[] = [null, ...xs]; return k.slice(0, 1);',
          'r.length === 1 && r[0] === null',
          'r.length === 1 && r[0] !== null',
          '[[]]',
        ],
        Find: [
          `${XS}, k: int`,
          'I | null',
          'const all = [...xs, null, { id: k }]; return all.find((x) => x?.id === k) ?? null;',
          'r === null || r.id === k',
          'r === null',
          '[[], 3]',
        ],
        At: [XS, 'boolean', 'const all = [...xs, null]; return all.at(-1) === null;', 'r', '!r', '[[]]'],
        Some: [
          XS,
          'boolean',
          'const all = [...xs, { id: 3 }]; return all.some((x) => x !== null && x.id === 3);',
          'r',
          '!r',
          '[[]]',
        ],
      }),
    ),
  400_000,
);

test(
  'a let can move to an object that is missing',
  () =>
    runCases(head, [
      {
        name: 'rightMove',
        params: `${XS}, ${YS}`,
        requires: 'xs.length > 0',
        result: 'int',
        ensures: 'true',
        body: 'let best: I | null = xs[0]!; for (const y of ys) { if (y !== null && (best === null || y.id > best.id)) best = y; } return best === null ? 0 : best.id;',
      },
      {
        name: 'wrongMove',
        params: `${XS}, ${YS}`,
        requires: 'xs.length > 0',
        result: 'int',
        ensures: 'true',
        body: 'let best: I | null = xs[0]!; for (const y of ys) best = y; return best!.id;',
        breaks: '[[null], []]',
      },
      {
        name: 'rightMoveNull',
        params: 'xs: readonly I[]',
        requires: 'xs.length > 0',
        result: 'I | null',
        ensures: 'r === null',
        body: 'let best: I | null = xs[0]!; best = null; return best;',
      },
      {
        name: 'rightMoveNew',
        params: 'xs: readonly I[]',
        requires: 'xs.length > 0',
        result: 'I | null',
        ensures: 'r !== null && r.id === 3',
        body: 'let best: I | null = xs[0]!; best = null; best = { id: 3 }; return best;',
      },
      {
        name: 'wrongMoveNew',
        params: 'xs: readonly I[]',
        requires: 'xs.length > 0',
        result: 'I | null',
        ensures: 'r !== null',
        body: 'let best: I | null = xs[0]!; best = { id: 3 }; best = null; return best;',
        breaks: `[[${a}]]`,
      },
      {
        name: 'rightMoveFromNull',
        params: 'xs: readonly I[]',
        result: 'I | null',
        ensures: 'r === null || r.id > 0',
        body: 'let best: I | null = null; for (const x of xs) { invariant(best !== undefined && (best === null || best.id > 0)); if (x.id > 0) best = x; } return best;',
      },
      {
        name: 'wrongMoveFromNull',
        params: 'xs: readonly I[]',
        result: 'I | null',
        ensures: 'r === null || r.id > 1',
        body: 'let best: I | null = null; for (const x of xs) { invariant(best !== undefined && (best === null || best.id > 0)); if (x.id > 0) best = x; } return best;',
        breaks: `[[${a}]]`,
      },
      {
        name: 'wrongReadFromNull',
        params: 'xs: readonly I[]',
        result: 'int',
        ensures: 'true',
        body: 'let best: I | null = null; for (const x of xs) best = x; return best!.id;',
        breaks: '[[]]',
      },
    ]),
  400_000,
);

test('sorting needs elements that are there', async () => {
  const sorted = (xs: string) => `/** @ensures result.length <= xs.length */
export function f(xs: readonly (R | null)[]): R[] { return ${xs}.toSorted((a, b) => a.a - b.a); }`;
  const right = await verify([save(sorted('xs.filter((x) => x !== null)'))]);
  expect(right).toMatchObject({ diagnostics: [] });
  expect(right.verified).toContain('f');
  const wrong = await verify([
    save('export function f(xs: readonly (R | null)[]): (R | null)[] { return xs.toSorted((a, b) => a!.a - b!.a); }'),
  ]);
  expect(wrong.verified).not.toContain('f');
  expect(wrong.diagnostics.map((d) => d.message)).toEqual([expect.stringContaining('Expected toSorted(')]);
});

test.each([
  [
    'the elements of a new array',
    'xs: readonly W[]',
    '(B | null)[]',
    'return xs.map((x) => (x.v >= 0 && x.v <= 255 ? { v: x.v } : null));',
    'return xs.map((x) => (x.v >= 0 ? { v: x.v } : null));',
  ],
  [
    'an object in a literal',
    'k: uint8, w: int',
    '(B | null)[]',
    'return [null, { v: k }];',
    'return [null, { v: w }];',
  ],
  [
    'a pushed object',
    'k: uint8, w: int',
    '(B | null)[]',
    'const r: (B | null)[] = [null]; r.push({ v: k }); return r;',
    'const r: (B | null)[] = [null]; r.push({ v: w }); return r;',
  ],
  [
    'an object in a pushed one',
    'k: uint8, w: int',
    '(N | null)[]',
    'const r: (N | null)[] = [null]; r.push({ b: null }, { b: { v: k } }); return r;',
    'const r: (N | null)[] = [null]; r.push({ b: { v: w } }); return r;',
  ],
  [
    'a moved object',
    'b: B, k: uint8, w: int',
    'B | null',
    'const xs = [b]; let r: B | null = xs[0]!; r = { v: k }; return r;',
    'const xs = [b]; let r: B | null = xs[0]!; r = { v: w }; return r;',
  ],
])('the range of the fields: %s', async (_, params, result, right, wrong) => {
  const run = async (body: string) => {
    const { verified, diagnostics } = await verify([save(`export function f(${params}): ${result} { ${body} }`)]);
    return { ok: verified.includes('f'), messages: diagnostics.map((d) => d.message) };
  };
  expect(await run(right)).toEqual({ ok: true, messages: [] });
  expect(await run(wrong)).toEqual({ ok: false, messages: ['Type invariant failed: uint8'] });
});

test.each([
  [
    'a missing element in an array of others',
    XS,
    'I[]',
    'const k: I[] = []; for (const x of xs) k.push(x!); return k;',
    'can be null',
  ],
  ['a missing parameter', 'p: I | null', 'I[]', 'return [p!];', 'p can be null'],
  [
    'an array without a type',
    '',
    'number',
    'const k = [null, { id: 1 }]; return k.length;',
    'Expected an object of an array',
  ],
])('refuses %s', async (_, params, result, body, message) => {
  const { verified, diagnostics } = await verify([save(`export function f(${params}): ${result} { ${body} }`)]);
  expect(verified).not.toContain('f');
  expect(diagnostics.map((d) => d.message).join('\n')).toContain(message);
});

// A value of Promise.all can be missing itself, or an array with elements that can be.
const later = async (params: string, type: string, body: string, post = 'true') => {
  const { verified, diagnostics } = await verify([
    save(`/** @ensures ${post} */\nexport async function f(${params}): Promise<${type}> { ${body} }`),
  ]);
  return { ok: verified.includes('f'), messages: diagnostics.map((d) => d.message) };
};
test.each([
  [
    'n: bigint',
    'bigint',
    'const [a, b] = await Promise.all([later(n), later(1n)]); return a ?? 0n;',
    'result === (n > 0n ? n : 0n)',
  ],
  [
    'n: bigint',
    'boolean',
    'const [a] = await Promise.all([pair(n), later(n)]); return a[0] === null && a[1] === n;',
    'result',
  ],
  [
    'xs: readonly bigint[]',
    'boolean',
    'const ys = await Promise.all(xs.map((x) => later(x))); return ys.every((y) => y === undefined || y > 0n);',
    'result',
  ],
  [
    'xs: readonly (I | null)[]',
    'number',
    'const n = xs.length; const ys = await Promise.all(xs.map((x) => later(x ? 1n : 0n))); return ys.length - n;',
    'result === 0',
  ],
  [
    'xs?: readonly bigint[]',
    'boolean',
    'if (!xs) return true; const n = xs.length; const ys = await Promise.all(xs.map((x) => later(x))); return ys.length === n;',
    'result',
  ],
])('Promise.all with missing values: f(%s): %s { %s }', async (params, type, body, post) => {
  expect(await later(params, type, body, post)).toEqual({ ok: true, messages: [] });
  expect(await later(params, type, body, `!(${post})`)).toEqual({ ok: false, messages: ['Postcondition failed'] });
});
test.each([
  ['n: bigint', 'bigint', 'const [a] = await Promise.all([later(n)]); return a!;', 'a can be undefined'],
  ['n: bigint', 'bigint', 'const [a] = await Promise.all([pair(n)]); return a[0]!;', 'The value can be null'],
  [
    'xs: readonly bigint[]',
    'bigint',
    'const ys = await Promise.all(xs.map((x) => later(x))); return ys.length > 0 ? ys[0]! : 0n;',
    'The value can be undefined',
  ],
  [
    'xs: readonly (I | null)[]',
    'number',
    'const ys = await Promise.all(xs.map((x) => later(BigInt(x!.id)))); return 0;',
    'can be null',
  ],
  [
    'xs?: readonly bigint[]',
    'number',
    'const ys = await Promise.all(xs!.map((x) => later(x))); return 0;',
    'xs can be undefined',
  ],
  ['n: bigint', 'number', 'const [a] = await Promise.all([list(n)]); return 0;', 'Unsupported value of Promise.all'],
])('Promise.all cannot hide a missing value: f(%s): %s { %s }', async (params, type, body, message) => {
  const { ok, messages } = await later(params, type, body);
  expect(ok).toBe(false);
  expect(messages.join('\n')).toContain(message);
});

// Other code can put null in an array or change an object of it while an async function waits.
test.each([
  ['const k = [...xs, null]; const t = k[0] === null; await later(1n); return (k[0] === null) === t;', 'so k is'],
  ['const a = xs[0]; const t = a === null; await later(1n); return (a === null) === t;', 'so a is'],
  ['let b: M | null = null; b = xs[0]!; const t = b.v; await later(1n); return b.v === t;', 'so b is'],
  ['const t = xs[0] === null; await later(1n); return xs.length === 0 || (xs[0] === null) === t;', 'Postcondition'],
  [
    'const n = xs.slice().some((x) => x === null); await later(1n); return xs.slice().some((x) => x === null) === n;',
    'Postcondition',
  ],
])('an await forgets which elements are missing: %s', async (body, message) => {
  const source = `type M = { v: bigint };
/** @requires xs.length > 0 && xs[0] !== null
 * @ensures result */
export async function f(xs: (M | null)[]): Promise<boolean> { ${body} }`;
  const { verified, diagnostics } = await verify([save(source)]);
  expect(verified).not.toContain('f');
  expect(diagnostics.map((d) => d.message).join('\n')).toContain(message);
});

test('checked exports give new arrays with missing elements', async () => {
  const { outputs, diagnostics } = await compile(
    [
      save(`/** @ensures result.length === xs.length + 1 */
export function f(xs: readonly (B | null)[]): (B | null)[] { return [...xs, null]; }
/** @requires xs.length > 0 */
export function g(xs: readonly B[]): B | null { let b: B | null = xs[0]!; b = null; return b; }`),
    ],
    { checkedExports: true },
  );
  expect(diagnostics).toEqual([]);
  const { f, g } = await import('data:text/javascript,' + encodeURIComponent(outputs[0]!.javascript));
  expect([f([]), f([null, { v: 3 }]), g([{ v: 3 }])]).toEqual([[null], [null, { v: 3 }, null], null]);
  expect(() => f([{ v: 300 }])).toThrow('precondition failed');
  expect(() => f([undefined])).toThrow('invalid argument xs');
});
