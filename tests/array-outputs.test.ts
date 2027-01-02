import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
const dir = mkdtempSync(join(tmpdir(), 'verifyscript-array-outputs-'));
afterAll(() => rmSync(dir, { force: true, recursive: true }));
let i = 0;
async function check(source: string, ext = 'ts') {
  const path = join(dir, 'case' + ++i + '.' + ext);
  writeFileSync(path, source);
  const { verified, diagnostics } = await verify([path]);
  return { verified, messages: diagnostics.map((d) => d.message) };
}

test.each(['target.push(value)', 'target[target.length] = value'])('appends with %s', async (statement) => {
  const source = `/** @requires target.length < 4294967295
 * @ensures target.length === old(target.length) + 1
 * @ensures target[old(target.length)] === value */
export function append(target:string[], value:string):void { ${statement}; }`;
  expect(await check(source)).toEqual({ verified: ['append'], messages: [] });
  expect((await check(source.replace(' + 1', ''))).messages).toContain('Postcondition failed');
  expect((await check(source.replace('target.length < 4294967295', 'true'))).messages.join()).toContain('uint32');
});
test('writes to an array with a JSDoc type', async () => {
  const source = `/** @param {number[]} out
 * @param {readonly number[]} a
 * @requires out.length === 2 && a.length === 2
 * @ensures Object.is(out[0], a[0]) */
export function copy(out,a) {out[0]=a[0]; out[1]=a[1];}`;
  expect(await check(source, 'js')).toEqual({ verified: ['copy'], messages: [] });
  expect((await check(source.replace('out[1]', 'out[2]'), 'js')).messages.join()).toContain('array index in bounds');
});
test('preserves the returned reference through a call', async () => {
  const source = `/** @requires out.length === 2 && a.length === 2
 * @ensures Object.is(out[0], a[0])
 * @ensures result === out */
export function copy(out:number[],a:number[]):number[]{out[0]=a[0]; out[1]=a[1];return out;}
/** @requires out.length === 2 && a.length === 2
 * @ensures result */
export function caller(out:number[],a:number[]):boolean{const b=copy(out,a);return b === out;}`;
  expect(await check(source)).toEqual({ verified: ['copy', 'caller'], messages: [] });
  expect((await check(source.replace('return out;', 'return a;'))).messages.join()).toContain('Postcondition failed');
});

const change = (statement: string, requires: string, ensures: string) => `/** @requires ${requires}
 * @ensures ${ensures} */
export function change(xs: string[], ys: string[]): void { ${statement} }`;

test.each([
  ['xs.reverse();', 'xs.length === 2', 'xs[0] === old(xs[1]) && xs[1] === old(xs[0]) && xs.length === 2'],
  ['xs.reverse(); xs.reverse();', 'xs.length === 3', 'xs[0] === old(xs[0]) && xs[1] === old(xs[1])'],
  ['xs.splice(0, 1);', 'xs.length > 1', 'xs.length === old(xs.length) - 1 && xs[0] === old(xs[1])'],
  ['xs.splice(1, 1);', 'xs.length === 3', 'xs.length === 2 && xs[0] === old(xs[0]) && xs[1] === old(xs[2])'],
  ["xs.splice(1, 0, 'a', 'b');", 'xs.length === 2', "xs.length === 4 && xs[1] === 'a' && xs[3] === old(xs[1])"],
  ["xs.splice(-9, 1, 'z');", 'xs.length === 2', "xs.length === 2 && xs[0] === 'z' && xs[1] === old(xs[1])"],
  ["xs.splice(9, 5, 'z');", 'xs.length === 2', "xs.length === 3 && xs[2] === 'z'"],
  ['xs.splice(-2);', 'xs.length === 3', 'xs.length === 1 && xs[0] === old(xs[0])'],
  ['xs.splice(1, -3);', 'xs.length === 2', 'xs.length === 2 && xs[1] === old(xs[1])'],
])('%s moves the elements', async (statement, requires, ensures) => {
  expect(await check(change(statement, requires, ensures))).toEqual({ verified: ['change'], messages: [] });
  expect(await check(change(statement, requires, `!(${ensures})`))).toEqual({
    verified: [],
    messages: ['Postcondition failed'],
  });
});

