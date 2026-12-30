import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify, type Options } from '../packages/core/src/index.js';

// A numeric type that says more than `number` must be accepted in the same places, and every write must fit it.
const root = mkdtempSync(join(tmpdir(), 'verifyscript-numeric-containers-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let id = 0;
async function check(code: string, options: Options = { isolated: true }, ext = 'js') {
  const path = join(root, `c${id++}.${ext}`);
  writeFileSync(path, code);
  const { verified, diagnostics } = await verify([path], options);
  return { verified, messages: diagnostics.map((d) => d.message) };
}
const cls = (methods: string) => `export class C {
  constructor() { this.xs = [0, 0, 0]; }
  ${methods}
}`;
const put = (type: string, body: string, ensures = 'true') =>
  cls(`/** @param {Array<${type}>} a
   * @requires a.length === 3
   * @ensures ${ensures} */
  put(a) { ${body} }`);

test.each(['number', 'float64', 'float32', 'int', 'uint32'])('a method can change an array of %s', async (type) => {
  const claim = 'a[0] === 1 && a.length === 3 && Object.is(a[1], old(a[1]))';
  expect(await check(put(type, 'a[0] = 1;', claim))).toEqual({ verified: ['C.put'], messages: [] });
  expect((await check(put(type, 'a[0] = 1; a[1] = 1;', claim))).verified).toEqual([]);
  // The numbers that the type allows are known, and no others.
  const whole = type === 'int' || type === 'uint32';
  expect((await check(put(type, 'a[0] = 1;', 'Number.isInteger(a[1])'))).verified).toEqual(whole ? ['C.put'] : []);
});

test.each([
  ['float32', '0.1', /^Conversion to float32 loses precision/],
  ['int', '0.5', /^Conversion to int requires a safe integer/],
  ['uint32', '-1', /^Type invariant failed: uint32/],
  ['uint32', '4294967296', /^Type invariant failed: uint32/],
  ['uint32', 'a[1] - 1', /^Type invariant failed: uint32/],
])('refuses to store another value in an array of %s: %s', async (type, value, message) => {
  expect(await check(put(type, `a[0] = ${value};`))).toEqual({
    verified: [],
    messages: [expect.stringMatching(message)],
  });
  for (const wide of ['number', 'float64'])
    expect((await check(put(wide, `a[0] = ${value};`))).verified).toEqual(['C.put']);
});

test('doubling a changed binary32 cell can overflow the destination (#873)', async () => {
  const code = put('float32', 'a[0] = a[1] + a[1];');
  const file = join(root, 'doubled.js');
  writeFileSync(file, code);
  const result = await verify([file], { isolated: true });
  expect(result.diagnostics[0]?.message).toMatch(/^Conversion to float32 loses precision/);
  const input = Number(result.diagnostics[0]?.counterexample?.['a.1']);
  expect(Number.isFinite(input)).toBe(true);
  expect(Math.fround(input)).toBe(input);
  expect(Math.fround(input + input)).not.toBe(input + input);

  const given = (condition: string) => code.replace('@ensures', `@requires ${condition}\n   * @ensures`);
  for (const condition of ['Math.abs(a[1]) < 1.7014118346046923e38', '!Number.isFinite(a[1])'])
    expect(await check(given(condition))).toEqual({ verified: ['C.put'], messages: [] });
  for (const factor of ['2 * a[1]', 'a[1] * 2']) {
    const exact = given('a[1] === -1.7014118346046923e38').replace('a[1] + a[1]', factor);
    expect((await check(exact)).messages[0]).toMatch(/^Conversion to float32 loses precision/);
  }
  expect(await check(put('float32', 'a[0] = Math.fround(a[1]+a[1]);'))).toEqual({ verified: ['C.put'], messages: [] });
});

test('an array of plain numbers does not stand in for one of integers', async () => {
  const other = `/** @param {Array<int>} a
   * @param {Array<number>} b
   * @requires a.length === 3
   * @requires b.length === 3
   * @ensures Number.isInteger(a[0]) */
  put(a, b) { b[0] = 0.5; a[1] = 1; }`;
  expect(await check(cls(other))).toEqual({
    verified: [],
    messages: ['Conflicting declared types for the field 0'],
  });
  const call = (type: string) => `/** @requires this.xs.length === 3
   * @ensures true */
  outer() { this.inner(this.xs); }
  /** @param {Array<${type}>} a
   * @requires a.length === 3
   * @ensures a[1] === 1 */
  inner(a) { a[1] = 1; }`;
  expect((await check(cls(call('float64')))).verified).toEqual(['C.outer', 'C.inner']);
  expect(await check(cls(call('int')))).toEqual({
    verified: ['C.inner'],
    messages: ['Expected the declared class'],
  });
  const result = (type: string) => `/** @returns {Array<${type}>}
   * @ensures result === this.xs */
  get() { return this.xs; }`;
  expect((await check(cls(result('float64')))).verified).toEqual(['C.get']);
  expect((await check(cls(result('int')))).verified).toEqual([]);
});

test.each(['number', 'float64'])('a write of %s cannot leave another value in an array of integers', async (wide) => {
  const nothing = { verified: [], messages: ['Conflicting declared types for the field 0'] };
  const given = `/** @param {Array<int>} a
   * @requires a.length === 3`;
  const field = `${given}
   * @requires this.xs.length === 3
   * @requires a === this.xs
   * @ensures a[0] !== 0.1 */
  put(a) { a[1] = 1; this.xs[0] = 0.1; }`;
  expect(await check(cls(field))).toEqual(nothing);
  const callee = `${given}
   * @ensures true */
  outer(a) { a[1] = 1; this.inner(a); }
  /** @param {Array<${wide}>} b
   * @requires b.length === 3
   * @ensures b[0] === 0.1 */
  inner(b) { b[0] = 0.1; }`;
  expect(await check(cls(callee))).toEqual({ verified: ['C.inner'], messages: ['Expected the declared class'] });
  expect((await check(cls(callee.replace('<int>', `<${wide}>`)))).verified).toEqual(['C.outer', 'C.inner']);
  const local = `${given}
   * @ensures a[0] !== 0.1 */
  put(a) {
    /** @type {Array<${wide}>} */
    const b = a;
    b[0] = 0.1;
    a[1] = 1;
  }`;
  expect((await check(cls(local))).verified).toEqual([]);
});

test('a method can still read an array of a numeric type at any index', async () => {
  const code = `/** @param {Array<int>} a
   * @returns {boolean}
   * @ensures true */
  all(a) { for (let i = 0; i < a.length; i++) if (a[i] < 0) return false; return true; }`;
  expect(await check(cls(code))).toEqual({ verified: ['C.all'], messages: [] });
});

const field = (type: string, body: string, ensures: string) => `export class C {
  constructor() {
    /** @type {${type}} */
    this.p = [1];
  }
  /** @requires this.p.length === 1
   * @ensures ${ensures} */
  set() { ${body} }
}`;

test('an array in a field can hold float64', async () => {
  for (const type of ['number', 'float64'])
    expect((await check(field(`Array<${type}>`, 'this.p[0] = 0.5;', 'this.p[0] === 0.5'))).verified).toEqual(['C.set']);
  expect(await check(field('Array<uint32>', 'this.p[0] = 2;', 'this.p[0] === 2'))).toEqual({
    verified: [],
    messages: [expect.stringContaining('Nothing checks that other code stores only uint32 in the array')],
  });
});

test('float64 stays a float where a plain number is an integer', async () => {
  const options: Options = { isolated: true, numericMode: 'safe-integer' };
  expect((await check(put('number', 'a[0] = 1;', 'Number.isInteger(a[1])'), options)).verified).toEqual(['C.put']);
  expect((await check(put('float64', 'a[0] = 1;', 'Number.isInteger(a[1])'), options)).verified).toEqual([]);
});

test('TypeScript classes accept the same types', async () => {
  const code = (value: string) => `import type { uint32 } from '@verifyscript/core';
export class C {
  /** @requires a.length === 2
   * @ensures a[0] === ${value} */
  put(a: Array<uint32>): void { a[0] = ${value}; }
}`;
  expect(await check(code('7'), {}, 'ts')).toEqual({ verified: ['C.put'], messages: [] });
  expect((await check(code('-7'), {}, 'ts')).verified).toEqual([]);
});

test.each(['number', 'float64', 'float32', 'int', 'uint32'])('inline class field %s', async (type) => {
  const code = (v: string) => `export class C {
 constructor() {
   /** @type {{x: ${type}}} */
   this.p = {x: 1};
 }
 /** @ensures this.p.x === 2 */
 set() { this.p.x = ${v}; }
}`;
  expect(await check(code('2'))).toEqual({ verified: ['C.set'], messages: [] });
  expect((await check(code('3'))).verified).toEqual([]);
});

test.each([
  ['float32', '0.1'],
  ['int', '0.5'],
  ['uint32', '-1'],
])('narrow inline %s', async (type, wrong) => {
  const code = (initial: string, set: string, bad = '') => `export class C {
 constructor() {
   /** @type {{x: ${type}}} */
   this.p = {x: ${initial}};
 }
 bad() { ${bad} }
 /** @ensures true */
 set() { this.p.x = ${set}; }
}`;
  for (const source of [
    code('1', wrong),
    code(wrong, '2'),
    code('1', '2', 'const q = this.p; q.x = ' + wrong + ';'),
    code('1', '2', "const k = 'x'; this.p[k] = " + wrong + ';'),
    code('1', '2', 'this.p = {x: ' + wrong + '};'),
    code('1', '2', 'Object.assign(this.p,{x:' + wrong + '});'),
    code('1', '2', 'for (this.p.x of [' + wrong + ']) {}'),
  ]) {
    const result = await check(source);
    expect(result.verified, source).toEqual([]);
  }
});
