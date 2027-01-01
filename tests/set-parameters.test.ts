import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { compile, verify, verifyWithTests } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-set-parameters-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

let count = 0;
function write(source: string) {
  const file = join(dir, `sets${count++}.ts`);
  writeFileSync(file, source);
  return file;
}
const check = (source: string) => verify([write(source)]);
const execute = (js: string) => import(/* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(js));

const full = `/** @ensures result === [...set].every((v) => v !== '') */
export function full(set: ReadonlySet<string>): boolean {
  for (const v of set) if (v === '') return false;
  return true;
}`;
const has = `/** @ensures result === set.has(x) */
export function has<T>(set: ReadonlySet<T>, x: T): boolean { return set.has(x); }`;

test('for...of over a Set proves claims about its values', async () => {
  const report = await check(`
/** @pure doesMatch
 * @ensures result === [...set].every((v) => doesMatch(v, v, set)) */
export function every<T>(set: Set<T>, doesMatch: (value: T, value2: T, set: Set<T>) => boolean): boolean {
  for (const value of set) {
    if (!doesMatch(value, value, set)) return false;
  }
  return true;
}
/** @pure doesMatch
 * @ensures none: implies(![...set].some((v) => doesMatch(v)), result === undefined)
 * @ensures one: result === undefined || (set.has(result) && doesMatch(result)) */
export function find<T>(set: Set<T>, doesMatch: (value: T) => boolean): T | undefined {
  for (const value of set) {
    if (doesMatch(value)) return value;
  }
  return undefined;
}
/** @ensures result === [...set].every((v) => other.has(v)) */
export function isSubset<T>(set: ReadonlySet<T>, other: ReadonlySet<T>): boolean {
  for (const value of set) if (!other.has(value)) return false;
  return true;
}
/** @ensures 0 <= result && result <= set.size */
export function count(set: ReadonlySet<string>, x: string): number {
  let n = 0;
  for (const value of set) if (value === x) n++;
  return n;
}
/** @ensures result.length === set.size */
export function toArray<T>(set: ReadonlySet<T>): T[] { return [...set]; }
/** @ensures result === true */
export function wrongEvery(set: ReadonlySet<string>): boolean {
  for (const v of set) if (v === '') return false;
  return true;
}
/** @ensures result === set.size */
export function wrongCount(set: ReadonlySet<string>, x: string): number {
  let n = 0;
  for (const v of set) if (v !== x) n++;
  return n;
}`);
  expect(report.verified).toEqual(['every', 'find', 'isSubset', 'count', 'toArray']);
  expect(report.diagnostics.map((d) => d.counterexample?.set)).toEqual(['[""]', expect.stringMatching(/^\[".*"\]$/)]);
});

test('the values of a Set differ from each other', async () => {
  const body = (type: string) => `(set: ${type}, x: string): number {
  let n = 0;
  /** @invariant 0 <= n && n <= 1
   * @invariant implies(n === 1, exists(0, i, (k) => [...set][k] === x)) */
  for (const [i, value] of [...set].entries()) if (value === x) n++;
  return n;
}`;
  const report = await check(`
/** @ensures result <= 1 */
export function once${body('ReadonlySet<string>')}
/** @ensures result <= 1 */
export function wrongOnce${body('readonly string[]')}`);
  expect(report.verified).toEqual(['once']);
});

test('a precondition can contradict that the values of a Set differ', async () => {
  const contract = (size: number, more = '') => `/** @requires set.size >= ${size}
 * @ensures result === 0 */
export function f(set: ReadonlySet<boolean>${more}): number { return 0; }`;
  expect((await check(contract(2))).verified).toEqual(['f']);
  for (const more of ['', ', a: number, b: number, c: number, d: number'])
    expect((await check(contract(3, more))).diagnostics.map((d) => d.message)).toEqual(['Unsatisfiable preconditions']);
});

test('has, size and the values of a Set of numbers follow SameValueZero', async () => {
  const report = await check(`
/** @ensures result === set.has(0) */
export function minusZero(set: ReadonlySet<number>): boolean { return set.has(-0); }
/** @ensures ![...set].some((v) => Object.is(v, -0)) */
export function noMinusZero(set: ReadonlySet<number>): number { return set.size; }
/** @ensures result === [...set].some((v) => v === x || Object.is(v, x)) */
export function either(set: ReadonlySet<number>, x: number): boolean { return set.has(x); }
/** @ensures implies([...set].some((v) => v === x), result) */
export function generic<T>(set: ReadonlySet<T>, x: T): boolean { return set.has(x); }
/** @ensures result === [...set].some((v) => v === x) */
export function wrongNaN<T>(set: ReadonlySet<T>, x: T): boolean { return set.has(x); }
/** @ensures result === [...set].some((v) => Object.is(v, x)) */
export function wrongIs(set: ReadonlySet<number>, x: number): boolean { return set.has(x); }`);
  expect(report.verified).toEqual(['minusZero', 'noMinusZero', 'either', 'generic']);
  expect(report.diagnostics.map((d) => d.counterexample?.x)).toEqual(['NaN', '-0']);
});

test('a function gets the values that a local Set has at the call', async () => {
  const report = await check(`${full}
${has}
/** @requires set.has(x)
 * @ensures result === x */
function pick(set: ReadonlySet<string>, x: string): string { return x; }
/** @ensures result === x */
export function present(x: string): string { const s = new Set<string>(); s.add('a'); s.add(x); return pick(s, x); }
/** @ensures result === (x !== '') */
export function later(x: string): boolean {
  const s = new Set<string>();
  s.add('a');
  s.add(x);
  const r = full(s);
  s.delete(x);
  return r;
}
/** @ensures result */
export function deleted(): boolean {
  const s = new Set<string>();
  s.add('');
  s.add('b');
  s.delete('');
  return full(s);
}
/** @ensures result */
export function zeros(): boolean { const s = new Set<number>(); s.add(-0); return has(s, 0) && has(s, -0); }
/** @ensures result === other.has(1) */
export function passOn(set: ReadonlySet<number>, other: ReadonlySet<number>): boolean { return has(other, 1); }
/** @ensures result === x */
export function wrongPresent(x: string): string { const s = new Set<string>(); s.add('a'); return pick(s, x); }
/** @ensures result */
export function wrongAdded(x: string): boolean {
  const s = new Set<string>();
  const before = full(s);
  s.add(x);
  return before && full(s);
}`);
  expect(report.verified).toEqual(['full', 'has', 'pick', 'present', 'later', 'deleted', 'zeros', 'passOn']);
  expect(report.diagnostics.map((d) => d.message)).toEqual([
    'Precondition failed calling pick',
    'Postcondition failed',
  ]);
});

test.each([
  ['set: Set<string>', "set.add('a'); return set.size;", 'It cannot be changed or aliased'],
  ['set: Set<string>', 'set.clear(); return set.size;', 'It cannot be changed or aliased'],
  ['set: Set<string>', "return set.delete('a') ? 1 : 0;", 'It cannot be changed or aliased'],
  ['set: ReadonlySet<string>', 'const t = set; return t.size;', 'It cannot be changed or aliased'],
  ['set: ReadonlySet<string>', 'set.forEach((v) => v); return 0;', 'supports only size, has, for...of'],
  [
    'set: ReadonlySet<string>',
    'for (const [a, b] of set.entries()) if (a === b) return 1; return 0;',
    'supports only size',
  ],
  ['set: ReadonlySet<string>', 'return Array.isArray(set) ? 1 : 0;', 'supports only size, has, for...of'],
  ['set: ReadonlySet<{ a: number }>', 'return 0;', 'Object keys are unsupported'],
  ['set?: ReadonlySet<string>', 'const other = set; return 0;', 'It cannot be changed or aliased'],
])('refuses %s with %s', async (parameter, body, message) => {
  const report = await check(`/** @ensures result >= 0 */\nexport function f(${parameter}): number { ${body} }`);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]!.message).toContain(message);
});

test('refuses to read a Set by an index that the program declares', async () => {
  const body = (read: string) => `declare global { interface ReadonlySet<T> { readonly [i: number]: T } }
/** @ensures result === 0 */
export function f(set: ReadonlySet<number>): number { return ${read} === undefined ? 1 : 0; }`;
  for (const read of ['set[0]', 'set?.[0]', '(set)[0]', 'set.size > 0 && set[0]']) {
    const report = await check(body(read));
    expect(report.verified).toEqual([]);
    expect(report.diagnostics).toHaveLength(1);
  }
  expect((await check(body('set[0]'))).diagnostics[0]!.message).toContain('supports only size, has, for...of');
});

test('a function inside a function reads a Set, and a call passes one', async () => {
  const report = await check(`
/** @pure doesMatch
 * @ensures result === [...set].every((v) => doesMatch(v)) */
export function every(set: ReadonlySet<number>, doesMatch: (value: number) => boolean): boolean {
  for (const value of set) if (!doesMatch(value)) return false;
  return true;
}
/** @pure doesMatch
 * @ensures result === [...set].some((v) => doesMatch(v, set)) */
export function some(set: ReadonlySet<number>, doesMatch: (value: number, set: ReadonlySet<number>) => boolean): boolean {
  for (const value of set) if (doesMatch(value, set)) return true;
  return false;
}
/** @ensures result === set.has(1) */
export function inner(set: ReadonlySet<number>): boolean { let k = 0; const has = () => set.has(k); k = 1; return has(); }
/** @ensures result === [...set].every((v) => v > n) */
export function above(set: ReadonlySet<number>, n: number): boolean {
  const over = (v: number) => v > n;
  return [...set].every(over);
}
/** @ensures result === set.has(1) */
export function wrongInner(set: ReadonlySet<number>): boolean { let k = 1; const has = () => set.has(k); k = 2; return has(); }
/** @ensures result === 0 */
export function counts(set: ReadonlySet<number>): number { let n = 0; const add = (v: number) => (n = n + v) > 0; return [...set].some((v) => add(v)) ? n : 0; }
/** @ensures result === [...set].every((v) => v > n) */
export function passes(set: ReadonlySet<number>, n: number): boolean { return every(set, (v) => v > n); }
/** @ensures result === [...set].every((v) => v > n) */
export function wrongPasses(set: ReadonlySet<number>, n: number): boolean { return every(set, (v) => v >= n); }
/** @ensures result === result */
export function passesSet(set: ReadonlySet<number>): boolean { return some(set, (v) => v > 0); }`);
  expect(report.verified).toEqual(['every', 'some', 'inner', 'above', 'passes']);
  expect(report.diagnostics.map((d) => d.message.split('.')[0])).toEqual([
    'A function inside a function cannot assign',
    'A call cannot pass a function for doesMatch, because its type takes an array, a Set or a Map, or returns nothing',
    'Postcondition failed',
    'Postcondition failed',
  ]);
});

test('a lemma can be about a Set', async () => {
  const lemma = (claim: string) => `/** @lemma
 * @requires set.size > 1
 * @ensures ${claim} */
function lemma(set: ReadonlySet<number>): void {}
/** @requires set.size > 1
 * @ensures result */
export function f(set: ReadonlySet<number>): boolean {
  /** @lemma lemma(set) */
  return ${claim};
}`;
  expect((await check(lemma('[...set][0] !== [...set][1]'))).verified).toEqual(['lemma', 'f']);
  expect((await check(lemma('[...set][0] === [...set][1]'))).verified).toEqual([]);
});

test('refuses the methods of an array that the program declares for a Set', async () => {
  const body = (read: string) => `declare global { interface ReadonlySet<T> {
  slice(a?: number, b?: number): T[]; filter(f: (v: T) => boolean): T[]; map<U>(f: (v: T) => U): U[];
} }
/** @ensures result === 0 */
export function f(set: ReadonlySet<number>): number { ${read} }`;
  for (const read of [
    'set.slice(0)',
    'set.filter((v) => v > 0)',
    'set.map((v) => v)',
    '(set).slice(0)',
    'set!.filter((v) => v > 0)',
    'set.slice(0).filter((v) => v > 0)',
  ])
    for (const use of [`return ${read}.length >= 0 ? 0 : 1;`, `const xs = ${read}; return xs.length >= 0 ? 0 : 1;`]) {
      const report = await check(body(use));
      expect(report.verified).toEqual([]);
      expect(report.diagnostics).toHaveLength(1);
    }
  const { diagnostics } = await check(body('return set.slice(0).length >= 0 ? 0 : 1;'));
  expect(diagnostics[0]!.message).toContain('supports only size, has, for...of');
});

test('a wrong claim about the size of a Set has a counterexample', async () => {
  const report = await check(`/** @ensures result === 1 */
export function f(set: ReadonlySet<string>): number { return set.size === 3 ? 0 : 1; }`);
  expect(report.diagnostics[0]!.counterexample).toMatchObject({ 'set.size': '3', $result: '0' });
});

test('without arrays a Set parameter has size and has', async () => {
  const file = write(`${has.replaceAll('<T>', '<number>').replace('x: T', 'x: number').replace('has<number>', 'has')}
${full}`);
  const report = await verify([file], { numericMode: 'float64' });
  expect(report.verified).toEqual(['has']);
});

test('a postcondition of an async function reads a Set through old', async () => {
  const report = await check(`/** @ensures result === set.size */
export async function f(set: ReadonlySet<string>, p: Promise<number>): Promise<number> { await p; return set.size; }`);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]!.message).toContain('Other code can change set before the caller');
});

test('checked exports read a Set as the array of its values', async () => {
  const file = write(`/** @requires [...set].every((v) => v > 0)
 * @ensures result >= 0 */
export function total(set: ReadonlySet<number>): number {
  let n = 0;
  for (const v of set) n += v;
  return n;
}
/** @ensures result === set.has(x) */
export function has<T>(set: ReadonlySet<T>, x: T): boolean { return set.has(x); }`);
  const { outputs, diagnostics } = await compile([file], { checkedExports: true });
  expect(diagnostics).toEqual([]);
  const { total, has } = await execute(outputs[0]!.javascript);
  expect(total(new Set([1, 2]))).toBe(3);
  expect(has(new Set(['a']), 'a')).toBe(true);
  expect(() => total(new Set([1, -2]))).toThrow('precondition failed');
  expect(() => total(new Set([1, 'a']))).toThrow('invalid argument set');
  expect(() => total([1, 2])).toThrow('invalid argument set');
});

test('a generated regression test passes a Set', async () => {
  const file = write(`/** @ensures result === 0 */
export function f(set: ReadonlySet<string>): number { return set.size; }`);
  const { tests } = await verifyWithTests([file], file + '.test.mjs');
  expect(tests).toContain('subject0(new Set([""]))');
});

// A field and a parameter can be the same Set, and the field has other rules.
describe('a method of a class with a Set in a field', () => {
  const run = async (params: string, contract: string, body: string, isolated = false) => {
    const file = join(dir, `method${count++}.js`);
    writeFileSync(
      file,
      `/** @param {ReadonlySet<string>} s
 * @returns {number}
 * @ensures result === s.size */
export function sizeOf(s) { return s.size; }
/** @param {ReadonlySet<string>} s
 * @param {string} k
 * @returns {boolean}
 * @ensures result === s.has(k) */
export function hasIt(s, k) { return s.has(k); }
export class Cache {
  constructor() {
    /** @type {Set<string>} */
    this.s = new Set();
    /** @type {number} */
    this.n = 0;
    /** @type {boolean} */
    this.found = false;
  }
  /**
   * @param {string} k${params && '\n   * @param {' + params + '} o'}
   * @ensures ${contract}
   */
  m(k${params && ', o'}) { ${body} }
}
`,
    );
    const { verified, diagnostics } = await verify([file], isolated ? { isolated, numericMode: 'float64' } : {});
    return { ok: verified.includes('Cache.m'), messages: diagnostics.map((d) => d.message).join('\n') };
  };
  const field = 'The Set in s can only be used where it is, as in this.s.has(key). Any other use, such as an argument';
  test.each([
    ['', 'true', 'this.found = hasIt(this.s, k);', field],
    ['', 'true', 'this.n = sizeOf(this.s);', field],
    ['Set<string>', 'true', 'this.n = o.size;', 'Declare Map and Set parameters as ReadonlyMap or ReadonlySet'],
    ['ReadonlySet<string>', 'true', 'this.n = sizeOf(o);', 'Use a Map or Set only through size, has, get'],
    ['', 'true', 'for (const v of this.s) this.n = 1;', 'for...of is only supported over'],
    ['', 'true', 'this.n = [...this.s].length;', 'Only a Set parameter of a function can be spread'],
    ['', "[...this.s].every((v) => v !== '')", 'this.n = 1;', 'Only a Set parameter of a function can be spread'],
    ['ReadonlySet<string>', 'true', 'if (o.has(k)) this.s.add(k);', 'because both can be the same object'],
    ['', 'true', 'const t = new Set(); t.add(k); this.n = sizeOf(t);', 'Annotate the element type'],
  ])('refuses %s with %s: %s', async (params, contract, body, message) => {
    for (const isolated of [false, true]) {
      const { ok, messages } = await run(params, contract, body, isolated);
      expect(ok).toBe(false);
      if (!isolated) expect(messages).toContain(message);
    }
  });

  test('reads a Set parameter where it uses no field with a Set', async () => {
    for (const isolated of [false, true]) {
      const body = 'this.found = o.has(k);';
      expect((await run('ReadonlySet<string>', 'this.found === o.has(k)', body, isolated)).ok).toBe(true);
      expect((await run('ReadonlySet<string>', 'this.found', body, isolated)).ok).toBe(false);
    }
  });
});

test('refuses an object of a subclass of Set as an argument', async () => {
  const report = await check(`class Own extends Set<string> { get size(): number { return 7; } }
/** @ensures result === s.size */
export function sizeOf(s: ReadonlySet<string>): number { return s.size; }
/** @ensures result === 0 */
export function f(): number { const t = new Own(); return sizeOf(t); }`);
  expect(report.verified).toEqual(['sizeOf']);
  expect(report.diagnostics.map((d) => d.message)).toContain('Own must be a supplied function declaration or constant');
});

test('a Set of unknown values retains size and element identity', async () => {
  const source = `/** @ensures size: result === cache.size */
export const size = (cache: Set<unknown>): number => cache.size;`;
  expect(await check(source)).toMatchObject({ verified: ['size'], diagnostics: [] });
  expect(
    (await check(source.replace('result === cache.size', 'cache.size !== 0 || result > 0'))).diagnostics,
  ).toMatchObject([{ line: 1, clause: 'size', message: 'Postcondition failed', counterexample: { cache: '[]' } }]);
  const has = `/** @ensures result */
export function all(cache: ReadonlySet<unknown>): boolean {
  for (const value of cache) if (!cache.has(value)) return false;
  return true;
}`;
  expect(await check(has)).toMatchObject({ verified: ['all'], diagnostics: [] });
  expect(
    (await check(source.replace('=> cache.size;', '=> { cache.clear(); return cache.size; }'))).diagnostics[0]?.message,
  ).toContain('supports only size');
});
test('read the first value from a fresh Set iterator', async () => {
  const body = (post: string) => `/** @ensures first: ${post} */
export function first(values: ReadonlySet<number>): number | undefined {
  return values.values().next().value;
}`;
  const valid = await check(body('implies(values.size === 0, result === undefined)'));
  expect(
    (await check(body('values.size === 0 || result === [...values][0]').replaceAll('number', 'string'))).verified,
  ).toEqual(['first']);
  expect(valid.diagnostics).toEqual([]);
  expect(valid.verified).toEqual(['first']);
  expect((await check(body('implies(values.size === 0, result !== undefined)'))).diagnostics).toMatchObject([
    { clause: 'first', line: 1, message: 'Postcondition failed', counterexample: { values: '[]' } },
  ]);
  const other = await check(
    body('true').replace(
      'return values.values().next().value;',
      'const it = values.values(); it.next(); return it.next().value;',
    ),
  );
  expect(other.verified).toEqual([]);
  expect(other.diagnostics[0]?.message).toMatch(/unsupported|expected|only/i);
});
