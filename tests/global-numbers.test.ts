import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

// The global isNaN and isFinite, and the clock.
const dir = mkdtempSync(join(tmpdir(), 'verifyscript-global-numbers-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let count = 0;
function save(name: string, text: string, other = '') {
  const folder = join(dir, String(count++));
  mkdirSync(folder);
  writeFileSync(join(folder, 'other.js'), other);
  writeFileSync(join(folder, name), text);
  return [join(folder, name)];
}
async function check(text: string, { name = 'a.js', isolated = true, other = '' } = {}) {
  const { verified, diagnostics } = await verify(save(name, text, other), { isolated });
  return { verified, message: diagnostics.map((d) => d.message).join('\n') };
}
const failed = { verified: [], message: 'Postcondition failed' };
const js = (params: string[], returns: string, clauses: string[], body: string) => `/**
${params.map((p) => ` * @param ${p}\n`).join('')} * @returns {${returns}}
${clauses.map((c) => ` * @${c}\n`).join('')} */
export function f(${params.map((p) => p.split('} ')[1]).join(', ')}) { ${body} }
`;
const method = (body: string, ensures: string, returns = 'boolean', more = '') => `export class C {
  y = 0;
  /**
   * @param {number} x
   * @returns {${returns}}
   * @ensures ${ensures}
   */
  m(x) { ${body} }
  ${more}
}`;

describe.each([false, true])('isolated: %s', (isolated) => {
  // Each contract with a wrong one for the same code.
  test.each([
    ['return isNaN(x);', 'result === (x !== x)', 'result === (x === x)'],
    ['return isFinite(x);', 'result === Number.isFinite(x)', 'result === !Number.isNaN(x)'],
    ['if (isNaN(x)) return false; return x === x;', 'result === !isNaN(x)', 'result'],
    ['if (!isFinite(x)) return true; return Math.abs(x) < Infinity;', 'result', 'result && isFinite(x)'],
    ['return isNaN(NaN) && !isNaN(1) && !isFinite(-Infinity);', 'result', '!result'],
  ])('%s', async (body, right, wrong) => {
    const run = (ensures: string) => check(js(['{number} x'], 'boolean', ['ensures ' + ensures], body), { isolated });
    expect(await run(right)).toEqual({ verified: ['f'], message: '' });
    expect(await run(wrong)).toEqual(failed);
    const inClass = (ensures: string) => check(method(body, ensures), { isolated });
    expect((await inClass(right)).verified).toEqual(['C.m']);
    expect((await inClass(wrong)).verified).toEqual([]);
  });

  test.each([
    ['a whole number', 'Number.isInteger(result) && !Object.is(result, -0)', 'result >= 0'],
    ['a time value', '-8640000000000000 <= result && result <= 8640000000000000', 'result < 8640000000000000'],
  ])('the clock gives %s', async (_, right, wrong) => {
    const run = (ensures: string) =>
      check(js([], 'number', ['ensures ' + ensures], 'return Date.now();'), { isolated });
    expect(await run(right)).toEqual({ verified: ['f'], message: '' });
    expect(await run(wrong)).toEqual(failed);
    expect((await check(method('return Date.now();', right, 'number'), { isolated })).verified).toEqual(['C.m']);
  });

  test('two reads of the clock are unrelated', async () => {
    const run = (body: string) => check(js([], 'boolean', ['ensures result'], body), { isolated });
    expect((await run('const t = Date.now(); return t === t;')).verified).toEqual(['f']);
    expect(await run('return Date.now() === Date.now();')).toEqual(failed);
    // The clock can be set back.
    expect(await run('const t = Date.now(); return Date.now() >= t;')).toEqual(failed);
    const twice = method('return this.t() === this.t();', 'result', 'boolean', 't() { return Date.now(); }');
    expect((await check(twice, { isolated })).verified).toEqual([]);
  });

  test.each([
    ['a postcondition', js([], 'number', ['ensures result === Date.now()'], 'return Date.now();')],
    ['a precondition', js(['{number} x'], 'number', ['requires x < Date.now()', 'ensures result === x'], 'return x;')],
    [
      'a callback',
      js(['{readonly number[]} xs'], 'boolean', ['ensures !result'], 'return xs.some((x) => x === Date.now());'),
    ],
  ])('the clock is refused in %s', async (_, source) => {
    const { verified, message } = await check(source, { isolated });
    expect(verified).toEqual([]);
    expect(message).toContain('External methods are only supported in executable code');
  });

  test('the clock is refused behind a method in a contract', async () => {
    const source = method('return this.t();', 'Object.is(result, this.t())', 'number', 't() { return Date.now(); }');
    const { verified, message } = await check(source, { isolated });
    expect(verified).toEqual([]);
    expect(message).toContain('Unsupported call of this.t outside executable code');
  });
});

test.each([
  ["'a'", 'isNaN(string) is unsupported. Convert the string'],
  ['true', 'isNaN(boolean) is unsupported. Write x ? 1 : 0'],
  ['1n', 'isNaN(bigint) is unsupported. It needs a number'],
])('isNaN does not convert %s', async (value, message) => {
  const report = await check(method(`return isNaN(${value});`, 'result === result'));
  expect(report.verified).toEqual([]);
  expect(report.message).toContain(message);
});

test('isNaN needs a number', async () => {
  for (const type of ['string', 'number | null', 'unknown']) {
    const report = await check(js([`{${type}} x`], 'boolean', ['ensures result === result'], 'return isNaN(x);'));
    expect(report.verified).toEqual([]);
    expect(report.message).toContain("is not assignable to parameter of type 'number'");
  }
  const any = (body: string) => check(js(['{any} x'], 'boolean', ['ensures !result || x !== x'], body));
  expect((await any("return typeof x === 'number' && isNaN(x);")).verified).toEqual(['f']);
  expect((await any('return isNaN(x);')).message).toContain('unsupported on a value of type unknown or any');
});

test.each([
  ['a function of the file', 'function isNaN(x) { return true; }', ''],
  ['an import', "import { isNaN } from './other.js';", ''],
  ['a new global', 'globalThis.isNaN = () => true;', ''],
])('does not take %s for the global isNaN', async (_, before) => {
  const source = `${before}\n${js(['{number} x'], 'boolean', ['ensures result === (x !== x)'], 'return isNaN(x);')}`;
  for (const isolated of [false, true]) {
    const { verified } = await check(source, { isolated, other: 'export const isNaN = (x) => true;' });
    // The imported function is checked too.
    expect(verified).not.toContain('f');
  }
});

test.each([
  ['a constant', 'const Date = { now: () => 0.5 };'],
  ['a new method', 'Date.now = () => 0.5;'],
  ['a new global', 'globalThis.Date = { now: () => 0.5 };'],
])('does not take %s for the clock', async (_, before) => {
  const source = `${before}\n${js([], 'number', ['ensures Number.isInteger(result)'], 'return Date.now();')}`;
  for (const isolated of [false, true]) expect((await check(source, { isolated })).verified).toEqual([]);
});

test('numeric types, loops and helpers', async () => {
  const source = `import type { float32, int, uint8 } from '@verifyscript/core';
/** @ensures !result */
export function whole(x: int, y: uint8): boolean { return isNaN(x) || isNaN(y) || !isFinite(x); }
/** @ensures result === (x !== x) */
export function single(x: float32): boolean { return isNaN(x); }
/** @ensures !isNaN(result) */
export function sum(): number {
  let s: number = 0;
  let i: int = 0;
  /** @invariant !isNaN(s)
   * @invariant i >= 0 && i <= 3
   * @decreases 3 - i */
  while (i < 3) { s = s > 1 ? 0 : 1; i++; }
  return s;
}
/** @ensures -8640000000000000 <= result */
export function now(): int { return Date.now(); }
/** @ensures result === now() */
export function stated(): int { return now(); }
/** @ensures isNaN(x) */
export function wrong(x: float32): float32 { return x; }
`;
  const { verified, message } = await check(source, { name: 'a.ts', isolated: false });
  expect(verified).toEqual(['whole', 'single', 'sum', 'now']);
  expect(message.split('\n')).toEqual(['Calls inside contracts are unsupported', 'Postcondition failed']);
});

test('constructing a Date preserves a reading of the clock', async () => {
  const run = (body: string) =>
    check(
      `/** @ensures result === true */
    export function f(): boolean { ${body} }`,
      { isolated: false, name: 'clock.ts' },
    );
  expect(await run('const t = Date.now(); return new Date(t).getTime() === t;')).toEqual({
    verified: ['f'],
    message: '',
  });
  expect(await run('const d = new Date(Date.now()); return !isNaN(d.getTime());')).toEqual({
    verified: ['f'],
    message: '',
  });
  expect(await run('const t = Date.now(); return new Date(t).getTime() === Date.now();')).toEqual(failed);
});
