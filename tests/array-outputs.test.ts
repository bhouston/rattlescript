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
