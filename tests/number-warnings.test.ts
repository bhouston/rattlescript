import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify, type Options } from '../packages/core/src/index.js';

const root = mkdtempSync(join(tmpdir(), 'rattlescript-number-warnings-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const imported = `import type { int, float64, uint8 } from '@rattlescript/core';\n`;
/** The warnings of the first file, as `line:column subject has the type …`. */
async function warnings(files: Record<string, string>, options: Options = {}) {
  for (const [name, text] of Object.entries(files)) writeFileSync(join(root, name), text);
  const [first] = Object.keys(files);
  const report = await verify([join(root, first!)], { warnNumberTypes: true, ...options });
  return report.warnings!.map(
    ({ file, line, column, message }) =>
      `${basename(file) === first ? '' : basename(file) + ':'}${line}:${column} ${message.split('. ')[0]}`,
  );
}
const contract = '/** @ensures true */\n';
const body = (code: string, params = 'x: float64') =>
  `${imported}${contract}export function f(${params}): boolean {\n${code}\nreturn true; }`;

test('warns about the parameters and results of a function with a contract', async () => {
  const code = (type: string) => `${imported}${contract}export function f(count: ${type}): ${type} { return count; }`;
  expect(await warnings({ 'a.ts': code('number') })).toEqual([
    '3:19 count has the type number',
    '3:35 The result of f has the type number',
  ]);
  for (const type of ['float64', 'int', 'uint8']) expect(await warnings({ 'a.ts': code(type) })).toEqual([]);
  // Without a contract, and with one that is only a numeric type.
  const plain = (type: string) =>
    `${imported}export function f(count: number, i: ${type}): boolean { return i > count; }`;
  expect(await warnings({ 'a.ts': plain('number') })).toEqual([]);
  expect(await warnings({ 'a.ts': plain('int') })).toEqual(['2:19 count has the type number']);
});

test('names a type that fits an index first', async () => {
  writeFileSync(
    join(root, 'index.ts'),
    `${contract}export function f(xs: readonly boolean[], i: number, n: number): boolean { return (xs[i] ?? true) || n > 0; }`,
  );
  const report = await verify([join(root, 'index.ts')], { warnNumberTypes: true });
  expect(report.warnings!.map((w) => w.message)).toEqual([
    'i has the type number. Declare i as int if it is always whole, or as float64 if it can be any number',
    'n has the type number. Declare it as int, uint32, float32 or another numeric type, or as float64 if it can be any number',
  ]);
});

test('changes neither the results nor the diagnostics', async () => {
  const file = join(root, 'same.ts');
  writeFileSync(
    file,
    `/** @ensures result > x */\nexport function f(x: number): number { return x; }\n${contract}export const g = (x: number) => x;`,
  );
  const { warnings: found, ...rest } = await verify([file], { warnNumberTypes: true });
  expect(found).toHaveLength(3);
  expect(rest).toEqual(await verify([file]));
  expect(rest.diagnostics).toHaveLength(1);
});

test.each([
  ['readonly number[]', ['3:19 p has the type readonly number[]']],
  ['number | null', ['3:19 p has the type number | null']],
  ['{ a: number; b: int; c: { d: number } }', ['3:24 a has the type number', '3:48 d has the type number']],
  ['(v: number, i: int) => number', ['3:23 v has the type number', '3:45 The result of p has the type number']],
  ['readonly int[] | { a: float64 } | bigint', []],
  ['readonly (readonly int[])[number][]', []],
  ['{ [key: number]: int }', []],
])('warns once for each declaration in %s', async (type, expected) => {
  expect(await warnings({ 'a.ts': `${imported}${contract}export function f(p: ${type}): void {}` })).toEqual(expected);
});

test.each([
  // A type that follows from the values.
  ['const n = 4; let k = 0; for (let i = 0; i < 9; i++) k += 2;', []],
  ['let half = 0.5; half = x; let y = x; y = 1;', []],
  ['let total = 0; total += x;', ['4:5 total has the type number']],
  ['let total: float64 = 0; total += x;', []],
  ['let total: number = x;', ['4:5 total has the type number']],
  ['const g = (a: number, b: int) => a > b;', ['4:12 a has the type number']],
  ['const y = x as number;', []],
])('reads the locals in %s', async (code, expected) => {
  expect(await warnings({ 'a.ts': body(code) })).toEqual(expected);
});

test('follows the types and constants that checked code uses', async () => {
  const types = `${imported}
export interface Base { base: number }
export interface Point extends Base { x: number; y: float64; tags: Tags }
export type Tags = readonly number[];
export type Unused = number;
export const limit: number = 5;
export const free = 6;
export const unused: number = 7;`;
  const code = `import type { Point } from './types.js';
import type { Pair } from './pack.js';
import { limit, free } from './types.js';
${contract}export function f(p: Point, q: Pair): boolean { return p.x > limit + free; }`;
  expect(
    await warnings({ 'a.ts': code, 'types.ts': types, 'pack.d.ts': 'export interface Pair { a: number }' }),
  ).toEqual([
    'types.ts:3:25 base has the type number',
    'types.ts:4:39 x has the type number',
    'types.ts:5:13 Tags has the type readonly number[]',
    'types.ts:7:14 limit has the type number',
  ]);
});

test.each([{}, { isolated: true }])('reads the types of JSDoc with %j', async (options) => {
  const code = `/** @typedef {{ a: number, b: int }} Pair */
/**
 * @typedef {object} Size
 * @property {number} w
 * @property {float64} h
 */
/** @typedef {number} Unused */
/**
 * @param {number} a
 * @param {uint8} b
 * @param {Pair} p
 * @param {Size} s
 * @returns {number}
 * @ensures true
 */
export function f(a, b, p, s) {
  /** @type {number} */
  let t = 0;
  /** @type {int} */
  let u = 0;
  return b;
}
/** @param {number} a */
export function g(a) { return a; }
`;
  expect(await warnings({ 'a.js': code }, options)).toEqual([
    '1:17 a has the type number',
    '4:23 w has the type number',
    '9:20 a has the type number',
    '13:14 The result of f has the type number',
    '17:14 t has the type number',
  ]);
});

test('reads the fields and methods of a class with a contract', async () => {
  const code = `${imported}export class C {
  x = 0;
  readonly k = 4;
  y: number = 1;
  z: int = 1;
  /** @ensures result === this.y || this.y !== this.y */
  get(n: number): float64 { return this.y; }
  plain(n: number): number { return n; }
  /** @numeric float64\n * @ensures true */
  chosen(n: number): number { return n; }
}
export class D { x = 0; get(n: number): number { return n; } }`;
  expect(await warnings({ 'a.ts': code })).toEqual([
    '3:3 x has the type number',
    '5:3 y has the type number',
    '8:7 n has the type number',
  ]);
  const script = `export class C {
  constructor() {
    this.x = 0;
    /** @type {number} */
    this.y = 1;
    /** @type {int} */
    this.z = 1;
  }
  /** @ensures true */
  get() { return this.x > 0; }
}`;
  expect(await warnings({ 'a.js': script })).toEqual(['3:10 x has the type number', '4:16 y has the type number']);
});

test('gives positions in a .rts file, and leaves out its clauses', async () => {
  const code = (type: string) => `export function f(x: ${type}, n: int): boolean
  requires forall(0, n, (i) => i >= 0);
  ensures result || !result;
{ let t: ${type} = 0; t = x; return t > 0; }`;
  expect(await warnings({ 'a.rts': code('number') })).toEqual([
    '1:19 x has the type number',
    '4:7 t has the type number',
  ]);
  expect(await warnings({ 'a.rts': code('float64') })).toEqual([]);
});