test('reverse and splice also change another name of the array', async () => {
  const [requires, ensures] = ['xs.length === 2 && ys.length === 2', 'ys[0] === old(ys[0])'];
  for (const statement of ['xs.reverse();', 'xs.splice(0, 0, xs[1]!);']) {
    expect((await check(change(statement, requires, ensures))).messages).toEqual(['Postcondition failed']);
    expect((await check(change(statement, requires + ' && !Object.is(xs, ys)', ensures))).verified).toEqual(['change']);
  }
});

test('reverse and splice have limits', async () => {
  for (const [statement, message] of [
    ['return xs.reverse().length;', 'Array parameter xs is changed here'],
    ['const removed = xs.splice(0, 1); return removed.length;', 'Array parameter xs is changed here'],
    ['xs.splice(0, 0, ...xs); return 0;', 'Give splice each element as an argument of its own'],
    ["xs.splice(0, 0, 'a'); return 0;", 'uint32'],
    ['xs.splice(0, 1); return xs[0]!.length;', 'out of bounds'],
  ] as const) {
    const { verified, messages } = await check(`export function change(xs: string[]): number { ${statement} }`);
    expect(verified, statement).toEqual([]);
    expect(messages.join(), statement).toContain(message);
  }
});

test('a function that changes an object returns an array of its own', async () => {
  const source = (ensures: string, body: string, result = 'readonly number[]') => `interface P { x: number }
/** @ensures ${ensures} */
export function f(p: P, xs: readonly number[]): ${result} { ${body} }`;
  for (const [body, right, wrong] of [
    ['p.x = 1; return [2];', 'p.x === 1 && result.length === 1 && result[0] === 2', 'result.length === 2'],
    ['const r = [p.x]; p.x = 1; return r;', 'Object.is(result[0], old(p.x))', 'result[0] === 1'],
    ['p.x = 1; return [p.x];', 'result[0] === 1', 'Object.is(result[0], old(p.x))'],
    ['p.x = 1; return xs;', 'result === xs', 'result !== xs'],
    ['p.x = 1; return xs.map((x) => x);', 'result.length === xs.length', 'result === xs'],
  ] as const) {
    expect(await check(source(right, body)), body).toEqual({ verified: ['f'], messages: [] });
    expect(await check(source(wrong, body)), body).toEqual({ verified: [], messages: ['Postcondition failed'] });
  }
  expect((await check(source('true', 'p.x = 1; return [xs[0]!];', 'number[]'))).messages).toEqual([
    'Array index out of bounds',
  ]);
  expect((await check(source('true', 'p.x = 1; return [p];', 'readonly P[]'))).messages.join()).toContain(
    'or an array of those if it is synchronous',
  );
  const caller = `${source('true', 'p.x = 1; return [2];')}
export function g(p: P, xs: readonly number[]): number { const r = f(p, xs); return r.length; }`;
  const called = await check(caller);
  expect(called.verified).toEqual(['f']);
  expect(called.messages.join()).toContain('another function cannot call it');
});

const inside = '0 <= i && i < xs.length && 0 <= j && j < xs.length';
const assign = (
  type: string,
  statement: string,
  ensures: string,
  requires = inside,
) => `import type { int } from '@verifyscript/core';
/** @requires ${requires}
 * @ensures ${ensures} */
export function assign(xs: ${type}[], i: int, j: int, ys: ${type}[]): void { ${statement} }`;
const exchange = '[xs[i], xs[j]] = [xs[j]!, xs[i]!];';
const exchanged = 'Object.is(xs[i], old(xs[j])) && Object.is(xs[j], old(xs[i])) && xs.length === old(xs.length)';

test.each(['number', 'string', 'bigint', 'boolean'])('a pattern swaps two elements of a %s array', async (type) => {
  expect(await check(assign(type, exchange, exchanged))).toEqual({ verified: ['assign'], messages: [] });
  for (const ensures of ['xs[i] === old(xs[i])', 'xs[i] === old(xs[j]) && xs[j] === old(xs[j])'])
    expect(await check(assign(type, exchange, ensures)), ensures).toEqual({
      verified: [],
      messages: ['Postcondition failed'],
    });
});

