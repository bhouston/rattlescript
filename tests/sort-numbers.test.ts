import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
import { runCases } from './record-cases.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-sort-numbers-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const head = `/// <reference lib="es2023" />
import { ensures, invariant, requires, type int } from '@verifyscript/core';
`;
const xs = { params: 'xs: readonly number[]', result: 'number' };
const two = { params: 'a: number, b: number', result: 'number' };
const finite = 'xs.length > 0 && xs.every((v) => Number.isFinite(v))';
const known = 'xs.length > 0 && xs.every((v) => !Number.isNaN(v))';

test('sorts a copy of an array of numbers', async () => {
  await runCases(head, [
    {
      ...xs,
      name: 'rightSmallest',
      requires: finite,
      ensures: 'xs.every((v) => r <= v)',
      body: 'const ys = xs.slice().sort((a, b) => a - b); return ys[0];',
    },
    // Infinity - Infinity is NaN, which sort takes as 0.
    {
      ...xs,
      name: 'rightLargest',
      requires: known,
      ensures: 'xs.every((v) => r >= v)',
      body: 'return [...xs].sort((a, b) => b - a)[0];',
    },
    {
      ...xs,
      name: 'rightThreeWay',
      requires: known,
      ensures: 'xs.every((v) => r >= v)',
      body: 'const ys = xs.toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0)); return ys[ys.length - 1];',
    },
    {
      ...xs,
      name: 'rightOrder',
      result: 'number[]',
      requires: finite,
      ensures: 'r.length === xs.length && r.every((v, i) => i === 0 || r[i - 1] <= v)',
      body: 'const ys = xs.slice(); return ys.sort((a, b) => a - b);',
    },
    {
      ...xs,
      name: 'rightInPlace',
      requires: finite,
      ensures: 'xs.every((v) => r <= v)',
      body: 'const ys = xs.slice(); if (xs.length > 1) ys.sort((a, b) => a - b); return ys[0];',
    },
    // The elements stay the same ones in any order, also with NaN.
    {
      ...xs,
      name: 'rightMember',
      requires: 'xs.length > 0',
      ensures: 'xs.some((v) => Object.is(v, r))',
      body: 'return xs.slice().sort((a, b) => a - b)[0];',
    },
    {
      ...two,
      name: 'rightPushed',
      requires: 'Number.isFinite(a) && Number.isFinite(b)',
      ensures: 'r === Math.max(a, b)',
      body: 'const ys: number[] = [a]; ys.push(b); ys.sort((x, y) => y - x); ys.push(ys[0]); return ys[2];',
    },
    {
      ...xs,
      name: 'wrongUnsorted',
      requires: finite,
      ensures: 'r === xs[0]',
      body: 'return xs.slice().sort((a, b) => a - b)[0];',
      breaks: '[[2, 1]]',
    },
    {
      ...xs,
      name: 'wrongDescending',
      requires: finite,
      ensures: 'xs.every((v) => r <= v)',
      body: 'const ys = xs.slice(); ys.sort((a, b) => b - a); return ys[0];',
      breaks: '[[1, 2]]',
    },
    {
      ...two,
      name: 'wrongNaN',
      ensures: 'Number.isNaN(b) || r <= b',
      body: 'const ys = [a, b]; ys.sort((x, y) => x - y); return ys[0];',
      breaks: '[NaN, 1]',
    },
    {
      ...two,
      name: 'wrongZero',
      requires: 'a === 0 && b === 0',
      ensures: 'Object.is(r, 0)',
      body: 'const ys: number[] = []; ys.push(a, b); ys.sort((x, y) => x - y); return ys[0];',
      breaks: '[-0, 0]',
    },
    {
      ...xs,
      name: 'wrongDistinct',
      params: 'xs: readonly int[]',
      requires: 'xs.length > 1',
      ensures: 'xs.every((v) => r < v)',
      body: 'return xs.slice().sort((a, b) => a - b)[0];',
      breaks: '[[1, 1]]',
    },
  ]);
}, 180_000);

const order = 'Expected sort((a, b) => a - b)';
const alias = 'A mutable local array cannot be aliased';
test.each([
  ['return xs.sort((a, b) => a - b)[0];', 'Array parameter xs is changed here'],
  ['xs.sort((a, b) => a - b); return 0;', 'Array parameter xs is changed here'],
  ['const ys = xs; ys.sort((a, b) => a - b); return xs[0];', 'can only be read here'],
  ['const ys = id(xs); ys.sort((a, b) => a - b); return xs[0];', 'sort changes this array, which other code may hold'],
  ['return id(xs).sort((a, b) => a - b)[0];', 'Sort a copy, as in xs.slice()'],
  ['const ys = xs.length > 1 ? xs : [1]; ys.sort((a, b) => a - b); return xs[0];', 'can only be read here'],
  ['const ys = xs.slice(); const zs = ys; ys.sort((a, b) => a - b); return zs[0];', alias],
  ['const ys = xs.slice(); const zs = ys.sort((a, b) => a - b); return zs[0];', 'cannot get another name'],
  ['let ys = [3, 1]; const zs = [2, 1]; ys = [0, 1]; ys.sort((a, b) => a - b); return zs[0];', 'Use a const'],
  ['return xs.slice().sort()[0];', order],
  ['return xs.slice().sort((a, b) => a - a)[0];', order],
  ['return xs.slice().sort((a, b) => a + b)[0];', order],
  ['return xs.slice().sort((a, b) => a > b ? 1 : 0)[0];', order],
  ['return [String(xs[0])].sort().length;', 'sort is supported only for an array of numbers'],
])('refuses %s', async (body, message) => {
  const path = join(dir, 'refused.ts');
  writeFileSync(
    path,
    `export function id(v: number[]): number[] { return v; }\nexport function f(xs: number[]): number { ${body} }`,
  );
  const { verified, diagnostics } = await verify([path]);
  expect(verified).not.toContain('f');
  expect(diagnostics.map((d) => d.message).join('\n')).toContain(message);
});
