import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { compile, verify, type Options } from '../packages/core/src/verify.js';
import { expectProofPair } from './proof-pair.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-arrays-of-records-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let count = 0;
function save(source: string, ext = 'ts') {
  const path = join(dir, `case${count++}.${ext}`);
  writeFileSync(path, source);
  return path;
}
const prelude = `import { decreases, ensures, forall, invariant, requires, type int, type uint8 } from '@verifyscript/core';
interface S { readonly a: int; readonly b: int }
interface Item { readonly price: int; readonly name: string; readonly on: boolean; readonly w: number; readonly pos: { readonly x: int }; readonly note?: string; readonly alt: int | null }
function one(p: S): int { ensures((r: int) => r === p.a); return p.a; }
function first(xs: readonly S[]): int { requires(xs.length > 0); ensures((r: int) => r === xs[0].a); return xs[0].a; }
function other(xs: readonly { readonly a: uint8 }[]): int { return xs.length; }
function maybe(xs: readonly { readonly a: int; readonly n?: int }[]): int { return xs.length; }
function same<T>(x: T): T { return x; }
`;
const check = (body: string, options?: Options) => verify([save(prelude + body)], options);
const load = (js: string) => import(/* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(js));

/** Each function is right for all inputs, or wrong for one that a comment gives. */
test('true contracts verify and false ones do not', async () => {
  const xs = 'xs: readonly S[]';
  const items = 'xs: readonly Item[]';
  const cases: [name: string, params: string, result: string, requires: string, ensures: string, body: string][] = [
    [
      'right0',
      `${xs}, i: int`,
      'int',
      '0 <= i && i < xs.length',
      'r === xs[i].a',
      'let j = i; const it = xs[j]; j = 0; return it.a;',
    ],
    [
      'right1',
      xs,
      'boolean',
      'true',
      'r === xs.some((x) => x.a === 3)',
      'for (const { a } of xs) if (a === 3) return true; return false;',
    ],
    [
      'right2',
      xs,
      'boolean',
      'true',
      'r === forall(0, xs.length, (i) => xs[i].a > xs[i].b)',
      'return xs.every(({ a, b }) => a > b);',
    ],
    [
      'right3',
      xs,
      'int',
      'true',
      'r === -1 || xs[r].a === 3',
      'for (const [i, { a: n }] of xs.entries()) if (n === 3) return i; return -1;',
    ],
    [
      'right4',
      xs,
      'readonly int[]',
      'true',
      'r.length === xs.length && r.every((v, i) => v === xs[i].a)',
      'return xs.map((x) => x.a);',
    ],
    ['right5', xs, 'boolean', 'xs.length > 0', 'r', 'return first(xs) === one(xs[0]);'],
    ['right6', items, 'int', 'xs.length > 0', 'r === xs[0].pos.x', 'const { pos: { x } } = xs[0]; return x;'],
    [
      'right7',
      items,
      'string',
      'xs.length > 0',
      'xs[0].note !== undefined || r === "none"',
      'return xs[0].note ?? "none";',
    ],
    [
      'right8',
      items,
      'boolean',
      'true',
      'r === xs.every((x) => x.on)',
      'for (const x of xs) { if (x.on) continue; return false; } return true;',
    ],
    [
      'right9',
      xs,
      'int',
      'true',
      'r === xs.length',
      'const n = xs.length; for (let i = 0, m = xs.length; i < m; i++) { if (xs[i].a === 3) return n; } return n;',
    ],
    // Two patterns in one scope must not contradict each other.
    ['wrong15', items, 'int', 'xs.length > 1', 'r === 2', 'const { price } = xs[0]; const { name } = xs[1]; return 1;'],
    // Wrong for an empty array, also where no field is read.
    ['wrong0', xs, 'int', 'true', 'true', 'return xs[0].a;'],
    ['wrong1', xs, 'int', 'true', 'true', 'const {} = xs[0]; return 1;'],
    ['wrong2', items, 'int', 'true', 'true', 'const p = xs[0].pos; return 1;'],
    ['wrong3', xs, 'int', 'true', 'true', 'return one(xs[0]);'],
    ['wrong4', xs, 'boolean', 'true', 'r', 'return xs.some((x) => xs.every((y) => x.a >= y.a));'],
    // The index has its value at the declaration: [{ a: 1, b: 0 }, { a: 2, b: 0 }].
    ['wrong5', xs, 'int', 'xs.length > 1', 'r === xs[1].a', 'let i = 0; const it = xs[i]; i = 1; return it.a;'],
    [
      'wrong6',
      xs,
      'boolean',
      'true',
      'r === xs.some((x) => x.a === 3)',
      'for (const { b: a } of xs) if (a === 3) return true; return false;',
    ],
    ['wrong7', xs, 'int', 'true', 'r === -1 || xs[r].b === 3', 'return xs.findIndex((x) => x.a === 3);'],
    [
      'wrong8',
      xs,
      'boolean',
      'true',
      'r === xs.every((x) => x.a > 0)',
      'for (const x of xs) { if (x.a > 0) break; return false; } return true;',
    ],
    // The inner loop hides the element of the outer one.
    [
      'wrong9',
      `${xs}, ys: readonly S[]`,
      'boolean',
      'true',
      'r',
      'for (const x of xs) for (const x of ys) if (x.a > 0) return false; return true;',
    ],
    // NaN, -0, null and an absent field.
    ['wrong10', items, 'boolean', 'true', 'r', 'return xs.every((x) => x.w === x.w);'],
    ['wrong11', items, 'boolean', 'xs.length > 0 && xs[0].w === 0', 'r', 'return Object.is(xs[0].w, 0);'],
    ['wrong12', items, 'int', 'xs.length > 0', 'r !== 0', 'const it = xs[0]; return it.alt ?? 0;'],
    ['wrong13', items, 'boolean', 'true', 'r', 'return xs.every((x) => x.note === undefined);'],
    ['wrong14', items, 'int', 'xs.length > 0', 'r === xs[0].price', 'return xs[0].pos.x;'],
  ];
  const source = cases.map(
    ([name, params, result, before, after, body]) =>
      `export function ${name}(${params}): ${result} { requires(${before}); ensures((r: ${result}) => ${after}); ${body} }`,
  );
  const report = await check(source.join('\n'));
  expect(report.verified.filter((name) => /^(right|wrong)/.test(name))).toEqual(
    cases.map(([name]) => name).filter((name) => name.startsWith('right')),
  );
});

/** As above. */
test('find, filter and slice give elements of the array', async () => {
  const xs = 'xs: readonly S[]';
  const items = 'xs: readonly Item[]';
  const hit = 'const hit = xs.find((x) => x.a === 3);';
  const kept = 'const ys = xs.filter((x) => x.a > 3);';
  const cases: [name: string, params: string, result: string, ensures: string, body: string][] = [
    ['right0', xs, 'int', 'r === -1 || xs.some((x) => x.a === 3 && x.b === r)', `${hit} return hit ? hit.b : -1;`],
    [
      'right1',
      xs,
      'int',
      'r === 0 || xs.some((x) => x.b === r)',
      `${hit} if (hit === undefined) return 0; return hit.b;`,
    ],
    ['right2', xs, 'int', 'r === 7 || xs.some((x) => x.b === r)', 'return xs.find((x) => x.a === 3)?.b ?? 7;'],
    ['right3', xs, 'boolean', 'r === xs.some((x) => x.a === 3)', `${hit} return hit != null;`],
    ['right4', xs, 'boolean', 'r', `${hit} return hit !== null && !(hit === null);`],
    ['right5', xs, 'boolean', 'r === xs.length > 0', 'return xs[0] !== undefined;'],
    ['right6', xs, 'boolean', 'r === xs.every((x) => x.a !== 3)', 'return !xs.find(({ a }) => a === 3);'],
    ['right7', xs, 'boolean', '(xs.find((x) => x.a === 3) === undefined) === !r', 'return xs.some((x) => x.a === 3);'],
    ['right8', items, 'int | undefined', 'r === undefined || r > 3', 'return xs.find((x) => x.pos.x > 3)?.pos.x;'],
    ['right9', xs, 'boolean', 'r', `${kept} return ys.every((y) => y.a > 3) && ys.length <= xs.length;`],
    ['right10', xs, 'boolean', 'r === xs.some((x) => x.a > 3)', `${kept} return ys.length > 0;`],
    [
      'right11',
      items,
      'string',
      'r === "" || xs.some((x) => x.name === r && x.on)',
      'const ys = xs.filter((x) => x.on); for (const { name } of ys) return name; return "";',
    ],
    [
      'right12',
      items,
      'string | undefined',
      'xs.length === 0 || r === xs[xs.length - 1].note',
      'const ys = xs.slice(-1); return ys.length > 0 ? ys[0].note : undefined;',
    ],
    // The position in a callback is the one in the array that it runs on.
    [
      'right13',
      xs,
      'boolean',
      'r',
      'const ys = xs.slice(1); const zs = ys.filter((y, i) => i === 0); return zs.length === 0 || zs[0].a === xs[1].a;',
    ],
    [
      'right14',
      xs,
      'int',
      'xs.length < 2 || r === xs[1].a',
      'const ys = xs.slice(1); return ys.length > 0 ? first(ys) : 0;',
    ],
    [
      'right15',
      xs,
      'boolean',
      'r',
      'const ys = xs.slice(0, 2); { const xs = ys.slice(1); return xs.length <= 1 && ys.length <= 2; }',
    ],
    // [], [{ a: 3, b: 4 }], [{ a: 1, b: 0 }, { a: 3, b: 0 }] or [{ a: 4, b: 0 }] break these.
    ['wrong0', xs, 'int', 'true', `${hit} return hit!.b;`],
    ['wrong1', xs, 'int', 'true', `const { b } = xs.find((x) => x.a === 3)!; return b;`],
    ['wrong2', xs, 'boolean', 'r', `${hit} return hit !== undefined;`],
    ['wrong3', xs, 'int', 'r === 7 || r === 3', 'return xs.find((x) => x.a === 3)?.b ?? 7;'],
    ['wrong4', xs, 'boolean', 'r', `${hit} return hit === undefined || xs[0].a === 3;`],
    ['wrong5', xs, 'boolean', 'r', `${kept} return ys.length === xs.length;`],
    ['wrong6', xs, 'boolean', 'r', `${kept} return ys.every((y) => y.b > 3);`],
    ['wrong7', xs, 'int', 'true', `${kept} return ys[0].a;`],
    ['wrong8', xs, 'boolean', 'r', 'const ys = xs.slice(1); return ys.length === xs.length - 1;'],
    ['wrong9', xs, 'boolean', 'r', 'const ys = xs.slice(1); return ys.length === 0 || ys[0].a === xs[0].a;'],
    // The variable in the callback has the value of the call.
    [
      'wrong10',
      xs,
      'boolean',
      'r',
      'let n = 3; const p = xs.find((x) => x.a === n); n = 4; return p === undefined || p.a === n;',
    ],
    ['wrong11', items, 'boolean', 'r', 'return xs.find((x) => x.on)?.note !== undefined || !xs.find((x) => x.on);'],
  ];
  const source = cases.map(
    ([name, params, result, after, body]) =>
      `export function ${name}(${params}): ${result} { ensures((r: ${result}) => ${after}); ${body} }`,
  );
  const report = await check(source.join('\n'));
  expect(report.verified.filter((name) => /^(right|wrong)/.test(name))).toEqual(
    cases.map(([name]) => name).filter((name) => name.startsWith('right')),
  );
}, 60_000);

/** As above. */
test('a function returns an element or an array of elements', async () => {
  const xs = 'xs: readonly S[]';
  const found = 'S | undefined';
  const all = 'readonly S[]';
  const item = 'Item | undefined';
  // A caller knows the contract of `hit` and `big`, and the body of `last`.
  const helpers = `
function hit(${xs}, a: int): ${found} { ensures((r: ${found}) => r === undefined ? xs.every((x) => x.a !== a) : r.a === a); return xs.find((x) => x.a === a); }
function big(${xs}): ${all} { ensures((r: ${all}) => r.length <= xs.length && r.every((x) => x.a > 3)); return xs.filter((x) => x.a > 3); }
function last(${xs}): ${found} { return xs.length > 0 ? xs[xs.length - 1] : undefined; }
function head(${xs}): S { requires(xs.length > 0); ensures((r: S) => r.a === xs[0].a); return xs[0]; }
function bytes(xs: readonly { readonly a: uint8 }[]): { readonly a: uint8 }[] { ensures((r: { readonly a: uint8 }[]) => r.length === xs.length); return xs.slice(); }
`;
  const cases: [name: string, params: string, result: string, ensures: string, body: string][] = [
    ['right0', xs, found, 'r === undefined || r.a === 3', 'const p = hit(xs, 3); return p;'],
    ['right1', xs, found, 'r === undefined || r.a === 3', 'return hit(xs, 3);'],
    ['right2', xs, found, 'r === undefined || r.a > 3', 'for (const x of xs) if (x.a > 3) return x; return undefined;'],
    ['right3', xs, found, 'r === undefined || r.a > 3', 'for (const x of xs) { if (x.a > 3) return x; }'],
    ['right4', xs, found, '(r === undefined) === (xs.length === 0)', 'return xs[0];'],
    [
      'right5',
      'xs: readonly Item[]',
      item,
      'r === undefined || (r.pos.x === xs[0].pos.x && r.note === xs[0].note && r.alt === xs[0].alt)',
      'return xs.length > 0 ? xs[0] : undefined;',
    ],
    ['right6', xs, 'S[]', 'r.length === 0 || r[0].b === xs[1].b', 'const ys = xs.slice(1); return ys;'],
    [
      'right7',
      `${xs}, all: boolean`,
      all,
      'all ? r.length === xs.length : r.every((x) => x.a > 3)',
      'if (all) return xs; return big(xs);',
    ],
    ['right8', xs, 'int', 'xs.length === 0 || r === xs[xs.length - 1].a', 'const p = last(xs); return p?.a ?? 0;'],
    ['right9', xs, 'boolean', 'r', 'const ys = big(xs); return ys.every((y) => y.a > 2);'],
    ['right10', xs, 'boolean', 'r', 'const p = hit(xs, 3); return p !== undefined || xs.every((x) => x.a !== 3);'],
    [
      'right11',
      xs,
      'int',
      'xs.length === 0 || r === xs[0].a',
      'if (xs.length === 0) return 0; const { a } = head(xs); return a;',
    ],
    ['right12', xs, 'S', 'r.a === 3', 'requires(xs.some((x) => x.a === 3)); return xs.find((x) => x.a === 3)!;'],
    [
      'right13',
      'xs: readonly { readonly a: uint8 }[]',
      'boolean',
      'r',
      'const ys = bytes(xs); return ys.every((y) => y.a < 256);',
    ],
    ['right14', xs, 'boolean', 'r', 'const p = hit(xs, 3); const q = hit(xs, 4); return !p || !q || p.a + 1 === q.a;'],
    // [], [{ a: 3, b: 4 }], [{ a: 1, b: 0 }, { a: 3, b: 0 }] or [{ a: 4, b: 0 }] break these.
    ['wrong0', xs, 'S', 'true', 'return xs[0];'],
    ['wrong1', xs, 'S', 'true', 'return xs.find((x) => x.a === 3)!;'],
    ['wrong2', xs, 'S', 'true', 'return hit(xs, 3)!;'],
    ['wrong3', xs, found, 'r !== undefined', 'return hit(xs, 3);'],
    ['wrong4', xs, found, 'r!.a === 3', 'return hit(xs, 3);'],
    ['wrong5', xs, found, 'r === undefined || r.a === xs[0].a', 'return last(xs);'],
    ['wrong6', xs, found, 'r === undefined || r.b === 3', 'return xs.find((x) => x.a === 3);'],
    ['wrong7', `${xs}, all: boolean`, all, 'r.every((x) => x.a > 3)', 'if (all) return xs; return big(xs);'],
    ['wrong8', xs, all, 'r.length === xs.length', 'return big(xs);'],
    ['wrong9', xs, 'int', 'true', 'const p = hit(xs, 3); return p!.a;'],
    ['wrong10', xs, 'boolean', 'r', 'const p = last(xs); return !p || p.a === xs[0].a;'],
    // The contract of `hit` does not say which element it is.
    ['wrong11', xs, 'int', 'r === (xs.find((x) => x.a === 3)?.b ?? 0)', 'const p = hit(xs, 3); return p?.b ?? 0;'],
    ['wrong12', 'xs: readonly { readonly a: int }[]', '{ readonly a: uint8 }[]', 'true', 'return xs.slice();'],
    ['wrong13', xs, 'S', 'true', 'const p = last(xs); return p!;'],
  ];
  const source = cases.map(([name, params, result, after, body]) => {
    // The requirements come first.
    const [, before = '', rest] = /^(requires\(.*?\); )?(.*)$/.exec(body)!;
    return `export function ${name}(${params}): ${result} { ${before}ensures((r: ${result}) => ${after}); ${rest} }`;
  });
  const report = await check(helpers + source.join('\n'));
  expect(report.verified.filter((name) => /^(right|wrong)/.test(name))).toEqual(
    cases.map(([name]) => name).filter((name) => name.startsWith('right')),
  );
}, 60_000);

/** As above. */
test('elements are compared by identity', async () => {
  const xs = 'xs: readonly S[]';
  const two = `${xs}, ys: readonly S[]`;
  const items = 'xs: readonly Item[]';
  const helpers = `
function hit(${xs}, a: int): S | undefined { ensures((r: S | undefined) => r === xs.find((x) => x.a === a)); return xs.find((x) => x.a === a); }
function apart(${two}): boolean { requires(xs[0] !== ys[0]); ensures((r: boolean) => r === (xs[0] !== ys[0])); return true; }
`;
  const same = 'xs[0].a === xs[1].a && xs[0].b === xs[1].b';
  const cases: [name: string, params: string, result: string, requires: string, ensures: string, body: string][] = [
    ['right0', xs, 'S | undefined', 'true', 'r === xs[0]', 'return xs[0];'],
    ['right1', xs, 'S | undefined', 'true', 'r === undefined || xs.some((x) => x === r)', 'return hit(xs, 3);'],
    ['right2', xs, 'boolean', 'xs.length > 1', `!r || (${same})`, 'return xs[0] === xs[1];'],
    [
      'right3',
      items,
      'boolean',
      'xs.length > 1',
      '!r || (Object.is(xs[0].w, xs[1].w) && xs[0].note === xs[1].note)',
      'return xs[0] === xs[1];',
    ],
    ['right4', `${xs}, i: int`, 'boolean', 'true', 'r', 'return xs[i] === xs[i];'],
    ['right5', xs, 'boolean', 'true', 'r', 'const ys = xs.slice(1); return ys[0] === xs[1];'],
    [
      'right6',
      xs,
      'boolean',
      'true',
      'r',
      'const ys = xs.filter((x) => x.a > 3); return ys.every((y) => xs.some((x) => x === y));',
    ],
    // Both are undefined.
    ['right7', xs, 'boolean', 'true', 'r', 'return xs[-1] === xs[xs.length];'],
    [
      'right8',
      two,
      'boolean',
      'true',
      'r === xs.some((x) => x === ys[0])',
      'if (ys.length === 0) return false; const y = ys[0]; for (const x of xs) if (x === y) return true; return false;',
    ],
    ['right9', xs, 'boolean', 'xs.length > 1 && xs[0].a !== xs[1].a', 'r', 'return xs[0] != xs[1];'],
    [
      'right10',
      xs,
      'boolean',
      'true',
      'r',
      'const p = hit(xs, 3); const q = xs.find((x) => x.a === 3); return p === q;',
    ],
    [
      'right11',
      'xs: readonly S[], ys: readonly { readonly a: number }[]',
      'boolean',
      'xs.length > 0 && xs[0] === ys[0]',
      'r',
      'return xs[0].a === ys[0].a;',
    ],
    ['right12', two, 'boolean', 'xs.length > 0 && ys.length > 0 && xs[0].a > ys[0].a', 'r', 'return apart(xs, ys);'],
    // Two objects with equal fields, one object that is in the array twice, or [] break these.
    ['wrong0', xs, 'boolean', `xs.length > 1 && ${same}`, 'r', 'return xs[0] === xs[1];'],
    ['wrong1', xs, 'boolean', 'xs.length > 1', 'r', 'return xs[0] !== xs[1];'],
    ['wrong2', two, 'boolean', 'xs.length > 0 && ys.length > 0', 'r', 'return xs[0] !== ys[0];'],
    ['wrong3', xs, 'boolean', 'true', 'r', 'return xs[0] !== xs[1];'],
    ['wrong4', xs, 'S | undefined', 'true', 'r === undefined || r === xs[0]', 'return hit(xs, 3);'],
    ['wrong5', xs, 'S', 'xs.length > 1', 'r === xs[0]', 'return xs[1];'],
    ['wrong6', xs, 'boolean', 'true', 'r', 'return xs.every((x, i) => xs.every((y, j) => x !== y || i === j));'],
    ['wrong7', two, 'boolean', 'true', 'true', 'return apart(xs, ys);'],
    ['wrong8', xs, 'boolean', 'true', 'r', 'const ys = xs.slice(1); return ys[0] === xs[0];'],
  ];
  const source = cases.map(
    ([name, params, result, before, after, body]) =>
      `export function ${name}(${params}): ${result} { requires(${before}); ensures((r: ${result}) => ${after}); ${body} }`,
  );
  const report = await check(helpers + source.join('\n'));
  expect(report.verified.filter((name) => /^(right|wrong)/.test(name))).toEqual(
    cases.map(([name]) => name).filter((name) => name.startsWith('right')),
  );
}, 60_000);

test('a counterexample says which elements are one object', async () => {
  const report = await check(`export function f(xs: readonly S[], ys: readonly S[]): boolean {
  requires(xs.length === 1 && ys.length === 1 && xs[0].a === 1 && xs[0].b === 2);
  ensures((r: boolean) => r);
  return xs[0] !== ys[0];
}`);
  expect(report.diagnostics).toMatchObject([
    {
      message: 'Postcondition failed',
      counterexample: { xs: '[{ a: 1, b: 2 }]', ys: '[{ a: 1, b: 2 }]', 'xs[0] === ys[0]': 'true', $result: 'false' },
    },
  ]);
  expect(JSON.stringify(report.diagnostics)).not.toContain('#id');
});

test.each([
  ['a callback', 'xs.length === 2', 'return !xs.every((x) => x === xs[0]);'],
  ['find', 'xs.length === 2', 'return xs.find((x) => x === xs[1]) !== xs[0];'],
  ['a loop', 'xs.length === 2', 'let n = 0; for (const x of xs) { if (x === xs[0]) n++; } return n < 2;'],
  ['a slice', 'xs.length === 2', 'const ys = xs.slice(1); return ys[0] !== xs[0];'],
  ['a call', 'xs.length === 2', 'return !twins(xs);'],
  ['every in the precondition', 'xs.length === 2 && xs.every((x) => x.a === 1)', 'return xs[0] !== xs[1];'],
])('a counterexample says which elements are one object with %s', async (_, before, body) => {
  const report = await check(`function twins(xs: readonly S[]): boolean {
  requires(xs.length > 1);
  ensures((r: boolean) => r === (xs[0] === xs[1]));
  return xs[0] === xs[1];
}
export function f(xs: readonly S[]): boolean {
  requires(${before});
  ensures((r: boolean) => r);
  ${body}
}`);
  expect(report.diagnostics).toMatchObject([
    { message: expect.stringContaining('Postcondition failed'), counterexample: { 'xs[0] === xs[1]': 'true' } },
  ]);
});

test('a counterexample shows what is read of a long array with a range for each element', async () => {
  const report = await check(`export function f(xs: readonly { readonly a: uint8 }[], ns: readonly uint8[]): boolean {
  requires(xs.length > 9 && ns.length > 9);
  ensures((r: boolean) => r);
  return ns.length > 20 ? ns[2] === 0 || true : xs[0].a !== 3 || ns[1] !== 4;
}`);
  expect(report.diagnostics).toMatchObject([
    { message: 'Postcondition failed', counterexample: { 'xs[0].a': '3', 'ns[1]': '4' } },
  ]);
  expect(report.diagnostics[0]!.counterexample).not.toHaveProperty('ns[2]');
});

test('a long array with a uint8 field shows the two elements and their shared identity', async () => {
  const report = await check(`type Entry = { readonly n: string; readonly k: uint8 };
export function apart(xs: readonly Entry[]): boolean {
  requires(xs.length > 9);
  ensures((r: boolean) => r);
  return xs[0] !== xs[1];
}`);
  expect(report.diagnostics).toMatchObject([
    {
      message: 'Postcondition failed',
      counterexample: {
        'xs[0].n': expect.any(String),
        'xs[0].k': expect.any(String),
        'xs[1].n': expect.any(String),
        'xs[1].k': expect.any(String),
        'xs[0] === xs[1]': 'true',
        $result: 'false',
      },
    },
  ]);
  const model = report.diagnostics[0]!.counterexample!;
  expect(Number(model['xs.length'])).toBeGreaterThan(9);
  expect(model['xs[0].n']).toBe(model['xs[1].n']);
  expect(model['xs[0].k']).toBe(model['xs[1].k']);
});

test('an optional object parameter reads the fallback element only when absent', async () => {
  const report = await check(`type Entry = { readonly n: string; readonly k: uint8 };
export function pick(xs: readonly Entry[], hit?: Entry): Entry {
  requires(hit !== undefined || xs.length > 0);
  ensures((r: Entry) => hit !== undefined ? r.k === hit.k : r === xs[0]);
  return hit ?? xs[0];
}
export function alwaysFirst(xs: readonly Entry[], hit?: Entry): Entry {
  requires(xs.length > 0);
  ensures((r: Entry) => r.k === xs[0].k);
  return hit ?? xs[0];
}
export function unchecked(xs: readonly Entry[], hit?: Entry): Entry {
  return hit ?? xs[0];
}`);
  expect(report.verified).toContain('pick');
  expect(report.diagnostics).toMatchObject([
    { message: 'Postcondition failed' },
    { message: 'Array index out of bounds' },
  ]);
});

test('a counterexample with elements that no objects can be is a solver model', async () => {
  const report = await check(`interface A { readonly a: int }
export function apart(xs: readonly S[], zs: readonly A[]): boolean {
  requires(xs.length === 1 && zs.length === 1);
  ensures((r: boolean) => r);
  return xs[0] !== zs[0];
}
export function chain(xs: readonly S[], ys: readonly S[], zs: readonly A[]): boolean {
  requires(xs.length === 1 && ys.length === 1 && zs.length === 1);
  ensures((r: boolean) => r);
  return !(xs[0] === zs[0] && ys[0] === zs[0]) || xs[0] === ys[0];
}`);
  expect(report.diagnostics).toMatchObject([
    { message: 'Postcondition failed', counterexample: { 'xs[0] === zs[0]': 'true' } },
    { message: 'Postcondition failed', abstract: true },
  ]);
  expect(report.diagnostics[0]).not.toHaveProperty('abstract');
});

test('a checked export compares elements at run time', async () => {
  const source = `${prelude}
export function twice(xs: readonly S[]): boolean {
  requires(xs.length > 1 && xs[0] === xs[1]);
  return true;
}`;
  const result = await compile([save(source)], { checkedExports: true });
  expect(result.diagnostics).toEqual([]);
  const { twice } = await load(
    result.outputs[0].javascript.replace(/^import .*$/m, 'const requires = () => {}, ensures = requires;'),
  );
  const one = { a: NaN, b: 2 };
  expect(() => twice([one, one])).toThrow('invalid argument xs');
  const good = { a: -0, b: 2 };
  expect(twice([good, good])).toBe(true);
  expect(() => twice([good, { ...good }])).toThrow('precondition failed');
});

test('the length of a filter or slice needs no name', async () => {
  const cases: [name: string, params: string, ensures: string, body: string][] = [
    [
      'right0',
      'xs: readonly S[]',
      'r === xs.filter((y) => y.a > 1).length && r <= xs.length',
      'return xs.filter(({ a }) => a > 1).length;',
    ],
    [
      'right1',
      'xs: readonly S[]',
      'r === xs.filter((x) => x.a > 1).length',
      'const ys = xs.filter((x) => x.a > 1); return ys.length;',
    ],
    [
      'right2',
      'xs: readonly S[]',
      '(r === 0) === xs.every((x) => x.a <= 1)',
      'return (xs.filter((x) => x.a > 1)).length;',
    ],
    ['right3', 'xs: readonly S[]', 'r === (xs.length > 0 ? 1 : 0)', 'return xs.slice(-1).length;'],
    ['right4', 'xs: readonly int[]', 'r === xs.filter((x) => x > 1).length', 'return xs.filter((x) => x > 1).length;'],
    [
      'right5',
      'xs: readonly int[]',
      'r === 1',
      'const ys = [1, 2]; ys.push(3); return ys.filter((y) => y > 2).length + xs.slice(xs.length).length;',
    ],
    // [{ a: 2, b: 0 }], [2] or [] break these.
    [
      'wrong0',
      'xs: readonly S[]',
      'r === xs.filter((x) => x.a > 2).length',
      'return xs.filter((x) => x.a > 1).length;',
    ],
    [
      'wrong1',
      'xs: readonly S[]',
      'r === xs.filter((x) => x.b > 1).length',
      'return xs.filter((x) => x.a > 1).length;',
    ],
    [
      'wrong2',
      'xs: readonly S[], ys: readonly S[]',
      'r === ys.filter((x) => x.a > 1).length',
      'if (xs.length !== ys.length) return ys.filter((x) => x.a > 1).length; return xs.filter((x) => x.a > 1).length;',
    ],
    ['wrong3', 'xs: readonly S[]', 'r === xs.length - 1', 'return xs.slice(1).length;'],
    ['wrong4', 'xs: readonly int[]', 'r === xs.length', 'return xs.filter((x) => x > 1).length;'],
    // The variable in the callback has the value of the call.
    [
      'wrong5',
      'xs: readonly S[]',
      'r === 0',
      'let n: int = 1; const a = xs.filter((x) => x.a > n).length; n = 2; return a - xs.filter((x) => x.a > n).length;',
    ],
  ];
  const source = cases.map(
    ([name, params, after, body]) =>
      `export function ${name}(${params}): int { ensures((r: int) => ${after}); ${body} }`,
  );
  const report = await check(source.join('\n'));
  expect(report.verified.filter((name) => /^(right|wrong)/.test(name))).toEqual(
    cases.map(([name]) => name).filter((name) => name.startsWith('right')),
  );
  const guarded = await compile(
    [
      save(
        `${prelude}\nexport function f(xs: readonly S[]): int { requires(xs.filter((x) => x.a > 1).length === 1); return 1; }`,
      ),
    ],
    { checkedExports: true },
  );
  expect(guarded.diagnostics).toEqual([]);
  const { f } = await load(
    guarded.outputs[0].javascript.replace(/^import .*$/m, 'const requires = () => {}, ensures = requires;'),
  );
  expect(
    f([
      { a: 2, b: 0 },
      { a: 1, b: 0 },
    ]),
  ).toBe(1);
  expect(() => f([{ a: 1, b: 0 }])).toThrow('precondition failed');
}, 60_000);

test('a counterexample shows the array with the fields of its elements', async () => {
  const report = await check(`export function f(xs: readonly Item[]): string {
  requires(xs.length === 1 && xs[0].price === 7 && xs[0].name === 'b' && xs[0].on && xs[0].w === 0.5);
  requires(xs[0].pos.x === 2 && xs[0].note === undefined && xs[0].alt === null);
  ensures((r: string) => r !== 'b');
  return xs[0].name;
}`);
  expect(report.diagnostics).toMatchObject([
    {
      message: 'Postcondition failed',
      counterexample: {
        'xs.length': '1',
        xs: expect.stringMatching(
          /^\[\{ price: 7, name: "b", on: true, w: 0\.5, pos: \{ x: 2 \}, (note: undefined, )?alt: null \}\]$/,
        ),
      },
    },
  ]);
});

const identity = 'Objects in an array are compared by identity';
test.each([
  ['return (xs[0] as unknown) === xs ? 1 : 2;', identity],
  ['const ys = xs; return ys[0].a;', identity],
  ['return same(xs[0]).a;', 'xs[0] cannot be a value of the type parameter T of same'],
  ['return xs.filter((x) => x.a > 0)[0].a;', 'Array index out of bounds'],
  ['return xs[0].a > 0 && xs.slice(1).some((x) => x.a > 0) ? 1 : 2;', 'Give this array a name'],
  ['const b = xs[0].a > 0; return (b ? xs : xs.slice(1)).length;', 'Give this array a name'],
  ['const b = xs[0].a > 0; return (b ? xs : xs.slice(1))[0].a;', 'Give this array a name'],
  ['const b = xs[0].a > 0; return (b ? xs : xs.slice(1)).some((x) => x.a > 0) ? 1 : 2;', 'Give this array a name'],
  ['return xs.every((x) => !xs.slice(1).some((y) => y.a > x.a)) ? 1 : 2;', 'in a contract or a callback'],
  ['requires(xs.slice(1).some((x) => x.a > 0)); return 1;', 'in a contract or a callback'],
  ['return xs.indexOf({ a: 1, b: 2 });', 'Expected an object of an array here'],
  ['return xs.concat(xs).length;', 'Array method concat is unsupported on an array of objects'],
  ['return [...xs].length;', 'Unsupported expression'],
  ['let ys = xs.slice(1); ys = xs.slice(); return ys.length;', 'Array locals must be const'],
  ['const ys = xs.slice(1); ys.push(xs[0]); return ys.length;', 'push is supported only on a local array'],
  ['const ys = xs.slice(1); ys.pop(); return ys.length;', 'Array method pop is unsupported on an array of objects'],
  ['const ys = xs.slice(1); ys[0] = xs[0]; return ys.length;', 'is changed here'],
  ['const ys = xs.slice(1); ys.length = 0; return ys.length;', 'is changed here'],
  ['const ys = xs.filter(Boolean); return ys.length;', 'with one inline arrow and no thisArg'],
  ['return xs.every((x) => xs.find((y) => y.b === x.a) !== undefined) ? 1 : 2;', 'Impure array callback'],
  ['const { a, ...rest } = xs[0]; return a;', 'Name each field in this pattern, without rest elements'],
  // The callee may rely on the range of uint8, and on reading no hidden field.
  ['return other(xs);', 'Precondition failed calling other'],
  ['return maybe(xs);', 'The elements of the argument need a field n of type number|undefined'],
])('%s is rejected', async (body, message) => {
  const report = await check(`export function f(xs: readonly S[]): int { requires(xs.length > 1); ${body} }`);
  expect(report.verified).not.toContain('f');
  expect(report.diagnostics.map((d) => d.message).join('\n')).toContain(message);
});

test.each(['(S & Item)[]', 'Array<S & Item>'])('reads both disjoint readonly parts of %s', async (type) => {
  const report = await check(`
export function count(xs: ${type}): int { ensures((r:int)=>r===xs.length); return xs.length; }
export function field(xs: ${type}): int {
  requires(xs.length > 0);
  ensures((r:int)=>r===(xs[0].on ? xs[0].a : xs[0].price));
  return xs[0].on ? xs[0].a : xs[0].price;
}
export function wrong(xs: ${type}): int {
  requires(xs.length > 0);
  ensures((r:int)=>r===xs[0].price);
  return xs[0].a;
}`);
  expect(report.verified).toEqual(expect.arrayContaining(['count', 'field']));
  expect(report.verified).not.toContain('wrong');
  expect(report.diagnostics).toMatchObject([{ message: 'Postcondition failed', counterexample: expect.any(Object) }]);
});

const changed = 'is changed here, but a checked function can only read it';
const elements = 'Array parameters need elements that are scalars, or objects of an interface or object type';
test.each([
  ['xs: { a: int }[]', 'xs[0].a = 1; return 1;', changed],
  [
    'xs: { a: int }[]',
    'for (const x of xs) x.a = 1; return 1;',
    'Use records with required scalar fields without refinements',
  ],
  ['xs: { a: int }[]', 'const x = xs[0]; x.a++; return 1;', changed],
  ['xs: Date[]', 'xs.reverse(); return xs.length;', changed],
  ['xs: { a: int }[]', 'xs[0] = xs[1]; return 1;', 'Use records with required scalar fields without refinements'],
  ['xs: { a: int }[]', 'xs.reverse(); return 1;', 'Use records with required scalar fields without refinements'],
  ['xs: (S & { readonly a: int })[]', 'return xs.length;', 'is unsupported for the elements of an array'],
  ['xs: Array<S & { price: int }>', 'return xs.length;', 'is unsupported for the elements of an array'],
  ['xs: { length: int }[]', 'return xs[0] ? 1 : 2;', "TypeScript accepts '' or 0 for the type of this object"],
  ['xs: Item[]', 'return (xs[0]?.pos)!.x;', 'The object behind ?. has no name here'],
  ['xs: readonly S[]', 'return xs === xs ? 1 : 2;', identity],
  ['xs: S[][][]', 'return xs.length;', elements],
  ['xs: [S, S]', 'return xs[0].a;', 'An element of an array with a fixed length must be a number'],
  ['xs: { ys: S[] }[]', 'return xs[0].ys[0].a;', 'Of an array inside an element, only the length can be read'],
])('%s with %s is rejected', async (params, body, message) => {
  const report = await check(`export function f(${params}): int { ${body} }`);
  expect(report.verified).not.toContain('f');
  expect(report.diagnostics.map((d) => d.message).join('\n')).toContain(message);
});

const element = 'Expected an element of an array of objects, or a new object';
test.each([
  ['Wide', 'return xs[0] as Wide;', 'without as'],
  ['{ readonly x: int }', 'return items[0].pos;', element],
  ['Pos', 'return items[0].pos;', element],
  ['readonly S[]', 'return xs.concat(xs);', 'Array method concat is unsupported'],
  ['Many<S>', 'return xs;', 'An alias with type parameters is unsupported here'],
  ['Wide | undefined', 'return xs[0];', 'does not declare extra as a plain field'],
  ['{ readonly a: number | null }[]', 'return xs.slice();', 'The returned objects need a field a of type float64|null'],
  ['Pos | undefined', 'return getters[0];', 'does not declare x as a plain field'],
  ['int', 'return last(xs)!.a;', 'Bind a call that returns objects of an array directly to a const'],
  ['int', 'return last(xs) ? 1 : 2;', 'Bind a call that returns objects of an array directly to a const'],
  ['boolean', 'const q = last(xs); return q === p;', identity],
  ['boolean', 'return items[0].pos === items[1].pos;', identity],
])('a function that returns %s with %s is rejected', async (result, body, message) => {
  const report = await check(`interface Pos { readonly x: int }
interface Wide { readonly a: int; readonly extra?: int }
interface G { get x(): int; readonly y: int }
type Many<T> = readonly T[];
function last(xs: readonly S[]): S | undefined { return xs.length > 0 ? xs[xs.length - 1] : undefined; }
export function f(xs: readonly S[], items: readonly Item[], getters: readonly G[], p: S): ${result} { ${body} }`);
  expect(report.verified).not.toContain('f');
  expect(report.diagnostics.map((d) => d.message).join('\n')).toContain(message);
});

/** The name of each function says whether its contract is true. */
test('a function that returns elements can declare the type in other ways or leave it out', async () => {
  const maybe = '{ readonly a: int; readonly b: int } | undefined';
  const cases: [name: string, declared: string, type: string, ensures: string, body: string][] = [
    ['right0', 'Many', 'Many', 'r.every((x) => x.a > 1)', 'return xs.filter((x) => x.a > 1);'],
    ['wrong0', 'Many', 'Many', 'r.every((x) => x.a > 2)', 'return xs.filter((x) => x.a > 1);'],
    ['right1', 'Match', 'Match', 'r === undefined || r.a > 1', 'return xs.find((x) => x.a > 1);'],
    ['wrong1', 'Match', 'Match', 'r !== undefined', 'return xs.find((x) => x.a > 1);'],
    ['right2', maybe, maybe, 'r === undefined || r.a > 1', 'return xs.find((x) => x.a > 1);'],
    ['wrong2', maybe, maybe, 'r === undefined || r.a > 2', 'return xs.find((x) => x.a > 1);'],
    ['right3', '', 'Match', 'r === undefined || r.a > 1', 'return xs.find((x) => x.a > 1);'],
    ['wrong3', '', 'Match', 'r === undefined || r.a > 2', 'return xs.find((x) => x.a > 1);'],
    ['right4', '', 'Many', 'r.length <= xs.length', 'return xs.slice(1);'],
    ['wrong4', '', 'Many', 'r.length < xs.length', 'return xs.slice(1);'],
    ['right5', '', 'S', 'r === xs[0]', "if (xs.length === 0) throw new Error('empty'); return xs[0];"],
    ['wrong5', '', 'S', 'r === xs[0]', "if (xs.length < 2) throw new Error('short'); return xs[1];"],
    ['right6', 'Many', 'Many', 'r.length <= xs.length', 'if (xs.length > 3) return []; return xs;'],
    ['wrong6', 'Many', 'Many', 'r.length === xs.length', 'return xs.length > 3 ? [] : xs;'],
  ];
  const source = cases.map(
    ([name, declared, type, after, body]) =>
      `export function ${name}(xs: readonly S[])${declared && ': ' + declared} { ensures((r: ${type}) => ${after}); ${body} }`,
  );
  const report = await check(
    `type Many = readonly S[];\ntype Match = (S) | undefined;\n${source.join('\n')}
export function size(xs: readonly S[]): int { ensures((r: int) => r <= xs.length); const ys = right4(xs); return ys.length; }`,
  );
  expect(report.verified.filter((name) => /^(right|wrong|size)/.test(name)).toSorted()).toEqual([
    ...cases.map(([name]) => name).filter((name) => name.startsWith('right')),
    'size',
  ]);
  expect(new Set(report.diagnostics.map((d) => d.message))).toEqual(new Set(['Postcondition failed']));
});

test('filter, slice and map can run on an array without a name', async () => {
  const xs = 'xs: readonly S[]';
  const ns = 'ns: readonly int[]';
  const cases: [name: string, params: string, result: string, ensures: string, body: string][] = [
    [
      'right0',
      xs,
      'readonly S[]',
      'r.length <= 3 && r.every((x) => x.a > 1)',
      'return xs.filter((x) => x.a > 1).slice(0, 3);',
    ],
    ['wrong0', xs, 'readonly S[]', 'r.length <= 2', 'return xs.filter((x) => x.a > 1).slice(0, 3);'],
    ['right1', xs, 'S | undefined', 'r === xs[2]', 'const ys = xs.slice(1).slice(1); return ys[0];'],
    ['wrong1', xs, 'S | undefined', 'r === xs[1]', 'const ys = (xs.slice(1)).slice(1); return ys[0];'],
    ['right2', xs, 'readonly int[]', 'r.every((a) => a > 1)', 'return xs.filter((x) => x.a > 1).map((x) => x.a);'],
    ['wrong2', xs, 'readonly int[]', 'r.length === xs.length', 'return xs.filter((x) => x.a > 1).map((x) => x.a);'],
    ['right3', ns, 'int', 'r <= 2', 'const ks = ns.filter((n) => n > 1).map((n) => -n).slice(0, 2); return ks.length;'],
    ['wrong3', ns, 'int', 'r <= 1', 'const ks = ns.filter((n) => n > 1).map((n) => -n).slice(0, 2); return ks.length;'],
    ['right4', ns, 'readonly int[]', 'r.every((n, i) => n > i)', 'return ns.slice(0, 1).filter((n, i) => n > i);'],
    ['wrong4', ns, 'readonly int[]', 'r.every((n, i) => n > i)', 'return ns.slice(1).filter((n, i) => n >= i);'],
  ];
  const source = cases.map(
    ([name, params, result, after, body]) =>
      `export function ${name}(${params}): ${result} { ensures((r: ${result}) => ${after}); ${body} }`,
  );
  const report = await check(source.join('\n'));
  expect(report.verified.filter((name) => /^(right|wrong)/.test(name))).toEqual(
    cases.map(([name]) => name).filter((name) => name.startsWith('right')),
  );
  expect(new Set(report.diagnostics.map((d) => d.message))).toEqual(new Set(['Postcondition failed']));
});

test('a statement can read an array that has no name', async () => {
  const xs = 'xs: readonly S[]';
  const ns = 'ns: readonly number[]';
  const cases: [name: string, params: string, result: string, ensures: string, body: string][] = [
    // A mapped integer in an array of numbers.
    ['right0', xs, 'readonly number[]', 'r.length <= xs.length', 'return xs.map((x) => x.a).slice(1);'],
    ['wrong0', xs, 'readonly number[]', 'r.length < xs.length', 'return xs.map((x) => x.a).slice(1);'],
    ['right1', xs, 'int', 'r === 0', 'for (const { a } of xs.filter((x) => x.a > 1)) if (a < 2) return 1; return 0;'],
    ['wrong1', xs, 'int', 'r === 0', 'for (const { a } of xs.filter((x) => x.a > 1)) if (a < 3) return 1; return 0;'],
    [
      'right2',
      ns,
      'int',
      'r === 0',
      'for (const [i, n] of ns.slice(1).entries()) if (n !== ns[i + 1]) return n === n ? 1 : 0; return 0;',
    ],
    ['right3', xs, 'S | undefined', 'r === xs[1]', 'return xs.slice(1)[0];'],
    ['wrong3', xs, 'S | undefined', 'r === xs[0]', 'return xs.slice(1)[0];'],
    ['right4', xs, 'int', 'r <= xs.length', 'return xs.filter((x) => x.a > 1).filter((x) => x.b > 1).length;'],
    ['wrong4', xs, 'int', 'r === 0', 'return xs.filter((x) => x.a > 1).filter((x) => x.a < 3).length;'],
    ['right5', xs, 'boolean', 'r', 'const any = xs.filter((x) => x.a > 1).some((x) => x.a < 2); return !any;'],
    ['wrong5', xs, 'boolean', 'r', 'const any = xs.filter((x) => x.a > 1).some((x) => x.a < 3); return !any;'],
    [
      'right6',
      ns,
      'int',
      'r <= 2',
      'return ns.slice(0, 2).reduce((n, _, i) => { invariant(n === i); return n + 1; }, 0);',
    ],
    [
      'wrong6',
      ns,
      'int',
      'r === 2',
      'return ns.slice(0, 2).reduce((n, _, i) => { invariant(n === i); return n + 1; }, 0);',
    ],
    // The array has the value of the variable at the statement.
    ['right7', ns, 'boolean', '!r', 'let k = 0; k = 5; if (ns.map((n) => k)[0] === 0) return true; return false;'],
    ['right8', xs, 'S | undefined', 'r === undefined || r.a > 1', 'return xs.find((x) => x.a > 1) ?? undefined;'],
    ['wrong8', xs, 'S | undefined', 'r === undefined || r.a > 2', 'return xs.find((x) => x.a > 1) ?? xs[0];'],
    ['right9', ns, 'readonly number[]', 'r.length <= ns.length', 'return ns.length > 3 ? ns.slice(1).slice(1) : ns;'],
    ['right10', ns, 'int', 'r <= ns.length', 'return right9(ns).length;'],
    ['wrong9', ns, 'readonly number[]', 'r.length === ns.length', 'return ns.length > 3 ? ns.slice(1) : ns;'],
  ];
  const source = cases.map(([name, params, result, after, body]) => {
    const before = name === 'right7' ? 'requires(ns.length > 0); ' : '';
    return `export function ${name}(${params}): ${result} { ${before}ensures((r: ${result}) => ${after}); ${body} }`;
  });
  const report = await check(source.join('\n'));
  expect(report.verified.filter((name) => /^(right|wrong)/.test(name))).toEqual(
    cases.map(([name]) => name).filter((name) => name.startsWith('right')),
  );
  expect(report.diagnostics.filter((d) => !d.message.startsWith('Postcondition failed'))).toEqual([]);
});

test('a const can choose between two arrays', async () => {
  const xs = 'xs: readonly S[], b: boolean';
  const ns = 'ns: readonly int[], b: boolean';
  const big = 'xs.filter((x) => x.a > 1)';
  const cases: [name: string, params: string, result: string, ensures: string, body: string][] = [
    ['right0', xs, 'int', 'r <= xs.length', `const ys = b ? ${big}.slice(1) : xs; return ys.length;`],
    ['wrong0', xs, 'int', 'r === xs.length', `const ys = b ? ${big}.slice(1) : xs; return ys.length;`],
    ['right1', xs, 'boolean', 'r || !b', `const ys = b ? ${big} : xs; return ys.every((x) => x.a > 1);`],
    ['wrong1', xs, 'boolean', 'r || b', `const ys = b ? ${big} : xs; return ys.every((x) => x.a > 1);`],
    [
      'right2',
      xs,
      'S | undefined',
      'b ? r === undefined : r === xs[1]',
      'const ys = b ? [] : xs.slice(1); return ys[0];',
    ],
    ['wrong2', xs, 'S | undefined', 'r === xs[1]', 'const ys = b ? [] : xs.slice(1); return ys[0];'],
    ['right3', ns, 'int', 'r === (b ? 0 : ns.length)', 'const ks = b ? [] : ns; return ks.length;'],
    ['wrong3', ns, 'int', 'r === ns.length', 'const ks = b ? ns.slice(0, 1) : ns; return ks.length;'],
    ['right4', ns, 'readonly int[]', 'r.length <= 2', 'return (b ? ns.slice(1) : ns).slice(0, 2);'],
    // Each array has its own path: `ns[0]` exists, and `none` may not return where `b` holds.
    ['right5', ns, 'int', 'r === 1', 'const ks = ns.length > 0 ? [ns[0]] : [1]; return ks.length;'],
    ['right6', 'n: int, b: boolean', 'int', 'n <= 0 || !b', 'const ks = b ? none(n) : [2]; return ks[0];'],
    ['wrong6', 'n: int, b: boolean', 'int', 'n <= 0', 'const ks = b ? none(n) : [2]; return ks[0];'],
  ];
  const source = cases.map(
    ([name, params, result, after, body]) =>
      `export function ${name}(${params}): ${result} { ensures((r: ${result}) => ${after}); ${body} }`,
  );
  const report = await check(`function none(n: int): readonly int[] {
  ensures((r: readonly int[]) => r.length === 1 && n <= 0);
  if (n > 0) throw new Error();
  return [n];
}\n${source.join('\n')}`);
  expect(report.verified.filter((name) => /^(right|wrong)/.test(name))).toEqual(
    cases.map(([name]) => name).filter((name) => name.startsWith('right')),
  );
  expect(new Set(report.diagnostics.map((d) => d.message))).toEqual(new Set(['Postcondition failed']));
});

test('conditionals inside one another keep their own tests', async () => {
  const flags = 'n: int, t: boolean, u: boolean, v: boolean, ';
  const ns = flags + 'xs: readonly int[], ys: readonly int[], zs: readonly int[]';
  const objects = flags + 'xs: readonly S[], ys: readonly S[], zs: readonly S[]';
  const by = 't ? xs.length : u ? ys.length : zs.length';
  const swapped = 't || u ? xs.length : zs.length';
  const cases: [name: string, params: string, right: string, wrong: string, body: string][] = [
    ['Else', ns, by, swapped, 'const c = t ? xs : u ? ys : zs; return c.length;'],
    ['Paren', ns, by, swapped, 'const c = t ? xs : (u ? ys : zs); return c.length;'],
    [
      'Then',
      ns,
      't ? (u ? xs.length : ys.length) : zs.length',
      'u ? xs.length : zs.length',
      'const c = t ? u ? xs : ys : zs; return c.length;',
    ],
    ['Objects', objects, by, swapped, 'const c = t ? xs : u ? ys : zs; return c.length;'],
    [
      'Three',
      ns,
      'n === 1 ? xs.length : n === 2 ? ys.length : n === 3 ? zs.length : 0',
      'n === 1 || n === 3 ? xs.length : n === 2 ? ys.length : 0',
      'const c = n === 1 ? xs : n === 2 ? ys : n === 3 ? zs : []; return c.length;',
    ],
    [
      'Test',
      ns,
      '(t ? u : v) ? xs.length : ys.length',
      't ? xs.length : ys.length',
      'const c = (t ? u : v) ? xs : ys; return c.length;',
    ],
    [
      'TestElse',
      ns,
      '(t ? u : v) ? xs.length : (u ? v : t) || u ? ys.length : zs.length',
      '(t ? u : v) || u ? xs.length : zs.length',
      'const c = (t ? u : v) ? xs : (u ? v : t) ? ys : u ? ys : zs; return c.length;',
    ],
    ['Start', ns, by, swapped, 'const c = (t ? xs : u ? ys : zs).slice(0); return c.length;'],
    ['StartObjects', objects, by, swapped, 'const c = (t ? xs : u ? ys : zs).slice(0); return c.length;'],
    ['Arms', ns, by, swapped, 'const c = t ? xs.slice(0) : u ? ys.slice(0) : zs.slice(0); return c.length;'],
  ];
  const source = cases.flatMap(([name, params, right, wrong, body]) =>
    [`right${name}`, `wrong${name}`].map(
      (own, i) =>
        `export function ${own}(${params}): int { ensures((r: int) => r === (${i ? wrong : right})); ${body} }`,
    ),
  );
  for (const [own, after] of [
    ['right', by],
    ['wrong', swapped],
  ])
    source.push(
      `export class ${own}Method {
  private n = 0;
  /** @ensures result === (${after}) */
  f(${ns}): int { const c = t ? xs : u ? ys : zs; return c.length; }
}`,
    );
  const report = await check(source.join('\n'));
  expect(report.verified.filter((name) => /^(right|wrong)/.test(name))).toEqual([
    ...cases.map(([name]) => `right${name}`),
    'rightMethod.f',
  ]);
  expect(new Set(report.diagnostics.map((d) => d.message))).toEqual(new Set(['Postcondition failed']));
});

test('a call that a statement may not reach has no contract to rely on', async () => {
  const report = await check(`function none(n: int): readonly int[] {
  ensures((r: readonly int[]) => r.length === 1 && n <= 0);
  if (n > 0) throw new Error();
  return [n];
}
export function right(n: int): boolean { ensures((r: boolean) => n <= 0); return none(n)[0] > 0; }
export function wrong(n: int): boolean { ensures((r: boolean) => n <= 0); return n > 5 || none(n)[0] > 0; }`);
  expect(report.verified).toContain('right');
  expect(report.verified).not.toContain('wrong');
});

const order = `interface R { readonly a: int }
function g(y: int): int { requires(y >= 0); ensures((r: int) => r === y); return y; }
function z(y: int): int { ensures((r: int) => y >= 0 && r === y); if (y < 0) throw new Error(); return y; }
function pos(y: int): int { ensures((r: int) => y > 0 && r === y); if (y <= 0) throw new Error(); return y; }
function add(a: int, b: int): int { requires(a >= 0 && a < 1000 && b >= 0 && b < 1000); ensures((r: int) => r === a + b); return a + b; }
function there(xs: readonly int[], i: int): readonly int[] {
  ensures((r: readonly int[]) => i >= 0 && i < xs.length && r.length === xs.length);
  if (i < 0 || i >= xs.length) throw new Error();
  return xs;
}
function down(n: int): int {
  requires(n > 0);
  let i = n;
  while (i !== 1) { invariant(i >= 1); decreases(i); i = i - 1; }
  return i;
}`;
const chain = 'xs.slice(z(y)).slice(0)';
// The parts to the left of the array run first, so what `z(y)` ensures is no fact for them.
test.each([
  ['a comparison', 'boolean', '', `return g(y) === ${chain}.length;`],
  ['some', 'boolean', '', 'return (g(y) === 1) === xs.slice(z(y)).some((x) => x > 0);'],
  ['an argument', 'int', '', `return add(g(y), ${chain}.length);`],
  ['a field', '{ readonly p: int; readonly q: int }', '', `return { p: g(y), q: ${chain}.length };`],
  ['a template', 'string', '', `return \`\${g(y)} \${${chain}.length}\`;`],
  ['a sum of strings', 'string', '', `return 'a' + g(y) + ${chain}.length;`],
  ['the test of a returned choice', 'readonly int[]', '', `return g(y) === ${chain}.length ? xs.slice(1) : xs;`],
  ['if', 'int', '', `if (g(y) === ${chain}.length) return 1; return 2;`],
  ['an assignment', 'boolean', '', `let r = false; r = g(y) === ${chain}.length; return r;`],
  ['a local', 'boolean', '', `const r = g(y) === ${chain}.length; return r;`],
  ['the test of a choice', 'int', '', `const c = g(y) === ${chain}.length ? xs : xs.slice(1); return c.length;`],
  ['a choice', 'boolean', '', 'return (g(y) === 1) === (y > 5 ? xs.slice(z(y)) : xs).slice(0).some((x) => x > 0);'],
  ['a store', 'readonly int[]', '', `const o: int[] = [0]; o[g(y) - g(y)] = ${chain}.length; return o;`],
  ['an index', 'boolean', '', 'return xs[y]! === there(xs, y).slice(0).length;'],
  ['an index in a template', 'string', '', 'return `${xs[y]!}${there(xs, y)[0]!}`;'],
  ['a loop that does not end', 'boolean', 'y > 0', 'return down(y) === xs.slice(pos(y)).slice(0).length;'],
  ['a division', 'boolean', 'y !== 0', 'return 6n / BigInt(y) === BigInt(xs.slice(pos(y)).slice(0).length);'],
  ['repeat', 'boolean', 'y < 100', "return 'x'.repeat(y).length === xs.slice(z(y)).slice(0).length;"],
  [
    'recursion',
    'boolean',
    'y >= 0',
    'if (y === 0) return true; return f(xs, y - 1) === xs.slice(pos(y)).some((x) => x > 3);',
    'decreases(y); ',
  ],
])('an array without a name does not run before %s', async (_, result, needs, body, measure = '') => {
  const reads = /(?:xs\.slice\((?:z|pos)\(y\)\)|there\(xs, y\)|\(y > 5 \? xs\.slice\(z\(y\)\) : xs\))(?:\.slice\(0\))?/;
  const f = (needed: string, text: string) =>
    `${order}\nexport function f(xs: readonly int[], y: int): ${result} { ${needed}${measure}${text} }`;
  const wrong = await check(f('', body));
  expect(wrong.verified).not.toContain('f');
  expect(wrong.diagnostics.map((d) => d.message).join('\n')).toContain('JavaScript evaluates what is to the left of');
  // The same with a name for the array, and with what the parts to the left need.
  const named = `const kept = ${reads.exec(body)![0]}; ` + body.replace(reads, 'kept');
  const right = await check(
    f(`requires(y >= 0 && y < xs.length && xs.length < 1000${needs && ` && ${needs}`}); `, named),
  );
  expect(right.diagnostics).toEqual([]);
  expect(right.verified).toContain('f');
});

// Each function claims `y >= 0`, which holds only if every run evaluates `z(y)`.
const always = (result: string, body: string) => `${order}
export function f(xs: readonly int[], rs: readonly R[], n: int | null, y: int, b: boolean): ${result} { ensures((r) => y >= 0); ${body} }`;
test.each([
  ['R | undefined', 'return rs.slice(z(y))[0];'],
  ['R | undefined', 'return rs.slice(z(y))[0] ?? rs[0];'],
  ['boolean', 'const p = rs.slice(z(y))[0]; return p ? p.a > 0 : false;'],
  ['boolean', 'return rs.slice(z(y)).some((x) => x.a > 0);'],
  ['boolean', 'return (rs.slice(z(y))).some((x) => x.a > 0);'],
  ['boolean', `return ${chain}.length > 0 && g(y) > 0;`],
  ['boolean', `return (${chain}).length > 0 && g(y) > 0;`],
  ['boolean', `return ${chain}.length > 0 ? g(y) > 0 : g(y) > 1;`],
  ['boolean', `return (y > 3) === ${chain}.some((x) => x > 1);`],
  ['boolean', 'const c = xs.slice(z(y)).slice(0).length > 0 ? xs : xs.slice(1); return c.length === g(y);'],
  ['boolean', 'return (b ? xs.slice(z(y)) : xs.slice(z(y))).slice(0).some((x) => x > 1);'],
])('an array without a name can run first: %s, %s', async (result, body) => {
  const report = await check(always(result, body));
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toContain('f');
});
test.each([
  [`return b ? ${chain}.length > 0 : true;`],
  [`return b && ${chain}.length > 0;`],
  [`return b || ${chain}.length > 0;`],
  ['const c = b ? xs.slice(z(y)) : xs; return c.length > 0;', 'Postcondition failed'],
  [`return (n ?? ${chain}.length) > 0;`],
  [`return xs.some((x) => ${chain}.length > x);`],
  [`return g(y) > 0 && ${chain}.length > 0;`],
  [`return g(y) > 0 ? ${chain}.length > 0 : true;`],
])('an array without a name does not run where it may be left out: %s', async (body, message = 'a name') => {
  const report = await check(always('boolean', body));
  expect(report.verified).not.toContain('f');
  expect(report.diagnostics[0]!.message).toContain(message);
});

test('a checked export runs slice in a precondition', async () => {
  const result = await compile(
    [
      save(`${prelude}
export function rest(xs: readonly S[], n: int): boolean {
  requires(xs.slice(1).length > 1 && xs.slice(0, n).length === 2);
  return true;
}`),
    ],
    { checkedExports: true },
  );
  expect(result.diagnostics).toEqual([]);
  const { rest } = await load(
    result.outputs[0].javascript.replace(/^import .*$/m, 'const requires = () => {}, ensures = requires;'),
  );
  const x = { a: 1, b: 2 };
  expect(rest([x, x, x], 2)).toBe(true);
  expect(() => rest([x, x], 2)).toThrow('precondition failed');
  expect(() => rest([x, x, x], 1)).toThrow('precondition failed');
});

test('JSDoc contracts work in both modes, and in class methods', async () => {
  const js = `/** @typedef {{ readonly a: int }} S */
/**
 * @param {readonly S[]} xs
 * @returns {int}
 * @requires xs.length > 0
 * @ensures result === xs[0].a
 */
export function first(xs) { return xs[0].a; }
/**
 * @param {S[]} xs
 * @returns {int}
 * @requires xs.length > 0
 * @ensures result === xs[0].a
 */
export function second(xs) { return xs[xs.length - 1].a; }`;
  for (const options of [{}, { isolated: true }])
    expect((await verify([save(js, 'js')], options)).verified).toEqual(['first']);
  const returning = `/** @typedef {{ readonly a: int }} S */
/**
 * @param {readonly S[]} xs
 * @returns {S | undefined}
 * @ensures result === undefined || result.a === 3
 */
export function hit(xs) { return xs.find((x) => x.a === 3); }
/**
 * @param {S[]} xs
 * @returns {S[]}
 * @ensures result.length === xs.length
 */
export function kept(xs) { return xs.filter((x) => x.a === 3); }`;
  expect((await verify([save(returning, 'js')])).verified).toEqual(['hit']);
  const method = `/** @typedef {{ readonly a: int }} S */
export class C {
  /**
   * @param {readonly S[]} xs
   * @returns {int}
   * @ensures result === xs.length
   */
  size(xs) { return xs.length; }
}`;
  const report = await verify([save(method, 'js')], { isolated: true });
  expect(report).toMatchObject({ verified: ['C.size'], diagnostics: [] });
});

test('checked exports check every element and field', async () => {
  const source = `${prelude}
export function has(xs: readonly { readonly a: int; readonly n?: string; readonly p: { readonly x: number } }[], k: int): boolean {
  requires(xs.every(({ a }, i) => a > 0 || xs[i].p.x > 3));
  requires(xs.find((x) => x.a === 9) === undefined && (xs.find((x) => x.a === 8)?.p.x ?? 0) < 5);
  ensures((r: boolean) => r === xs.some((x) => x.a === k));
  for (const { a } of xs) if (a === k) return true;
  return false;
}`;
  const result = await compile([save(source)], { checkedExports: true });
  expect(result.diagnostics).toEqual([]);
  // The import of the types is the only one, and the module loader here cannot resolve it.
  const { has } = await load(
    result.outputs[0].javascript.replace(/^import .*$/m, 'const requires = () => {}, ensures = requires;'),
  );
  const good = { a: 1, p: { x: 0 } };
  expect(has([], 1)).toBe(false);
  expect(has([good, { a: 0, n: 'b', p: { x: 4 } }], 0)).toBe(true);
  const getter = {
    get a() {
      return 1;
    },
    p: { x: 0 },
  };
  for (const bad of [
    null,
    { 0: good, length: 1 },
    [null],
    [good, 7],
    // oxlint-disable-next-line no-sparse-arrays -- a hole is the point
    [good, , good],
    [getter],
    [Object.create(good)],
    [{ a: 1 }],
    [{ a: 1, p: null }],
    [{ a: 0.5, p: { x: 0 } }],
    [{ a: 1, n: null, p: { x: 0 } }],
  ])
    expect(() => has(bad, 1)).toThrow(/invalid argument xs/);
  expect(has([{ a: 8, p: { x: 4 } }], 8)).toBe(true);
  for (const bad of [
    { a: 0, p: { x: 3 } },
    { a: 9, p: { x: 3 } },
    { a: 8, p: { x: 5 } },
  ])
    expect(() => has([bad], 1)).toThrow(/precondition failed/);
});

test('a guard cannot use a callback parameter that hides the array', async () => {
  const source = `${prelude}
export function f(xs: readonly S[], ys: readonly int[]): int {
  requires(ys.every((xs) => xs > 0) && xs.every((x) => ys.some((xs) => xs === x.a)));
  return xs.length;
}`;
  const result = await compile([save(source)], { checkedExports: true });
  expect(result.outputs).toEqual([]);
  expect(result.diagnostics.length).toBeGreaterThan(0);
});

test('a function of a package can take one', async () => {
  const root = join(dir, 'project');
  mkdirSync(join(root, 'node_modules/acme'), { recursive: true });
  writeFileSync(join(root, 'node_modules/acme/package.json'), '{ "name": "acme", "types": "index.d.ts" }');
  writeFileSync(
    join(root, 'node_modules/acme/index.d.ts'),
    '/** @ensures result >= 0n */\nexport declare function sum(xs: readonly { readonly v: bigint }[]): bigint;\n',
  );
  const file = join(root, 'main.ts');
  writeFileSync(
    file,
    `import { sum } from 'acme';
/** @ensures result >= 0n */
export function f(xs: readonly { readonly v: bigint }[]): bigint { return sum(xs); }`,
  );
  const report = await verify([file]);
  expect(report.verified).toEqual(['f']);
  expect(report.diagnostics).toEqual([]);
});

test('a field can be a condition', async () => {
  const report = await check(`
export function named(xs: readonly Item[]): int {
  requires(xs.length > 0);
  ensures((r: int) => (r === 1) === (xs[0].name !== ''));
  if (xs[0].name) return 1;
  return 0;
}
export function priced(xs: readonly Item[]): boolean {
  ensures((r: boolean) => r === xs.some((x) => x.price !== 0));
  return xs.some((x) => x.price);
}
export function wrong(xs: readonly Item[]): boolean {
  ensures((r: boolean) => r === xs.some((x) => x.w !== 0));
  return xs.some((x) => x.w);
}`);
  expect(report.verified).toEqual(expect.arrayContaining(['named', 'priced']));
  // NaN is not 0, and it is false as a condition.
  expect(report.verified).not.toContain('wrong');
});

test('a guard reads an outer element where an inner callback uses the name of its index', async () => {
  const source = `
/** @requires xs.every((x, i) => ys.some((y, i) => x.a === y.a))
 *  @ensures xs.length === 0 || result */
export function covered(xs: readonly { readonly a: number }[], ys: readonly { readonly a: number }[]): boolean {
  return ys.length > 0;
}
/** @requires xs.every((x, i) => ks.every((i) => x.a > i)) */
export function above(xs: readonly { readonly a: number }[], ks: readonly number[]): boolean {
  return true;
}
/** @requires xs.every(({ a }, i) => i === 0 || ks.every((k, i) => a > k + i)) */
export function pattern(xs: readonly { readonly a: number }[], ks: readonly number[]): boolean {
  return true;
}
/** @ensures result === xs.every(({ a }, i) => ys.some(({ a: b }, i) => a === b)) */
export function same(xs: readonly { readonly a: number }[], ys: readonly { readonly a: number }[]): boolean {
  return xs.every((x) => ys.some((y) => x.a === y.a));
}`;
  const result = await compile([save(source)], { checkedExports: true });
  expect(result.diagnostics).toEqual([]);
  const { covered, above, pattern, same } = await load(result.outputs[0].javascript);
  const of = (...values: number[]) => values.map((a) => ({ a }));
  expect(covered(of(1, 2), of(2, 1))).toBe(true);
  expect(() => covered(of(1, 5), of(1, 9))).toThrow(/precondition failed/);
  expect(above(of(5, 6), [2])).toBe(true);
  expect(() => above(of(0, 9), [1, 1])).toThrow(/precondition failed/);
  expect(pattern(of(0, 9), [7, 7])).toBe(true);
  expect(() => pattern(of(0, 8), [7, 7])).toThrow(/precondition failed/);
  expect(same(of(1, 2), of(2, 1))).toBe(true);
  expect(same(of(1, 5), of(1, 9))).toBe(false);
});

test('the elements can have a utility type', async () => {
  const report = await check(`
interface A { a: int; b: string; c?: int }
export function picked(xs: readonly Pick<A, 'a'>[]): int {
  requires(xs.length > 0); ensures((r: int) => r === xs[0].a); return xs[0].a;
}
export function frozen(xs: Readonly<A>[]): boolean {
  ensures((r: boolean) => r === xs.every((x) => x.a > 0)); return xs.every(({ a }) => a > 0);
}
export function partial(xs: readonly Partial<A>[]): int {
  requires(xs.length > 0); ensures((r: int) => r === (xs[0].a === undefined ? 7 : xs[0].a)); return xs[0].a ?? 7;
}
export function needed(xs: readonly Required<A>[]): int {
  requires(xs.length > 0); ensures((r: int) => r === xs[0].c); return xs[0].c;
}
export function wrongPicked(xs: readonly Pick<A, 'a'>[]): int {
  requires(xs.length > 0); ensures((r: int) => r > 0); return xs[0].a;
}
// False for [{}].
export function wrongPartial(xs: readonly Partial<A>[]): boolean {
  requires(xs.length > 0); ensures((r: boolean) => r); return xs[0].a !== undefined;
}
// False for [{}] and [{ a: 7 }].
export function wrongDefault(xs: readonly Partial<A>[]): int {
  requires(xs.length > 0); ensures((r: int) => r !== 7); return xs[0].a ?? 7;
}`);
  const names = report.verified.filter((name) => !['one', 'first', 'other', 'maybe', 'same'].includes(name));
  expect(names).toEqual(['picked', 'frozen', 'partial', 'needed']);
  const failure = report.diagnostics.find((d) => d.counterexample?.xs?.includes('a: undefined'));
  expect(failure?.message).toBe('Postcondition failed');
  const left = await check(
    `export function f(xs: readonly Omit<S, 'a'>[]): int { return xs.length > 0 ? xs[0].a : 0; }`,
  );
  expect(left.verified).not.toContain('f');
});

test('a guard with nested patterns reads elements of utility types', async () => {
  const source = `
interface A { a: number; b: string }
/** @requires xs.every(({ a }, i) => ys.some(({ a: b, b: a }, i) => b === undefined ? a === 'any' : b > i) && (i > 0 || a > 0)) */
export function f(xs: readonly Pick<A, 'a'>[], ys: Partial<A>[]): number { return xs.length; }
/** @requires xs.every(({ a }, i) => ys.some(({ a: b }, i) => a === (b ?? 7))) */
export function g(xs: readonly Readonly<A>[], ys: readonly Partial<A>[]): number { return ys.length; }`;
  const result = await compile([save(source)], { checkedExports: true });
  expect(result.diagnostics).toEqual([]);
  const { f, g } = await load(result.outputs[0].javascript);
  expect(f([{ a: 1 }], [{ b: 'any' }])).toBe(1);
  expect(f([{ a: 1 }, { a: 0 }], [{}, { a: 2 }])).toBe(2);
  expect(() => f([{ a: 1 }], [{}, { a: 1 }])).toThrow(/precondition failed/);
  expect(() => f([{ a: 0 }], [{ a: 2 }])).toThrow(/precondition failed/);
  expect(() => f([{}], [{ a: 2 }])).toThrow(/invalid argument xs\[i\]\.a/);
  const [one, seven] = [1, 7].map((a) => ({ a, b: '' }));
  expect(g([one, seven], [{}, { a: 1 }])).toBe(2);
  expect(() => g([one, seven], [{ a: 1 }, { a: 2 }])).toThrow(/precondition failed/);
});

test('a repeated type assertion on an element still checks bounds and the postcondition', async () => {
  const source = (requires: string, value: string) => `/** @requires ${requires}
 * @ensures result.a === ${value} */
export function f(xs: readonly S[]): S { return xs[0] as S; }`;
  const good = await check(source('xs.length > 0', 'xs[0].a'));
  expect(good.diagnostics).toEqual([]);
  expect(good.verified).toContain('f');
  const bad = await check('export function f(xs: readonly S[]): S { return xs[0] as S; }');
  expect(bad.diagnostics[0]?.message).toContain('Array index out of bounds');
  expect((await check(source('xs.length > 0', 'xs[0].b'))).diagnostics[0]?.message).toContain('Postcondition failed');
});

test('choose an optional record parameter before reading a fallback element', async () => {
  const source = (condition: string) => `/** @requires hit !== undefined || xs.length > 0
 * @ensures ${condition} */
export function f(xs: readonly S[], hit?: S): S { return hit ?? xs[0]; }`;
  const report = await check(source('hit === undefined ? result.a === xs[0].a : result.a === hit.a'));
  expect(report.diagnostics).toEqual([]);
  expect((await check(source('result.a === xs[0].a'))).verified).not.toContain('f');
});

test.each(['number', 'string', 'boolean', 'bigint'])('infer a sliced %s array result', async (type) => {
  const source = (claim: string) => `/** @ensures ${claim} */
 export function f(xs: readonly ${type}[]) { return xs.slice(1); }`;
  const good = await check(source('result.length <= xs.length'));
  expect(good.diagnostics).toEqual([]);
  expect(good.verified).toContain('f');
  expect((await check(source('result.length === xs.length'))).diagnostics[0]?.message).toContain(
    'Postcondition failed',
  );
});

// The array copied into a graph and the search index belong to unrelated classes (#3119).
test('a private Map does not replace an array with the same name', async () => {
  const property = "result.startsWith('start') && result.endsWith('end')";
  await expectProofPair(
    {
      source: `interface NodeEntry { type: string; filePath?: string }
interface Graph { nodes: NodeEntry[] }
export class Builder {
  private readonly nodes: NodeEntry[] = [];
  build(): Graph { return { nodes: [...this.nodes] }; }
}
export class Search {
  private nodes = new Map<string, NodeEntry>();
  update(nodes: NodeEntry[]) { this.nodes = new Map(nodes.map(n => [n.type, n])); }
}
/** @ensures target: ${property} */
export function subject(graph: Graph): string {
  const paths = graph.nodes.filter(n => n.type === 'file' && n.filePath).map(n => n.filePath!);
  return 'start' + paths.map(f => '  - ' + f).join('\\n') + 'end';
}`,
      property,
      replacement: "result.startsWith('end')",
      witness: {},
    },
    (files) => verify(files, { contractsOnly: true }),
  );
});