test('a pattern reads all values before it writes the first element', async () => {
  const cases: [string, string, string, string?][] = [
    ['number', '[xs[i], xs[j]] = [1, 2];', 'xs[j] === 2 && (i === j || xs[i] === 1)', 'xs[i] === 1'],
    ['number', '[xs[0], xs[xs[0]!]] = [1, 7];', 'xs[1] === 7', 'xs[2] === 7'],
    ['string', '[xs[0], xs[1], xs[2]] = [xs[1]!, xs[2]!, xs[0]!];', 'xs[2] === old(xs[0])', 'xs[2] === old(xs[1])'],
    [
      'string',
      '[xs[0], ys[0]] = [ys[0]!, xs[0]!];',
      'xs[0] === old(ys[0]) && ys[0] === old(xs[0])',
      'xs[0] === old(xs[0])',
    ],
  ];
  for (const [type, statement, right, wrong] of cases) {
    const requires = inside + ' && xs.length === 3 && ys.length === 3' + (type === 'number' ? ' && xs[0] === 2' : '');
    expect(await check(assign(type, statement, right, requires)), statement).toEqual({
      verified: ['assign'],
      messages: [],
    });
    expect((await check(assign(type, statement, wrong!, requires))).messages, statement).toEqual([
      'Postcondition failed',
    ]);
  }
});

test('a pattern also changes another name of the array, and a caller knows it', async () => {
  const kept = 'ys.length === 0 || Object.is(ys[0], old(ys[0]))';
  expect((await check(assign('number', exchange, kept))).messages).toEqual(['Postcondition failed']);
  expect((await check(assign('number', exchange, kept, inside + ' && !Object.is(xs, ys)'))).verified).toEqual([
    'assign',
  ]);
  const caller = (ensures: string) => `${assign('number', exchange, exchanged)}
/** @requires xs.length === 2
 * @ensures ${ensures} */
export function twice(xs: number[]): void { assign(xs, 0, 1, xs); }`;
  expect((await check(caller('Object.is(xs[0], old(xs[1]))'))).verified).toEqual(['assign', 'twice']);
  expect((await check(caller('Object.is(xs[0], old(xs[0]))'))).verified).toEqual(['assign']);
});

test('a pattern that assigns elements has limits', async () => {
  for (const [statement, message, requires] of [
    [exchange, 'out of bounds', '0 <= i && i < xs.length && 0 <= j'],
    [exchange, 'out of bounds', '0 <= i && i <= xs.length && 0 <= j && j < xs.length'],
    ['[xs[i], xs[j]] = [1];', 'TS2493', inside],
    ['[xs[i], , xs[j]] = [1, 2, 3];', 'Write each field of the object separately', inside],
    ['[xs[i], ...ys] = [1, 2];', 'Write each field of the object separately', inside],
    ['[xs[i], xs[j]] = [...ys];', 'Write each field of the object separately', inside],
    ['[xs[i], xs[j]] = ys;', 'Write each field of the object separately', inside],
    ['[xs[i] = 3, xs[j]] = [1, 2];', 'Write each field of the object separately', inside],
  ] as const) {
    const { verified, messages } = await check(assign('number', statement, 'true', requires));
    expect(verified, statement).toEqual([]);
    expect(messages.join(), statement).toContain(message);
  }
});

test('Object.is compares texts, bigints and booleans', async () => {
  const same = (type: string, ensures: string) => `/** @ensures ${ensures} */
export function same(a: ${type}, b: ${type}): boolean { return Object.is(a, b); }`;
  for (const type of ['string', 'bigint', 'boolean', 'string | null']) {
    expect(await check(same(type, 'result === (a === b)')), type).toEqual({ verified: ['same'], messages: [] });
    for (const wrong of ['result', '!result', '!Object.is(a, b) === result'])
      expect((await check(same(type, wrong))).messages, type).toEqual(['Postcondition failed']);
  }
});

test('local splice normalizes an integer start and saves at most one deleted item', async () => {
  const source = `/** @param {int} index
 * @param {readonly number[]} list
 * @returns {number[]}
 * @ensures result.length <= list.length */
export function remove(index, list) {
  const result = list.slice();
  result.splice(index, 1);
  return result;
}
/** @param {readonly number[]} list
 * @returns {int}
 * @ensures result <= 1 */
export function removed(list) {
  const copy = list.slice();
  const item = copy.splice(0, 1);
  return item.length;
}`;
  expect(await check(source, 'js')).toEqual({ verified: ['remove', 'removed'], messages: [] });
  const unsupported = await check(source.replace('index, 1', 'index, 1, 0'), 'js');
  expect(unsupported.messages.join()).toContain('to remove elements');
});

test('push checks capacity for every value and reads all arguments before writing', async () => {
  const source = `/** @requires points.length < 1000
 * @ensures points.length === old(points.length) + 2 */
export function addPoint(points: number[], x: number, y: number): void { points.push(x, y); }`;
  expect(await check(source)).toEqual({ verified: ['addPoint'], messages: [] });
  expect((await check(source.replace('1000', '4294967295'))).messages.join()).toContain('uint32');
  expect((await check(source.replace('x, y);', '...points);'))).messages.join()).toContain('Give push each element');
});

