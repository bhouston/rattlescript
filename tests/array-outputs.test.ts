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
