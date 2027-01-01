import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { afterAll, expect, test } from 'vitest';
import { compile, verify } from '../packages/core/src/verify.js';
import { runCases } from './record-cases.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-record-storage-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const head = `/// <reference lib="es2023" />
import { ensures, forall, invariant, requires, type int, type uint8 } from '@verifyscript/core';
type Item = { readonly id: int; readonly price: int };
type B = { readonly id: uint8; readonly price: int };
type F = { readonly v: number; readonly s: string };
type R = { readonly id: int; readonly price: number };
type P = { readonly at: { readonly x: number }; readonly n: number };
type Q = { readonly id: int; readonly q: number | null; readonly n?: int };
type U = { readonly kind: 'a'; readonly n: uint8; readonly id: int } | { readonly kind: 'b'; readonly s: string; readonly id: int };
type Line = { readonly item: Item; readonly n: int };
type M = { id: int; price: int };
function sizeOf(xs: readonly Item[]): int { ensures((r: int) => r === xs.length); return xs.length; }
function same(xs: readonly Item[]): readonly Item[] { ensures((r: readonly Item[]) => r.length === xs.length); return xs; }
function first(xs: readonly Item[]): Item { requires(xs.length > 0); ensures((r: Item) => r === xs[0]); return xs[0]; }
function pos(n: int): int { requires(n > 0); ensures((r: int) => r === n); return n; }
function check(n: int): int { ensures((r: int) => r === n && n > 0); if (n <= 0) throw new RangeError('n'); return n; }
`;
const [xs, ys, fs] = ['xs: readonly Item[]', 'ys: readonly Item[]', 'fs: readonly F[]'];
const [rs, qs, us, ls] = ['xs: readonly R[]', 'qs: readonly Q[]', 'us: readonly U[]', 'ls: readonly Line[]'];
const [one, two] = ['{ id: 1, price: 2 }', '{ id: 3, price: 4 }'];

test(
  'at, findLast and findLastIndex give the element that Node gives',
  () =>
    runCases(head, [
      {
        name: 'rightAt',
        params: `${xs}, i: int`,
        result: 'Item | undefined',
        ensures: 'i >= 0 ? r === xs[i] : i + xs.length < 0 ? r === undefined : r === xs[xs.length + i]',
        body: 'return xs.at(i);',
      },
      {
        name: 'rightAtLast',
        params: xs,
        result: 'Item | undefined',
        ensures: 'xs.length === 0 ? r === undefined : r === xs[xs.length - 1]',
        body: 'return xs.at(-1);',
      },
      {
        name: 'wrongAt1',
        params: xs,
        result: 'Item | undefined',
        ensures: 'r !== undefined',
        body: 'return xs.at(-1);',
        breaks: '[[]]',
      },
      { name: 'wrongAt2', params: xs, result: 'int', ensures: 'true', body: 'return xs.at(-1)!.id;', breaks: '[[]]' },
      {
        name: 'wrongAt3',
        params: `${xs}, i: int`,
        result: 'Item | undefined',
        ensures: 'r === xs[i]',
        body: 'return xs.at(i);',
        breaks: `[[${one}], -1]`,
      },
      {
        name: 'wrongAt4',
        params: xs,
        result: 'Item | undefined',
        requires: 'xs.length === 2',
        ensures: 'r === xs[0]',
        body: 'return xs.at(-1);',
        breaks: `[[${one}, ${one}]]`,
      },
      {
        name: 'rightLast',
        params: `${xs}, id: int`,
        result: 'Item | undefined',
        ensures: 'r === undefined ? xs.every((x) => x.id !== id) : r.id === id && xs.includes(r)',
        body: 'return xs.findLast((x) => x.id === id);',
      },
      {
        name: 'rightLast2',
        params: `${xs}, id: int`,
        result: 'boolean',
        requires: 'xs.length > 0 && xs[xs.length - 1].id === id',
        ensures: 'r',
        body: 'return xs.findLast((x) => x.id === id) === xs.at(-1);',
      },
      {
        name: 'rightLastIndex',
        params: `${xs}, id: int`,
        result: 'int',
        ensures:
          'r === -1 ? xs.every((x) => x.id !== id) : xs[r].id === id && forall(r + 1, xs.length, (k) => xs[k].id !== id)',
        body: 'return xs.findLastIndex((x) => x.id === id);',
      },
      {
        name: 'wrongLast1',
        params: `${xs}, id: int`,
        result: 'boolean',
        ensures: 'r',
        body: 'return xs.findLast((x) => x.id === id) === xs.find((x) => x.id === id);',
        breaks: `[[${one}, ${one}], 1]`,
      },
      {
        name: 'wrongLast2',
        params: `${xs}, id: int`,
        result: 'Item | undefined',
        ensures: 'r !== undefined',
        body: 'return xs.findLast((x) => x.id === id);',
        breaks: `[[${one}], 2]`,
      },
      {
        name: 'wrongLast3',
        params: `${xs}, id: int`,
        result: 'int',
        ensures: 'r === xs.findIndex((x) => x.id === id)',
        body: 'return xs.findLastIndex((x) => x.id === id);',
        breaks: `[[${one}, ${one}], 1]`,
      },
      {
        name: 'rightLastScalar',
        params: 'ns: readonly number[]',
        result: 'number',
        ensures: 'r >= 0',
        body: 'return ns.findLast((n) => n > 0) ?? 0;',
      },
      {
        name: 'wrongLastScalar',
        params: 'ns: readonly number[]',
        result: 'boolean',
        requires: 'ns.length === 2 && ns[0] === 1 && ns[1] === 2',
        ensures: 'r',
        body: 'return ns.findLast((n) => n > 0) === 1;',
        breaks: '[[1, 2]]',
      },
    ]),
  200_000,
);

test(
  'a let moves between arrays, and a name taken before keeps its object',
  () =>
    runCases(head, [
      {
        name: 'rightMoveKeeps',
        params: `${xs}, ${ys}`,
        result: 'boolean',
        requires: 'xs.length > 0 && ys.length > 0',
        ensures: 'r',
        body: 'let a = xs[0]; const b = a; a = ys[0]; return b === xs[0] && b.id === xs[0].id && a === ys[0];',
      },
      {
        name: 'wrongMoveKeeps',
        params: `${xs}, ${ys}`,
        result: 'boolean',
        requires: 'xs.length > 0 && ys.length > 0',
        ensures: 'r',
        body: 'let a = xs[0]; const b = a; a = ys[0]; return b === ys[0];',
        breaks: `[[${one}], [${two}]]`,
      },
      {
        name: 'wrongMoveKeeps2',
        params: `${xs}, ${ys}`,
        result: 'int',
        requires: 'xs.length > 0 && ys.length > 0',
        ensures: 'r === ys[0].id',
        body: 'let a = xs[0]; const { id } = a; a = ys[0]; return id;',
        breaks: `[[${one}], [${two}]]`,
      },
      {
        name: 'rightMoveBest',
        params: `${xs}, ${ys}`,
        result: 'Item',
        requires: 'xs.length > 0',
        ensures: 'xs.includes(r) || ys.includes(r)',
        body: 'let a = xs[0]; for (const y of ys) { invariant(xs.includes(a) || ys.includes(a)); if (y.price < a.price) a = y; } return a;',
      },
      {
        name: 'wrongMoveBest',
        params: `${xs}, ${ys}`,
        result: 'Item',
        requires: 'xs.length > 0',
        ensures: 'xs.includes(r)',
        body: 'let a = xs[0]; for (const y of ys) if (y.price < a.price) a = y; return a;',
        breaks: `[[${two}], [${one}]]`,
      },
      {
        name: 'wrongMoveUndef',
        params: `${xs}, ${ys}`,
        result: 'int',
        requires: 'xs.length > 0',
        ensures: 'true',
        body: 'let a = xs[0]; a = ys[0]; return a.id;',
        breaks: `[[${one}], []]`,
      },
      {
        name: 'rightMoveUndef',
        params: `${xs}, ${ys}`,
        result: 'boolean',
        requires: 'xs.length > 0',
        ensures: 'r === (ys.length === 0)',
        body: 'let a = xs[0]; a = ys[0]; return a === undefined;',
      },
      {
        name: 'rightMoveNew',
        params: xs,
        result: 'int',
        requires: 'xs.length > 0',
        ensures: 'r === 7',
        body: 'let a = xs[0]; a = { id: 7, price: 1 }; return a.id;',
      },
      {
        name: 'rightMoveCall',
        params: `${xs}, ${ys}`,
        result: 'boolean',
        requires: 'xs.length > 0 && ys.length > 0',
        ensures: 'r',
        body: 'let a = first(xs); const b = a; a = first(ys); return b === xs[0] && a === ys[0];',
      },
      {
        name: 'wrongMoveNew',
        params: xs,
        result: 'boolean',
        requires: 'xs.length > 0',
        ensures: 'r',
        body: 'let a = xs[0]; a = { id: xs[0].id, price: xs[0].price }; return a === xs[0];',
        breaks: `[[${one}]]`,
      },
      {
        name: 'wrongMoveParam',
        params: `${xs}, p: Item`,
        result: 'boolean',
        requires: 'xs.length > 0',
        ensures: '!r',
        body: 'let a = xs[0]; a = p; return a === xs[0];',
        breaks: `(() => { const o = ${one}; return [[o], o]; })()`,
      },
      {
        name: 'wrongMoveIf',
        params: `${xs}, ${ys}, c: boolean`,
        result: 'int',
        requires: 'xs.length > 0 && ys.length > 0',
        ensures: 'r === ys[0].id',
        body: 'let a = xs[0]; if (c) a = ys[0]; return a.id;',
        breaks: `[[${one}], [${two}], false]`,
      },
      {
        name: 'rightMoveLet',
        params: `${xs}, ${ys}`,
        result: 'boolean',
        requires: 'xs.length > 0 && ys.length > 0',
        ensures: 'r',
        body: 'let a = xs[0]; let b = ys[0]; const c = a; a = b; b = c; return a === ys[0] && b === xs[0];',
      },
      {
        name: 'wrongMoveLet',
        params: `${xs}, ${ys}`,
        result: 'boolean',
        requires: 'xs.length > 0 && ys.length > 0',
        ensures: 'r',
        body: 'let a = xs[0]; let b = ys[0]; a = b; b = a; return b === xs[0];',
        breaks: `[[${one}], [${two}]]`,
      },
      {
        name: 'wrongMoveLoop',
        params: `${xs}, ${ys}`,
        result: 'boolean',
        requires: 'xs.length > 0 && ys.length > 1',
        ensures: 'r',
        body: 'let a = xs[0]; let b = xs[0]; for (const y of ys) { invariant(a !== undefined && b !== undefined); b = a; a = y; } return a === b;',
        breaks: `[[${one}], [${two}, ${two}]]`,
      },
      {
        name: 'rightFin',
        params: `${xs}, ${ys}`,
        result: 'Item',
        requires: 'xs.length > 0 && ys.length > 0',
        ensures: 'r === xs[0]',
        body: 'let a = xs[0]; try { return a; } finally { a = ys[0]; }',
      },
      {
        name: 'wrongFin',
        params: `${xs}, ${ys}`,
        result: 'Item',
        requires: 'xs.length > 0 && ys.length > 0',
        ensures: 'r === ys[0]',
        body: 'let a = xs[0]; try { return a; } finally { a = ys[0]; }',
        breaks: `[[${one}], [${two}]]`,
      },
      {
        name: 'wrongInner',
        params: `${xs}, ${ys}`,
        result: 'int',
        requires: 'xs.length > 0 && ys.length > 0',
        ensures: 'r === xs[0].id',
        body: 'let a = xs[0]; const f = () => a.id; a = ys[0]; return f();',
        breaks: `[[${one}], [${two}]]`,
      },
      {
        name: 'wrongNest',
        params: `${ls}, ${xs}`,
        result: 'int',
        requires: 'ls.length > 1',
        ensures: 'r === 5',
        body: 'let a = ls[0]; const q = a.item; a = { item: { id: 5, price: 6 }, n: 1 }; return q.id;',
        breaks: `[[{ item: ${one}, n: 1 }, { item: ${one}, n: 1 }], []]`,
      },
    ]),
  200_000,
);

test(
  'an array or object literal keeps the objects that it gets',
  () =>
    runCases(head, [
      {
        name: 'rightSpread',
        params: `${xs}, ${ys}`,
        result: 'readonly Item[]',
        requires: 'ys.length > 0',
        ensures: 'r.length === xs.length + 1 && r[xs.length] === ys[0] && xs.every((x, i) => r[i] === x)',
        body: 'return [...xs, ys[0]];',
      },
      {
        name: 'rightSpreadFront',
        params: `${xs}, ${ys}`,
        result: 'readonly Item[]',
        requires: 'ys.length > 0',
        ensures: 'r[0] === ys[0] && r.includes(ys[0]) && r.length === xs.length + ys.length + 1',
        body: 'const y = ys[0]; return [y, ...xs, ...ys];',
      },
      {
        name: 'wrongSpread1',
        params: `${xs}, ${ys}`,
        result: 'readonly Item[]',
        requires: 'ys.length > 0',
        ensures: 'r[0] === ys[0]',
        body: 'return [...xs, ys[0]];',
        breaks: `[[${one}], [${two}]]`,
      },
      {
        name: 'wrongSpread2',
        params: `${xs}, ${ys}`,
        result: 'readonly Item[]',
        requires: 'ys.length > 0',
        ensures: '!xs.includes(r[xs.length])',
        body: 'return [...xs, ys[0]];',
        breaks: `(() => { const o = ${one}; return [[o], [o]]; })()`,
      },
      {
        name: 'wrongSpread3',
        params: `${xs}, ${ys}`,
        result: 'int',
        ensures: 'true',
        body: 'const zs = [...xs, ys[0]]; return zs[xs.length].id;',
        breaks: '[[], []]',
      },
      {
        name: 'wrongSpread4',
        params: xs,
        result: 'int',
        ensures: 'true',
        body: 'const zs = [...xs]; return zs[0].id;',
        breaks: '[[]]',
      },
      {
        name: 'rightLit',
        params: xs,
        result: 'boolean',
        requires: 'xs.length > 0',
        ensures: 'r',
        body: 'const zs = [xs[0], xs[0]]; return zs[0] === zs[1] && zs.length === 2 && zs.indexOf(xs[0]) === 0;',
      },
      {
        name: 'wrongNewSame',
        params: `n: int, ${xs}`,
        result: 'boolean',
        ensures: 'r',
        body: 'const zs: Item[] = [{ id: n, price: 5 }, { id: n, price: 5 }]; return zs[0] === zs[1];',
        breaks: '[1, []]',
      },
      {
        name: 'wrongNewIn',
        params: xs,
        result: 'boolean',
        requires: 'xs.length > 0',
        ensures: 'r',
        body: 'const zs = [{ id: xs[0].id, price: xs[0].price }]; return xs.includes(zs[0]);',
        breaks: `[[${one}]]`,
      },
      {
        name: 'wrongParam1',
        params: `${xs}, p: Item`,
        result: 'boolean',
        requires: 'xs.length > 0',
        ensures: 'r',
        body: 'const zs = [p]; return !xs.includes(zs[0]);',
        breaks: `(() => { const o = ${one}; return [[o], o]; })()`,
      },
      {
        name: 'rightParam',
        params: `${xs}, p: Item`,
        result: 'readonly Item[]',
        ensures: 'r[0].id === p.id && r.length === xs.length + 1',
        body: 'return [p, ...xs];',
      },
      {
        name: 'wrongRange',
        params: `${xs}, n: int`,
        result: 'int',
        ensures: 'n < 256 && n >= 0',
        body: 'const zs: readonly B[] = [{ id: n, price: 1 }]; return zs.length;',
        breaks: '[[], 300]',
      },
      {
        name: 'rightNaN',
        params: `${fs}, v: number`,
        result: 'readonly F[]',
        ensures: 'Object.is(r[0].v, v) && r[0].s === "a"',
        body: 'return [{ v, s: "a" }, ...fs];',
      },
      {
        name: 'wrongNaN',
        params: `${fs}, v: number`,
        result: 'readonly F[]',
        ensures: 'r[0].v === v',
        body: 'return [{ v, s: "a" }, ...fs];',
        breaks: '[[], NaN]',
      },
      {
        name: 'wrongNegZero',
        params: fs,
        result: 'readonly F[]',
        ensures: 'Object.is(r[0].v, 0)',
        body: 'return [{ v: -0, s: "a" }];',
        breaks: '[[]]',
      },
      {
        name: 'rightObjLine',
        params: xs,
        result: 'int',
        requires: 'xs.length > 0',
        ensures: 'r === xs[0].id',
        body: 'const o: Line = { item: xs[0], n: 2 }; return o.item.id;',
      },
      {
        name: 'wrongObjUndef',
        params: xs,
        result: 'int',
        ensures: 'true',
        body: 'const o = { item: xs[0], n: 2 }; return o.item.id;',
        breaks: '[[]]',
      },
      {
        name: 'rightRetUndef',
        params: `n: int, ${xs}`,
        result: 'Item | undefined',
        ensures: 'n > 0 ? r !== undefined && r.id === n : r === undefined',
        body: 'return n > 0 ? { id: n, price: 1 } : undefined;',
      },
      {
        name: 'rightRet',
        params: 'n: int',
        result: 'Item',
        ensures: 'r.id === n',
        body: 'return { id: n, price: 1 };',
      },
      {
        name: 'wrongRetIn',
        params: xs,
        result: 'Item',
        requires: 'xs.length > 0',
        ensures: 'xs.includes(r)',
        body: 'return { id: xs[0].id, price: xs[0].price };',
        breaks: `[[${one}]]`,
      },
      {
        name: 'rightTag',
        params: `${us}, n: uint8`,
        result: 'readonly U[]',
        ensures: 'r[0].kind === "a" && r[0].n === n && r[1].kind === "b"',
        body: 'return [{ kind: "a", n, id: 1 }, { kind: "b", s: "x", id: 2 }, ...us];',
      },
      {
        name: 'wrongTag',
        params: `${us}, n: int`,
        result: 'readonly U[]',
        ensures: 'r[0].kind !== "a" || r[0].n < 256',
        body: 'return [{ kind: "a", n, id: 1 }];',
        breaks: '[[], 300]',
      },
      {
        name: 'rightOrder',
        params: `n: int, ${xs}`,
        result: 'int',
        ensures: 'r === n',
        body: 'const zs: readonly Item[] = [{ price: check(n), id: pos(n) }]; return zs[0].id;',
      },
      {
        name: 'wrongOrder1',
        params: `n: int, ${xs}`,
        result: 'int',
        ensures: 'r === n',
        body: 'const zs: readonly Item[] = [{ id: pos(n), price: check(n) }]; return zs[0].id;',
        breaks: '[0, []]',
      },
      {
        name: 'wrongOrder2',
        params: `n: int, ${xs}`,
        result: 'int',
        ensures: 'r === n',
        body: 'const zs = [{ id: pos(n) }, { id: check(n) }]; return zs[0].id;',
        breaks: '[0, []]',
      },
      {
        name: 'rightNullLit',
        params: qs,
        result: 'readonly Q[]',
        ensures: 'r[0].q === null && r[1].q === 3 && r[0].n === undefined && r[1].n === 4',
        body: 'return [{ id: 1, q: null }, { id: 1, q: 3, n: 4 }];',
      },
      {
        name: 'wrongNullLit',
        params: qs,
        result: 'readonly Q[]',
        ensures: 'r[0].q === 0',
        body: 'return [{ id: 1, q: null }];',
        breaks: '[[]]',
      },
      {
        name: 'wrongUndefLit',
        params: qs,
        result: 'readonly Q[]',
        ensures: 'r[0].n !== undefined',
        body: 'return [{ id: 1, q: null, n: undefined }];',
        breaks: '[[]]',
      },
    ]),
  200_000,
);

test(
  'push adds objects to a local array, and what was read before stays',
  () =>
    runCases(head, [
      {
        name: 'rightPush',
        params: xs,
        result: 'readonly Item[]',
        requires: 'xs.length > 0',
        ensures: 'r.length === 2 && r[0] === xs[0] && r[1].id === 9',
        body: 'const r: Item[] = []; r.push(xs[0]); r.push({ id: 9, price: 1 }); return r;',
      },
      {
        name: 'rightPush2',
        params: xs,
        result: 'Item[]',
        requires: 'xs.length > 0',
        ensures: 'r.length === 3 && r[0] === xs[0] && r[1] === r[2]',
        body: 'const r = [xs[0]]; r.push(xs[0], xs[0]); return r;',
      },
      {
        name: 'rightC',
        params: xs,
        result: 'readonly Item[]',
        ensures: 'r.every((x) => x.price > 0)',
        body: 'const r: Item[] = []; for (const x of xs) { if (x.price > 0) r.push(x); } return r;',
      },
      {
        name: 'rightE',
        params: xs,
        result: 'readonly Item[]',
        ensures: 'r.every((x) => x.price > 0)',
        body: 'const r: Item[] = []; for (const [i, x] of xs.entries()) { invariant(r.length <= i && r.every((y) => y.price > 0)); if (x.price > 0) r.push(x); } return r;',
      },
      {
        name: 'wrongPushLoop',
        params: xs,
        result: 'readonly Item[]',
        ensures: 'r.length === xs.length',
        body: 'const r: Item[] = []; for (const x of xs) { invariant(r.every((y) => y.price < 10)); if (x.price < 10) r.push(x); } return r;',
        breaks: '[[{ id: 1, price: 20 }]]',
      },
      {
        name: 'wrongPushUndef',
        params: xs,
        result: 'int',
        ensures: 'true',
        body: 'const r: Item[] = []; r.push(xs[0]); return r[0].id;',
        breaks: '[[]]',
      },
      {
        name: 'wrongPushRange',
        params: `${xs}, n: int`,
        result: 'int',
        ensures: 'n < 256',
        body: 'const r: B[] = []; r.push({ id: n, price: 1 }); return r.length;',
        breaks: '[[], 300]',
      },
      {
        name: 'rightAfter1',
        params: xs,
        result: 'boolean',
        requires: 'xs.length > 0',
        ensures: 'r',
        body: 'const r: Item[] = []; const a = r[0]; r.push(xs[0]); return a === undefined && r[0] === xs[0];',
      },
      {
        name: 'wrongAfter1',
        params: xs,
        result: 'boolean',
        requires: 'xs.length > 0',
        ensures: 'r',
        body: 'const r: Item[] = []; const a = r[0]; r.push(xs[0]); return a !== undefined;',
        breaks: `[[${one}]]`,
      },
      {
        name: 'wrongAfter3',
        params: xs,
        result: 'boolean',
        requires: 'xs.length > 0',
        ensures: 'r',
        body: 'const r = [xs[0]]; const a = r.at(-1); r.push({ id: 1, price: 1 }); return a === r.at(-1);',
        breaks: `[[${one}]]`,
      },
      {
        name: 'rightAfter4',
        params: xs,
        result: 'int',
        requires: 'xs.length > 0',
        ensures: 'r === 1',
        body: 'const r = [xs[0]]; const q = r.filter((x) => true); const z = [...r]; const s = r.slice(0); r.push(xs[0]); return q.length === 1 && s.length === 1 ? z.length : 5;',
      },
      {
        name: 'rightPushSelf',
        params: xs,
        result: 'boolean',
        requires: 'xs.length > 0',
        ensures: 'r',
        body: 'const r = [xs[0]]; r.push(r[0], { id: r[0].id, price: 3 }); return r[1] === xs[0] && r[2].id === xs[0].id && r.length === 3;',
      },
      {
        name: 'wrongOrder3',
        params: `n: int, ${xs}`,
        result: 'int',
        ensures: 'r === 2',
        body: 'const zs: Item[] = []; zs.push({ id: 1, price: pos(n) }, { price: check(n), id: 1 }); return zs.length;',
        breaks: '[0, []]',
      },
      {
        name: 'wrongCatch',
        params: `n: int, ${xs}`,
        result: 'int',
        ensures: 'r === 0 || r === 2',
        body: 'const r: Item[] = []; try { r.push({ id: 1, price: 1 }); r.push({ id: 1, price: check(n) }); } catch { return r.length; } return r.length;',
        breaks: '[0, []]',
      },
      {
        name: 'wrongGrow',
        params: `${xs}, ${ys}`,
        result: 'boolean',
        requires: 'xs.length > 0 && ys.length > 0',
        ensures: 'r',
        body: 'const r = [xs[0]]; for (const x of r) { invariant(r.length >= 1); if (r.length < 3) r.push(ys[0]); if (x === ys[0]) return false; } return true;',
        breaks: `[[${one}], [${two}]]`,
      },
      {
        name: 'wrongAlloc',
        params: `${xs}, ${ys}`,
        result: 'boolean',
        requires: 'ys.length > 1',
        ensures: 'r',
        body: 'const r: Item[] = []; for (const y of ys) { r.push({ id: 1, price: 1 }); } return r.length < 2 || r[0] === r[1];',
        breaks: `[[], [${one}, ${one}]]`,
      },
      {
        name: 'rightNullPush',
        params: qs,
        result: 'readonly Q[]',
        ensures: 'r.every((x) => x.q !== null)',
        body: 'const r: Q[] = []; for (const x of qs) { if (x.q !== null) r.push(x); } return r;',
      },
      {
        name: 'wrongNullPush',
        params: qs,
        result: 'readonly Q[]',
        ensures: 'r.every((x) => x.q !== null)',
        body: 'const r: Q[] = []; for (const x of qs) { if (x.id > 0) r.push(x); } return r;',
        breaks: '[[{ id: 1, q: null }]]',
      },
    ]),
  200_000,
);

test(
  'map makes a new object for each element',
  () =>
    runCases(head, [
      {
        name: 'rightMap',
        params: xs,
        result: 'readonly Item[]',
        ensures: 'r.length === xs.length && r.every((y, i) => y.id === xs[i].id && y.price === 1)',
        body: 'return xs.map((x) => ({ id: x.id, price: 1 }));',
      },
      {
        name: 'rightMapEntries',
        params: 'm: ReadonlyMap<int, int>',
        result: 'readonly Item[]',
        ensures: 'r.length === m.size && r.every((x) => m.has(x.id))',
        body: 'return [...m].map(([id, price]) => ({ id, price }));',
      },
      {
        name: 'rightMapSame',
        params: xs,
        result: 'readonly Item[]',
        ensures: 'r.every((y, i) => y === xs[i] || xs[i].price > 3)',
        body: 'return xs.map((x) => (x.price > 3 ? { id: x.id, price: 3 } : x));',
      },
      {
        name: 'rightMapBlock',
        params: xs,
        result: 'readonly Item[]',
        ensures: 'r.every((y, i) => y.id === xs[i].id && y.price <= 3)',
        body: 'return xs.map((x) => { const p = x.price; if (p > 3) return { id: x.id, price: 3 }; return x; });',
      },
      {
        name: 'wrongMap1',
        params: xs,
        result: 'readonly Item[]',
        ensures: 'r.every((y, i) => y === xs[i])',
        body: 'return xs.map((x) => ({ id: x.id, price: x.price }));',
        breaks: `[[${one}]]`,
      },
      {
        name: 'wrongMap2',
        params: xs,
        result: 'boolean',
        requires: 'xs.length === 2',
        ensures: 'r',
        body: 'const zs = xs.map((x) => ({ id: 1, price: 1 })); return zs[0] === zs[1];',
        breaks: `[[${one}, ${one}]]`,
      },
      {
        name: 'wrongMap3',
        params: xs,
        result: 'readonly Item[]',
        ensures: 'r.length > 0',
        body: 'return xs.map((x) => ({ id: 1, price: 1 }));',
        breaks: '[[]]',
      },
      {
        name: 'wrongMap4',
        params: `${xs}, ${ys}`,
        result: 'readonly Item[]',
        ensures: 'r.length === xs.length',
        body: 'return xs.map((x, i) => ({ id: ys[i].id, price: 1 }));',
        breaks: `[[${one}], []]`,
      },
      {
        name: 'wrongMap5',
        params: `${xs}, ${ys}`,
        result: 'readonly B[]',
        ensures: 'r.every((b) => b.id < 256)',
        body: 'return xs.map((x, i) => ({ id: x.id, price: 1 }));',
        breaks: '[[{ id: 300, price: 1 }], []]',
      },
      {
        name: 'rightMapPick',
        params: `${xs}, ids: readonly int[]`,
        result: 'readonly Item[]',
        requires: 'ids.every((i) => 0 <= i && i < xs.length)',
        ensures: 'r.every((y, i) => y === xs[ids[i]])',
        body: 'return ids.map((i) => xs[i]);',
      },
      {
        name: 'wrongMapPick',
        params: `${xs}, ids: readonly int[]`,
        result: 'readonly Item[]',
        ensures: 'r.length === ids.length && r.every((x) => x !== undefined)',
        body: 'return ids.map((i) => xs[i]);',
        breaks: `[[${one}], [4]]`,
      },
      {
        name: 'wrongMapF',
        params: fs,
        result: 'readonly F[]',
        ensures: 'r.every((y, i) => y.v === fs[i].v)',
        body: 'return fs.map((f) => ({ v: f.v, s: f.s }));',
        breaks: "[[{ v: NaN, s: '' }]]",
      },
      {
        name: 'wrongMapF0',
        params: fs,
        result: 'readonly F[]',
        ensures: 'r.every((y, i) => Object.is(y.v, fs[i].v))',
        body: 'return fs.map((f) => ({ v: f.v + 0, s: f.s }));',
        breaks: "[[{ v: -0, s: '' }]]",
      },
      {
        name: 'rightMapTag',
        params: xs,
        result: 'readonly U[]',
        requires: 'xs.every((x) => 0 <= x.id && x.id < 256)',
        ensures: 'r.every((u, i) => u.id === xs[i].id && (u.kind === "a") === (xs[i].price > 0))',
        body: 'return xs.map((x) => (x.price > 0 ? { kind: "a", n: x.id, id: x.id } : { kind: "b", s: "", id: x.id }));',
      },
      {
        name: 'rightMapNested',
        params: xs,
        result: 'readonly Line[]',
        ensures: 'r.every((l, i) => l.item.id === xs[i].id && l.n === i)',
        body: 'return xs.map((x, i) => ({ item: x, n: i }));',
      },
      {
        name: 'wrongMapTwice',
        params: `${xs}, ${ys}`,
        result: 'boolean',
        requires: 'xs.length > 0 && ys.length > 0',
        ensures: 'r',
        body: 'const f = (x: Item) => ({ id: x.id, price: 1 }); const a = xs.map(f); const b = xs.map(f); return a[0] === b[0];',
        breaks: `[[${one}], [${two}]]`,
      },
      {
        name: 'wrongMapLoop',
        params: `${xs}, ${ys}`,
        result: 'boolean',
        requires: 'xs.length > 0 && ys.length === 2',
        ensures: 'r',
        body: 'let p = xs[0]; let q = xs[0]; for (const y of ys) { invariant(p !== undefined && q !== undefined); const m = xs.map((x) => ({ id: 1, price: 1 })); q = p; p = m[0]; } return p === q;',
        breaks: `[[${one}], [${two}, ${two}]]`,
      },
      {
        name: 'rightNullMap',
        params: qs,
        result: 'readonly Q[]',
        ensures: 'r.every((x, i) => qs[i].q === null ? x.q === 0 : Object.is(x.q, qs[i].q))',
        body: 'return qs.map((x) => ({ id: x.id, q: x.q ?? 0 }));',
      },
      {
        name: 'wrongNullMap',
        params: qs,
        result: 'readonly Q[]',
        ensures: 'r.every((x) => x.q !== null)',
        body: 'return qs.map((x) => ({ id: x.id, q: x.q }));',
        breaks: '[[{ id: 1, q: null }]]',
      },
    ]),
  200_000,
);

test(
  'toSorted orders the objects by a number field, unless it is NaN somewhere',
  () =>
    runCases(head, [
      {
        name: 'rightLen',
        params: rs,
        result: 'boolean',
        ensures: 'r',
        body: 'const s = xs.toSorted((a, b) => a.price - b.price); return s.length === xs.length;',
      },
      {
        name: 'rightAll',
        params: rs,
        result: 'boolean',
        ensures: 'r',
        body: 'const s = xs.toSorted((a, b) => a.price - b.price); return xs.every((x) => s.includes(x));',
      },
      {
        name: 'rightIn',
        params: rs,
        result: 'boolean',
        ensures: 'r',
        body: 'const s = xs.toSorted((a, b) => a.price - b.price); return s.every((x) => xs.includes(x));',
      },
      {
        name: 'rightOrder',
        params: `n: int, ${xs}`,
        result: 'int',
        ensures: 'r === n',
        body: 'const zs: readonly Item[] = [{ price: check(n), id: pos(n) }]; return zs[0].id;',
      },
      {
        name: 'rightOrderMut',
        params: rs,
        result: 'R[]',
        requires: 'xs.every((x) => !Number.isNaN(x.price))',
        ensures: 'forall(1, r.length, (i) => r[i - 1].price >= r[i].price)',
        body: 'return xs.toSorted((a, b) => b.price - a.price);',
      },
      {
        name: 'rightMin',
        params: rs,
        result: 'R | undefined',
        requires: 'xs.every((x) => !Number.isNaN(x.price))',
        ensures: 'r === undefined ? xs.length === 0 : xs.every((x) => r.price <= x.price)',
        body: 'const s = xs.toSorted((a, b) => a.price - b.price); return s[0];',
      },
      {
        name: 'rightMax',
        params: rs,
        result: 'R | undefined',
        requires: 'xs.every((x) => !Number.isNaN(x.price))',
        ensures: 'r === undefined || xs.every((x) => r.price >= x.price)',
        body: 'const s = xs.toSorted((a, b) => a.price - b.price); return s.at(-1);',
      },
      {
        name: 'rightStable',
        params: rs,
        result: 'boolean',
        requires: 'xs.length === 2 && xs[0].price === xs[1].price',
        ensures: 'r',
        body: 'const s = xs.toSorted((a, b) => b.price - a.price); return s[0] === xs[0] && s[1] === xs[1];',
      },
      {
        name: 'rightThreeWay',
        params: xs,
        result: 'boolean',
        ensures: 'r',
        body: 'const s = xs.toSorted((a,b) => a.price < b.price ? -1 : a.price > b.price ? 1 : 0); return s.length < 2 || s[0].price <= s[1].price;',
      },
      {
        name: 'rightThreeWayStable',
        params: xs,
        result: 'boolean',
        ensures: 'r',
        requires: 'xs.length === 2 && xs[0].id === xs[1].id',
        body: 'return xs.toSorted((a,b) => { return b.id === a.id ? 0 : b.id > a.id ? 1 : -1; })[0] === xs[0];',
      },
      {
        name: 'wrongThreeWay',
        params: xs,
        result: 'boolean',
        ensures: 'r',
        requires: 'xs.length === 2',
        body: 'return xs.toSorted((a,b) => a.id > b.id ? -1 : b.id > a.id ? 1 : 0)[0] === xs[0];',
        breaks: `[[${one}, ${two}]]`,
      },
      {
        name: 'rightNamed',
        params: rs,
        result: 'boolean',
        ensures: 'r',
        body: 'const byId = (a: R, b: R): number => a.id - b.id; const s = xs.toSorted(byId); return s.length < 2 || s[0].id <= s[1].id;',
      },
      {
        name: 'rightChain',
        params: rs,
        result: 'boolean',
        ensures: 'r',
        body: 'const s = xs.filter((x) => x.id > 3).toSorted((a, b) => a.id - b.id).slice(0, 2); return s.every((x) => x.id > 3) && s.length <= 2;',
      },
      {
        name: 'rightUnnamed',
        params: rs,
        result: 'int',
        requires: 'xs.length > 0',
        ensures: 'xs.every((x) => r <= x.id)',
        body: 'return xs.toSorted((a, b) => a.id - b.id)[0].id;',
      },
      {
        name: 'rightNested',
        params: 'fs: readonly P[]',
        result: 'boolean',
        requires: 'fs.length === 2 && fs[0].at.x < fs[1].at.x',
        ensures: 'r',
        body: 'const s = fs.toSorted((a, b) => b.at.x - a.at.x); return s[0] === fs[1];',
      },
      {
        name: 'wrongNaN_c5',
        params: rs,
        result: 'boolean',
        ensures: 'r',
        body: 'const s = xs.toSorted((a, b) => a.price - b.price); return s.length < 2 || s[0].price <= s[1].price;',
        breaks: `[[${one}, { id: 1, price: NaN }]]`,
      },
      {
        name: 'wrongNaNFirst',
        params: rs,
        result: 'boolean',
        requires: 'xs.length === 3 && !Number.isNaN(xs[0].price) && !Number.isNaN(xs[2].price)',
        ensures: 'r',
        body: 'const s = xs.toSorted((a, b) => a.price - b.price); return s[0].price <= s[2].price;',
        breaks: `[[${one}, { id: 1, price: NaN }, { id: 1, price: 1 }]]`,
      },
      {
        name: 'wrongFalseNaN',
        params: rs,
        result: 'boolean',
        requires: 'xs.length === 2 && Number.isNaN(xs[1].price)',
        ensures: '!r',
        body: 'const s = xs.toSorted((a, b) => a.price - b.price); return s.length === 2;',
        breaks: '[[{ id: 2, price: 1 }, { id: 1, price: NaN }]]',
      },
      {
        name: 'wrongStrict',
        params: rs,
        result: 'boolean',
        requires: 'xs.length === 2 && xs.every((x) => !Number.isNaN(x.price))',
        ensures: 'r',
        body: 'const s = xs.toSorted((a, b) => a.price - b.price); return s[0].price < s[1].price;',
        breaks: `[[${one}, ${one}]]`,
      },
      {
        name: 'wrongSameOrder',
        params: rs,
        result: 'boolean',
        requires: 'xs.length === 2',
        ensures: 'r',
        body: 'const s = xs.toSorted((a, b) => a.price - b.price); return s[0] === xs[0];',
        breaks: `[[${one}, { id: 1, price: 1 }]]`,
      },
      {
        name: 'wrongReverseTies',
        params: rs,
        result: 'boolean',
        requires: 'xs.length === 2 && xs[0].price === xs[1].price',
        ensures: 'r',
        body: 'const s = xs.toSorted((a, b) => b.price - a.price); return s[0] === xs[1];',
        breaks: `[[${one}, ${one}]]`,
      },
      {
        name: 'wrongDirection',
        params: rs,
        result: 'boolean',
        requires: 'xs.length === 2 && xs.every((x) => !Number.isNaN(x.price))',
        ensures: 'r',
        body: 'const s = xs.toSorted((a, b) => b.price - a.price); return s[0].price <= s[1].price;',
        breaks: `[[${one}, { id: 1, price: 1 }]]`,
      },
      {
        name: 'wrongEmpty',
        params: rs,
        result: 'int',
        ensures: 'true',
        body: 'const s = xs.toSorted((a, b) => a.id - b.id); return s[0].id;',
        breaks: '[[]]',
      },
      {
        name: 'wrongEmptyUnnamed',
        params: rs,
        result: 'int',
        ensures: 'true',
        body: 'return xs.toSorted((a, b) => a.id - b.id)[0].id;',
        breaks: '[[]]',
      },
      {
        name: 'wrongUnique',
        params: rs,
        result: 'boolean',
        requires: 'xs.length === 2',
        ensures: 'r',
        body: 'const s = xs.toSorted((a, b) => a.price - b.price); return s[0] !== s[1];',
        breaks: `(() => { const x = ${one}; return [[x, x]]; })()`,
      },
      {
        name: 'wrongZero',
        params: rs,
        result: 'boolean',
        requires: 'xs.length === 2 && xs[0].price === 0 && xs[1].price === 0',
        ensures: 'r',
        body: 'const s = xs.toSorted((a, b) => a.price - b.price); return Object.is(s[0].price, -0) || !Object.is(s[1].price, -0);',
        breaks: '[[{ id: 1, price: 0 }, { id: 1, price: -0 }]]',
      },
      {
        name: 'wrongOtherField',
        params: rs,
        result: 'boolean',
        requires: 'xs.length === 2 && xs.every((x) => !Number.isNaN(x.price))',
        ensures: 'r',
        body: 'const s = xs.toSorted((a, b) => a.price - b.price); return s[0].id <= s[1].id;',
        breaks: `[[{ id: 2, price: 1 }, ${one}]]`,
      },
      {
        name: 'wrongFalseReal',
        params: rs,
        result: 'boolean',
        requires: 'xs.length === 3 && xs.every((x) => !Number.isNaN(x.price))',
        ensures: '!r',
        body: 'const s = xs.toSorted((a, b) => a.price - b.price); return s.length === 3;',
        breaks: `[[{ id: 2, price: 1 }, ${one}, ${one}]]`,
      },
    ]),
  200_000,
);

test(
  'a name keeps an object of an element that can be null, and a let has the fields of its type',
  () =>
    runCases(`${head}type At = { readonly x: bigint };\ntype O = { readonly id: int; readonly at: At | null };\n`, [
      {
        name: 'rightKeptField',
        params: 'ps: readonly O[]',
        result: 'boolean',
        requires: 'ps.length > 1',
        ensures: 'r',
        body: `let a: O = ps[0]; const p = a.at; a = { id: 9, at: null }; if (p === null) return ps[0].at === null; return ps[0].at !== null && p.x === ps[0].at.x;`,
      },
      {
        name: 'wrongKeptField',
        params: 'ps: readonly O[]',
        result: 'boolean',
        requires: 'ps.length > 1',
        ensures: 'r',
        body: `let a: O = ps[0]; const p = a.at; a = { id: 9, at: null }; return p === null;`,
        breaks: `[[{ id: 1, at: { x: 1n } }, { id: 2, at: null }]]`,
      },
      {
        name: 'rightKeptOptional',
        params: 'ps: readonly O[]',
        result: 'boolean',
        requires: 'ps.length > 1',
        ensures: 'r',
        body: `let a: O | undefined = ps.at(0); const p = a?.at; a = { id: 9, at: null }; return (p === null) === (ps[0].at === null);`,
      },
      {
        name: 'wrongKeptOptional',
        params: 'ps: readonly O[]',
        result: 'boolean',
        requires: 'ps.length > 1',
        ensures: 'r',
        body: `let a: O | undefined = ps.at(1); const p = a?.at; a = ps[0]; a = { id: 9, at: null }; a = ps[0]; return (p === null) === (a.at === null);`,
        breaks: `[[{ id: 1, at: { x: 1n } }, { id: 2, at: null }]]`,
      },
      {
        name: 'rightPushedField',
        params: 'ps: readonly O[]',
        result: 'boolean',
        requires: 'ps.length > 1',
        ensures: 'r',
        body: `const k: O[] = [ps[0]]; const p = k.at(-1)?.at; k.push(ps[1]); return (p === null) === (ps[0].at === null);`,
      },
      {
        name: 'wrongPushedField',
        params: 'ps: readonly O[]',
        result: 'boolean',
        requires: 'ps.length > 1',
        ensures: 'r',
        body: `const k: O[] = [ps[0]]; const p = k.at(-1)?.at; k.push(ps[1]); return (p === null) === (ps[1].at === null);`,
        breaks: `[[{ id: 1, at: { x: 1n } }, { id: 2, at: null }]]`,
      },
      {
        name: 'rightHeldField',
        params: 'ps: readonly O[]',
        result: 'boolean',
        requires: 'ps.length > 1',
        ensures: 'r',
        body: `const m: readonly { at: At | null }[] = ps.map((p) => ({ at: p.at })); return (m[1].at === null) === (ps[1].at === null);`,
      },
      {
        name: 'wrongHeldField',
        params: 'ps: readonly O[]',
        result: 'boolean',
        requires: 'ps.length > 1',
        ensures: 'r',
        body: `const m: readonly { at: At | null }[] = ps.map((p) => ({ at: p.at })); return m[1].at !== null;`,
        breaks: `[[{ id: 1, at: { x: 1n } }, { id: 2, at: null }]]`,
      },
      {
        name: 'wrongListedField',
        params: 'ps: readonly O[]',
        result: 'boolean',
        requires: 'ps.length > 1',
        ensures: 'r',
        body: `const k = [ps[1].at!]; return k[0].x === k[0].x;`,
        breaks: `[[{ id: 1, at: { x: 1n } }, { id: 2, at: null }]]`,
      },
      {
        name: 'rightDeclared',
        params: xs,
        result: 'boolean',
        requires: 'xs.length > 1',
        ensures: 'r',
        body: `let a: { readonly id: int } = xs[0]; a = { id: 7 }; return a.id === 7;`,
      },
      {
        name: 'wrongDeclared',
        params: xs,
        result: 'boolean',
        requires: 'xs.length > 1',
        ensures: 'r',
        body: `let a: B = xs[0]; a = { id: 7, price: 1 }; return a.id === 8;`,
        breaks: `[[${one}, ${two}]]`,
      },
    ]),
  200_000,
);

test(
  'a function inside a function reads local arrays and lets as they are at the call, and can have its own',
  () =>
    runCases(head, [
      {
        name: 'rightReads',
        params: xs,
        result: 'boolean',
        requires: 'xs.length > 1',
        ensures: 'r',
        body: `const k: Item[] = [xs[0]]; const count = (): int => k.length; const n = count(); k.push(xs[1]); return n === 1 && count() === 2;`,
      },
      {
        name: 'wrongReads',
        params: xs,
        result: 'boolean',
        requires: 'xs.length > 1',
        ensures: 'r',
        body: `const k: Item[] = [xs[0]]; const count = (): int => k.length; const n = count(); k.push(xs[1]); return count() === n;`,
        breaks: `[[${one}, ${two}]]`,
      },
      {
        name: 'rightReadsLet',
        params: xs,
        result: 'boolean',
        requires: 'xs.length > 1',
        ensures: 'r',
        body: `let a: Item = xs[0]; const b = a; const get = (): int => b.id; a = xs.slice(1)[0]; return get() === xs[0].id;`,
      },
      {
        name: 'wrongReadsLet',
        params: xs,
        result: 'boolean',
        requires: 'xs.length > 1',
        ensures: 'r',
        body: `let a: Item = xs[0]; const get = (): int => a.id; const n = get(); a = xs.slice(1)[0]; return get() === n;`,
        breaks: `[[${one}, ${two}]]`,
      },
      {
        name: 'rightInside',
        params: xs,
        result: 'boolean',
        requires: 'xs.length > 1',
        ensures: 'r',
        body: `const f = (n: int): int => { const k: { v: int }[] = []; k.push({ v: n }); let a = k[0]; const b = a; a = { v: 0 }; return b.v; }; return f(3) === 3 && f(4) === 4;`,
      },
      {
        name: 'wrongInside',
        params: xs,
        result: 'boolean',
        requires: 'xs.length > 1',
        ensures: 'r',
        body: `const f = (n: int): int => { const k: { v: int }[] = []; k.push({ v: n }); let a = k[0]; const b = a; a = { v: 0 }; return a.v; }; return f(3) === 3;`,
        breaks: `[[${one}, ${two}]]`,
      },
      {
        name: 'wrongInsideSame',
        params: xs,
        result: 'boolean',
        requires: 'xs.length > 1',
        ensures: 'r',
        body: `const f = (n: int): boolean => { const k = [{ v: n }]; const m = [{ v: n }]; return k[0] === m[0]; }; return f(3);`,
        breaks: `[[${one}, ${two}]]`,
      },
    ]),
  200_000,
);

// Each body says that what it read of an object from outside is still there after an await.
const held = [
  `let a = xs[0]; const t = a.v; await 0; return a.v === t;`,
  `let a: V = { v: '' }; a = xs[0]; const t = a.v; await 0; return a.v === t;`,
  `let a = xs[0]; const b = a; a = { v: '' }; const t = b.v; await 0; return b.v === t;`,
  `const k: V[] = []; k.push(xs[0]); const t = k[0].v; await 0; return k[0].v === t;`,
  `const k: V[] = []; k.push(xs[0]); const t = k[0].v; for (let i = 0; i < 1; i++) await 0; return k[0].v === t;`,
  `const k = [...xs]; const t = k[0].v; await 0; return k[0].v === t;`,
  `const k = [xs[0], { v: '' }]; const t = k[0].v; await 0; return k[0].v === t;`,
  `const k = xs.map((x) => x); const t = k[0].v; await 0; return k[0].v === t;`,
  `const k = xs.map((x) => ({ item: x })); const t = k[0].item.v; await 0; return k[0].item.v === t;`,
  `const o = { item: xs[0] }; const t = o.item.v; await 0; return o.item.v === t;`,
  `const k = ns.toSorted((a, b) => a.n - b.n); const t = k[0].v; await 0; return k[0].v === t;`,
  `const a = xs.at(0); const t = a?.v; await 0; return a?.v === t;`,
  `const a = ns[0]?.at; if (!a) return true; const t = a.v; await 0; return a.v === t;`,
  `let ok = true; const k = xs.slice(); for (const a of k) { const t = a.v; await 0; if (a.v !== t) ok = false; } return ok;`,
  `let ok = true; for (let i = 0; i < 1; i++) { let a = xs[0]; a = { v: '' }; a = xs[0]; const t = a.v; await 0; ok = a.v === t; } return ok;`,
  `const t = xs[0].v; try { const k = [xs[0]]; await 0; return k[0].v === t; } finally { }`,
  `let a = xs[0]; a = { v: '' }; a = xs[0]; const f = (): string => a.v; const t = f(); await 0; return f() === t;`,
  "const k: V[] = []; k.push(xs[0]); const [t] = await Promise.all([load(k[0].v), load('')]); return k[0].v === t;",
  'const k = ns.toSorted((a, b) => a.n - b.n); const t = await Promise.all(k.map((x) => load(x.v))); return k[0].v === t[0];',
  "let a: V = { v: '' }; a = xs[0]; const [t] = await Promise.all([load(a.v), load('')]); return a.v === t;",
];
const again = [
  `let t = ''; { let a: V = { v: '' }; a = xs[0]; t = a.v; } await 0; if (xs.length === 0) return true; let b: V = { v: '' }; b = xs[0]; return b.v === t;`,
  `let t = ''; { const k: V[] = []; k.push(xs[0]); t = k[0].v; } await 0; if (xs.length === 0) return true; const k: V[] = []; k.push(xs[0]); return k[0].v === t;`,
  `const t = xs.map((x) => x)[0].v; await 0; if (xs.length === 0) return true; return xs.map((x) => x)[0].v === t;`,
  `const t = xs.at(-1)?.v; await 0; return xs.at(-1)?.v === t;`,
  `const t = xs[0].v; let ok = true; for (let i = 0; i < 2; i++) { if (xs.length > 0) { const k: V[] = []; k.push(xs[0]); ok = ok && k[0].v === t; } await 0; } return ok;`,
  'const [t] = await Promise.all([load(xs[0].v)]); if (xs.length === 0) return true; const k = [xs[0]]; return k[0].v === t;',
  'const t = await Promise.all(xs.map((x) => ({ v: x.v })).map((x) => load(x.v))); if (xs.length === 0) return true; let a = xs[0]; a = xs.slice()[0]; return a.v === t[0];',
];
const fresh = [
  `await 0; if (xs.length === 0) return true; let a: V = { v: '' }; const k: V[] = []; k.push(xs[0]); a = xs[0]; return a.v === k[0].v;`,
  'const t = xs[0].v; const [a] = await Promise.all([load(xs.map((x) => ({ w: x.v }))[0].w)]); return a === t;',
];

/** What an async function with the body promises while other code changes the objects, and what the check says. */
async function whileWaiting(body: string) {
  const code = `type V = { v: string };