test('an index of 4294967295 is a property and cannot extend the array', async () => {
  const source = `/** @param {number[]} array
 * @param {number} value
 * @returns {number[]}
 * @requires array.length < 4294967295
 * @ensures result === array
 * @ensures array.length === old(array.length) + 1 */
export function append(array, value) { array[array.length] = value; return array; }`;
  expect(await check(source, 'js')).toEqual({ verified: ['append'], messages: [] });
  const full = await check(source.replace('< 4294967295', '=== 4294967295'), 'js');
  expect(full.verified).toEqual([]);
  expect(full.messages.join()).toContain('prove that the array length is less than 4294967295');
  const array: number[] = [];
  array.length = 4294967295;
  array[array.length] = 1;
  expect(array.length).toBe(4294967295);
});

test('returns a nullable array parameter', async () => {
  const source = `/**
 * @param {number[]} out
 * @param {readonly number[]} a
 * @returns {number[] | null}
 * @requires out.length === 1 && a.length === 1
 * @ensures result === null || result === out
 */
export function invert(out, a) {
  if (!a[0]) return null;
  out[0] = 1 / a[0];
  return out;
}`;
  expect(await check(source, 'js')).toEqual({ verified: ['invert'], messages: [] });
  expect((await check(source.replace('result === null || ', ''), 'js')).messages).toContain('Postcondition failed');
});

test('returns a fresh outer array containing the changed vectors', async () => {
  const source = `/**
 * @param {number[]} l
 * @param {number[]} u
 * @param {readonly number[]} a
 * @returns {number[][]}
 * @requires l.length === 1 && u.length === 1 && a.length === 1
 * @ensures result.length === 2 && result[0] === l && result[1] === u
 */
export function split(l, u, a) {
  l[0] = 1;
  u[0] = a[0];
  return [l, u];
}`;
  expect(await check(source, 'js')).toEqual({ verified: ['split'], messages: [] });
  expect((await check(source.replace('[l, u]', '[u, l]'), 'js')).messages).toContain('Postcondition failed');
});

test.each([
  ['words.push({start})', 4294967294],
  ['words.push({start}, {start})', 4294967293],
])('give the capacity bound for %s', async (statement, bound) => {
  const source = `type Word = {start:number}
 /** @ensures words.length > 0 */
 export function add(words:Word[], start:number): void {${statement};}`;
  const result = await check(source);
  expect(result.verified).toEqual([]);
  expect(result.messages.join()).toContain(`Before push, prove that the array length is at most ${bound}`);
  const guarded = source.replace('@ensures', `@requires words.length <= ${bound}\n * @ensures`);
  expect(await check(guarded)).toEqual({ verified: ['add'], messages: [] });
});

test('pushing a record at the maximum array length throws', () => {
  const full: { start: number }[] = [];
  full.length = 4294967295;
  expect(() => full.push({ start: 0 })).toThrow(RangeError);
});

test('isolated JavaScript checks the destination identity and final cells together, including shared inputs', async () => {
  const path = join(dir, 'destinations.js');
  const flip = (name: string, last: string, returned: string) => `/**
 * @param {number[]} out
 * @param {readonly number[]} input
 * @returns {readonly number[]}
 * @requires out.length === 2 && input.length === 2
 * @ensures Object.is(out[0], old(input[1]))
 * @ensures ${name}Value: Object.is(out[1], old(input[0]))
 * @ensures ${name}Identity: result === out
 */
export function ${name}(out, input) {
  const first = input[0];
  out[0] = input[1];
  out[1] = ${last};
  return ${returned};
}
`;
  writeFileSync(
    path,
    [
      flip('safe', 'first', 'out'),
      flip('wrongCell', '0', 'out'),
      flip('wrongReturn', 'first', 'input'),
      // Reading input[0] here is too late if input === out.
      flip('unsafe', 'input[0]', 'out'),
    ].join('\n'),
  );
  const { verified, diagnostics } = await verify([path], { isolated: true });
  expect(verified).toEqual(['safe']);
  expect(diagnostics.map((d) => [d.clause, d.message])).toEqual([
    ['wrongCellValue', 'Postcondition failed'],
    ['wrongReturnIdentity', 'Postcondition failed'],
    ['unsafeValue', 'Postcondition failed'],
  ]);
});
