import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { expectProofPair } from './proof-pair.js';
import { verify, type Options } from '../packages/core/src/verify.js';

const root = mkdtempSync(join(tmpdir(), 'verifyscript-fresh-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

let count = 0;
async function check(text: string, options: Options = {}, extension = 'ts') {
  const file = join(root, `${count++}.${extension}`);
  writeFileSync(file, text);
  const { verified, diagnostics } = await verify([file], options);
  return { verified, messages: diagnostics.map((d) => d.message) };
}

const head = `/** @trusted
 * @fresh
 * @ensures typeof x !== 'number' || !Number.isInteger(x) || Math.abs(x) > 8.64e15 || result.getTime() === x */
declare_toDate
/** @trusted
 * @ensures result.getTime() === 5 */
export function shared(): Date { return new Date(5); }
/** @ensures true */
export function read(d: Date): Date { return d; }
`.replace('declare_toDate', 'export function toDate(x: Date | number | string): Date { return new Date(x); }');
const f = (body: string, ensures = 'true', tag = '@fresh', type = 'Date', params = 'd: Date, b: boolean') =>
  `${head}/** ${tag}
 * @ensures ${ensures} */
export function f(${params}): ${type} { ${body} }`;

const shares = expect.stringMatching(/^A function with @fresh has to return a new object/);
const uses = expect.stringMatching(/^The Date e that this function makes can be used only through its methods/);
const last = 'A finally block cannot change a Date in a function that can return it';

test.each([
  ['return new Date(5);'],
  ['return (toDate(5));'],
  ['const e = new Date(5); return e;'],
  ['const e = toDate(5); return e;'],
  ['const e = toDate(1); e.setTime(5); return e;'],
  ['const e = toDate(1); e.setTime(5); return b ? new Date(5) : (b ? e : toDate(5));'],
  ['const e = new Date(5); try { return e; } finally { read(d); }'],
])('%s returns a new Date', async (body) => {
  expect(await check(f(body, 'result.getTime() === 5'))).toEqual({ verified: ['read', 'f'], messages: [] });
  expect((await check(f(body, 'result.getTime() === 6'))).messages).toEqual(['Postcondition failed']);
});

test.each([
  ['return d;', shares],
  ['return shared();', shares],
  ['const e = shared(); return e;', shares],
  ['return b ? new Date(1) : d;', shares],
  ['return b ? d : new Date(1);', shares],
  ['if (b) return d; return new Date(1);', shares],
  // Something else could hold the object.
  ['const e = toDate(1); const g = e; return e;', uses],
  ['const e = new Date(1); read(e); return e;', uses],
  ['const e = toDate(1); read(e); return e;', uses],
  ['const e = toDate(1); const xs = [e]; return e;', uses],
  ['const e = toDate(1); const o = { e }; return e;', uses],
  ['const e = toDate(1); const g = () => e; return e;', uses],
  ['const e = toDate(1); [1].map(() => +e); return e;', uses],
])('%s is not new', async (body, message) => {
  expect(await check(f(body))).toEqual({ verified: ['read'], messages: [message] });
});

test.each([
  ['const e = new Date(1); try { return e; } finally { e.setTime(5); }'],
  ['const e = toDate(1); try { return b ? e : d; } finally { if (b) e.setTime(5); }'],
])('%s would change the result', async (body) => {
  for (const tag of ['', '@fresh'])
    expect((await check(f(body, 'true', tag))).messages).toEqual(expect.arrayContaining([last]));
});

test('a caller can change only a Date that is new', async () => {
  const change = (from: string, ensures: string) =>
    f(`const e = ${from}; e.setTime(7); return e.getTime();`, ensures, '', 'number');
  expect((await check(change('toDate(5)', 'result === 7'))).messages).toEqual([]);
  expect((await check(change('toDate(5)', 'result === 5'))).messages).toEqual(['Postcondition failed']);
  for (const from of ['shared()', 'read(d)', 'd'])
    expect((await check(change(from, 'true'))).messages).toEqual([
      expect.stringMatching(/^Date.setTime is supported only for a Date that the function makes itself/),
    ]);
  // Without a setter, it can go anywhere.
  expect((await check(f('const e = toDate(5); return +read(e);', 'true', '', 'number'))).messages).toEqual([]);
});

test('a Date that the function makes can be a result without the tag', async () => {
  const made = (ensures: string) => f('const e = new Date(d); e.setTime(1); return e;', ensures, '');
  expect((await check(made('result.getTime() === 1'))).messages).toEqual([]);
  // No contract says whether two dates are one object.
  for (const ensures of ['result.getTime() === 2', 'result === d', 'result !== d', 'false'])
    expect((await check(made(ensures))).messages).toEqual(['Postcondition failed']);
  const invalid = (ensures: string) => f('return new Date(x);', ensures, '', 'Date', 'x: number');
  expect((await check(invalid('Object.is(result.getTime(), +new Date(x))'))).messages).toEqual([]);
  expect((await check(invalid('result.getTime() === x'))).messages).toEqual(['Postcondition failed']);
  expect((await check(invalid('false'))).messages).toEqual(['Postcondition failed']);
});

test('the tag counts only for a top-level function that returns a Date', async () => {
  const only = '@fresh is supported only for a function that returns a Date';
  for (const [type, body] of [
    ['number', 'return 1;'],
    ['readonly number[]', 'return [1];'],
    ['{ readonly a: number }', 'return { a: 1 };'],
  ])
    expect((await check(f(body!, 'true', '@fresh', type))).messages).toEqual([only]);
  const method = `export class C {
  /** @fresh
   * @returns {number}
   * @ensures result === 1 */
  m() { return 1; }
}`;
  for (const isolated of [false, true])
    expect([...new Set((await check(method, { isolated }, 'js')).messages)]).toEqual([
      '@fresh is supported only for a top-level function that returns a Date',
    ]);
  expect((await check(f('return new Date(1);', 'true', '@frsh'))).messages).toEqual([
    'Unknown contract tag @frsh. Did you mean @fresh?',
  ]);
});

test('isolated mode knows the tag', async () => {
  const code = (body: string) => `/** @fresh
 * @param {Date} d
 * @returns {Date}
 * @ensures true */
export function f(d) { ${body} }
/** @param {Date} d
 * @returns {number}
 * @ensures result === 3 */
export function g(d) { const e = f(d); e.setTime(3); return e.getTime(); }`;
  expect(await check(code('return new Date(d);'), { isolated: true }, 'js')).toEqual({
    verified: ['f', 'g'],
    messages: [],
  });
  expect((await check(code('return d;'), { isolated: true }, 'js')).verified).toEqual([]);
});

test('read a fresh result after passing a changed date', async () => {
  const code = `/**
 * @fresh
 * @ensures implies(Number.isNaN(+date), Number.isNaN(+result))
 */
export function startOfDay(date: Date): Date {
  const start = new Date(date);
  start.setHours(0, 0, 0, 0);
  return start;
}

/** @ensures implies(Number.isNaN(+date), !result) */
export function isLater(date: Date): boolean {
  const next = new Date(date);
  next.setDate(next.getDate() + 1);
  const start = startOfDay(next);
  return start.getTime() > date.getTime();
}`;
  expect((await check(code)).messages).toEqual([]);
});

test('pass a changed date beside an hour', async () => {
  const code = `/**
 * @fresh
 * @ensures implies(Number.isNaN(+date), Number.isNaN(+result))
 */
function startOfDay(date: Date, hour: number): Date {
  const start = new Date(date);
  start.setHours(0, 0, 0, 0);
  return start;
}

/** @ensures implies(Number.isNaN(+date), Number.isNaN(result)) */
export function nextDay(date: Date): number {
  const next = new Date(date);
  next.setDate(next.getDate() + 1);
  return +startOfDay(next, 0);
}`;
  expect((await check(code)).messages).toEqual([]);
});

test.each(['', ', zone'])('a trusted fresh copy preserves a changed date%s', async (option) => {
  const params = option ? ', zone?: string' : '';
  const source = `/**
 * @trusted
 * @fresh
 * @ensures Object.is(+result, +date)
 */
export function copy(date: Date${params}): Date { return new Date(date); }

/** @ensures target: implies(Number.isNaN(+date), Number.isNaN(+result)) */
export function subject(date: Date${params}): Date {
  const local = copy(date${option});
  local.setDate(1);
  return copy(local${option});
}`;
  await expectProofPair({
    source,
    property: 'implies(Number.isNaN(+date), Number.isNaN(+result))',
    replacement: '!Number.isNaN(+result)',
    witness: {},
  });
});

test('a fresh result cannot alias a local that changes again', async () => {
  const source = `/** @fresh
 * @ensures Object.is(+result, +date) */
function copy(date: Date): Date { return new Date(date); }
/** @ensures target: result === 5 */
export function subject(): number {
 const local = new Date(1);
 local.setTime(5);
 const other = copy(local);
 local.setTime(6);
 return +other;
}`;
  await expectProofPair({ source, property: 'result === 5', replacement: 'result === 6', witness: { $result: '5' } });
  expect((await check(source.replace('@fresh', '@trusted'))).messages).toContainEqual(
    expect.stringContaining('that this function makes'),
  );
});