type N = { v: string; n: number; at: V | null };
async function load(s: string): Promise<string> { ensures((r: string) => r === s); return s; }
export async function f(xs: readonly V[], ns: readonly N[]): Promise<boolean> { requires(xs.length > 0 && ns.length > 0); ensures((r: boolean) => r); ${body} }`;
  const path = join(dir, 'waiting.ts');
  writeFileSync(
    path,
    `/// <reference lib="es2023" />\nimport { ensures, requires } from '@verifyscript/core';\n${code}`,
  );
  const { outputText } = ts.transpileModule('const requires = (..._: unknown[]) => {}, ensures = requires;\n' + code, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
  });
  const { f } = await import(/* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(outputText));
  const [a, at] = [{ v: 'a' }, { v: 'a' }];
  const n = { v: 'a', n: 1, at };
  const result = f([a], [n]);
  for (const object of [a, n, at]) object.v = 'b';
  return { report: await verify([path]), result: await result };
}

test.each(held)('an async function cannot hold it while it waits: %s', async (body) => {
  const { report, result } = await whileWaiting(body);
  expect(result).toBe(false);
  expect(report.verified).not.toContain('f');
  expect(report.diagnostics.map((d) => d.message).join('\n')).toContain('Other code can run while');
});

test.each(again)('an await forgets the fields: %s', async (body) => {
  const { report, result } = await whileWaiting(body);
  expect(result).toBe(false);
  expect(report.verified).not.toContain('f');
  expect(report.diagnostics[0]).toHaveProperty('counterexample');
});

test.each(fresh)('after the last await they are values again: %s', async (body) => {
  const { report, result } = await whileWaiting(body);
  expect(result).toBe(true);
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toContain('f');
});

test('the emitted JavaScript gives what the contract says', async () => {
  const path = join(dir, 'emitted.ts');
  writeFileSync(
    path,
    `${head}export function cheap(${xs}, limit: int): Item[] {
  requires(xs.length < 100);
  ensures((r: Item[]) => r.length <= xs.length + 1 && r.every((x) => x.price <= limit));
  const kept: Item[] = [];
  for (const x of xs) if (x.price <= limit) kept.push(x);
  const last = kept.at(-1);
  const all = last === undefined ? kept.slice() : [...kept, { id: last.id, price: last.price }];
  return all.toSorted((a, b) => b.price - a.price);
}`,
  );
  const { diagnostics, outputs } = await compile([path], { checkedExports: true });
  expect(diagnostics).toEqual([]);
  const js = outputs[0]!.javascript.replace(/^import .*$/m, 'const requires = () => {}, ensures = requires;');
  const { cheap } = await import(/* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(js));
  const [a, b, c] = [
    { id: 1, price: 2 },
    { id: 2, price: 9 },
    { id: 3, price: 4 },
  ];
  const result = cheap([a, b, c], 5);
  expect(result).toEqual([c, { id: 3, price: 4 }, a]);
  expect(result[0]).toBe(c);
  expect(result[1]).not.toBe(c);
  expect(result[2]).toBe(a);
}, 200_000);

test('a private literal reads the new id after a direct write', async () => {
  const body = 'const o = { id: 1, price: 1 }; o.id = 4; return o.id;';
  await runCases(head, [
    { name: 'rightId', params: '', result: 'int', body, ensures: 'r === 4' },
    { name: 'wrongId', params: '', result: 'int', body, ensures: 'r === 1', breaks: '[]' },
  ]);
});

test.each([
  // Another name for an array that changes.
  [
    'const r: Item[] = []; const q = r; r.push(xs[0]); return q.length;',
    'Objects in an array are compared by identity',
  ],
  ['const r: Item[] = []; const q = same(r); r.push(xs[0]); return q.length;', 'Pass a copy made with slice'],
  ['const r: Item[] = []; const q = c ? r : r.slice(); r.push(xs[0]); return q.length;', 'cannot get another name'],
  // Changes to objects inside an array.
  ['const r = [{ id: 1, price: 1 }]; r[0].id = 2; return r[0].id;', 'Make a new object'],
  ['const r = [{ id: 1, price: 1 }]; r.push(xs[0]); r.pop(); return r.length;', 'pop'],
  // Objects whose fields are not plain values, and arrays with other elements.
  ['const o = { ...xs[0], id: 1 }; return o.id;', 'Spread an object parameter or a const with an object by its name'],
  ['const o = { get id() { return 1; }, price: 1 }; return o.id;', 'Expected a named data field'],
  ['const zs = xs.map((x) => ({ ...x, id: 1 })); return zs.length;', 'Expected a named data field'],
  ['const zs = [xs[0], , xs[1]]; return zs.length;', 'hole'],
  // Optional fields that a type hides.
  ['const zs: readonly N[] = [...xs]; return zs.length;', 'does not declare note as a plain field'],
  ['const zs: readonly N[] = xs.map((x) => x); return zs.length;', 'needs a field note'],
  [
    'const zs: readonly N[] = xs.filter((x) => x.id > 0); return zs[0].note === undefined ? 1 : 2;',
    'does not declare this field',
  ],
  // Each read of an entry of a Map gives a new array.
  ['let e = [...m][0]; const g = [...m][0]; return e === g ? 1 : 2;', 'Name the key and the value of an entry'],
  // Comparisons without an exact meaning here.
  ['return xs.toSorted((a,b) => a.id < b.id ? -1 : a.price > b.price ? 1 : 0).length;', 'Expected toSorted('],
  ['return xs.toSorted((a,b) => a.id < b.id ? -1 : a.id > b.id ? -1 : 0).length;', 'Expected toSorted('],
  ['return xs.toSorted().length;', 'Expected toSorted('],
  ['return xs.toSorted((a, b) => a.price - b.id).length;', 'Expected toSorted('],
  ['return xs.toSorted((a, b) => a.price - a.price).length;', 'Expected toSorted('],
  ['return xs.toSorted((a, b) => xs[0].price - ys[0].price).length;', 'Expected toSorted('],
  ['return xs.toSorted((a, b) => (a.price < b.price ? -1 : 1)).length;', 'Expected toSorted('],
])('is rejected: %s', async (body, message) => {
  const path = join(dir, 'rejected.ts');
  const extra = 'type N = { readonly id: int; readonly price: int; readonly note?: string };\n';
  writeFileSync(
    path,
    `${head}${extra}export function f(${xs}, ${ys}, c: boolean, m: ReadonlyMap<int, int>): int { ensures((r: int) => r >= 0); ${body} }`,
  );
  const report = await verify([path]);
  expect(report.verified).not.toContain('f');
  expect(report.diagnostics.map((d) => d.message).join('\n')).toContain(message);
});
