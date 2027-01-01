import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { compile, verify } from '../packages/core/src/verify.js';

const root = mkdtempSync(join(tmpdir(), 'verifyscript-tuple-fields-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let count = 0;
function save(source: string, extension = '.ts') {
  const file = join(root, `m${count++}${extension}`);
  writeFileSync(file, source);
  return file;
}
const run = async (source: string, extension?: string, isolated = false) => {
  const { verified, diagnostics } = await verify([save(source, extension)], { isolated });
  return { verified, messages: diagnostics.map((d) => d.message) };
};

const reads = (type: string) => `${type}
/** @ensures result === ranges.length */
export function countRanges(ranges: readonly Range[]): number { return ranges.length; }
/** @ensures result.range[1] === text.length - 1 */
export function matchAll(text: string): { isMatch: boolean; range: Range } {
  return { isMatch: true, range: [0, text.length - 1] };
}
/** @ensures result === text.length - 1 */
export function last(text: string): number { const { range } = matchAll(text); return range[1]; }
/** @requires ranges.length > 0
 * @ensures Object.is(result, ranges[0][1]) */
export function end(ranges: readonly Range[]): number { const [, b] = ranges[0]!; return b; }
/** @ensures result.length === ranges.length && (ranges.length === 0 || Object.is(result[0][0], ranges[0][1])) */
export function flip(ranges: readonly Range[]): Range[] { return ranges.map((r) => [r[1], r[0]]); }
/** @ensures result.every((r) => r[0] > 1) */
export function above(ranges: readonly Range[]): Range[] { return ranges.filter(([a]) => a > 1); }
/** @ensures result >= 0 */
export function rising(ranges: readonly Range[]): number { let n = 0; for (const [a, b] of ranges) if (a < b) n++; return n; }
/** @ensures Object.is(result.r[0], r[0]) */
export function wrap(r: Range): { r: Range } { return { r }; }
`;
test('arrays of tuples, and tuples in the fields of a result', async () => {
  expect(await run(reads('type Range = readonly [number, number];'))).toEqual({
    verified: ['countRanges', 'matchAll', 'last', 'end', 'flip', 'above', 'rising', 'wrap'],
    messages: [],
  });
});

test.each([
  ['ranges: readonly Range[]', 'number', 'return ranges.length;', 'result > 0'],
  ['text: string', '{ range: Range }', 'return { range: [0, text.length - 1] };', 'result.range[1] >= 0'],
  [
    'ranges: readonly Range[]',
    'Range[]',
    'return ranges.map((r) => [r[1], r[0]]);',
    'result.every((r) => r[0] >= r[1])',
  ],
  ['p: { r: Range }', 'number', 'return p.r[0];', 'result === p.r[0]'], // NaN
])('a false claim about f(%s): %s fails', async (param, result, body, post) => {
  expect(
    await run(`type Range = [number, number];
/** @ensures ${post} */
export function f(${param}): ${result} { ${body} }`),
  ).toEqual({ verified: [], messages: ['Postcondition failed'] });
});

// The elements can change by another name, and nothing here follows such a write.
test.each([
  ['p: { r: M }, xs: number[]', 'const a = p.r[0]; poke(xs); return p.r[0];'],
  ['rs: M[]', 'rs[0]![0] = 5; return rs[0]![0];'],
  ['rs: M[]', 'poke(rs[0]!); return rs[0]![0];'],
  ['rs: M[]', 'for (const r of rs) r[0] = 1; return 1;'],
  ['rs: M[]', 'rs.push([1, 2]); return rs.length;'],
  ['p: { r: M }', 'p.r[0] = 5; return p.r[0];'],
  ['p: { r: M }', 'p.r = [1, 2]; return p.r[0];'],
  ['p: { r: M }', 'p.r.push(1); return p.r.length;'],
  ['p: { r: M }', 'p.r.sort(); return p.r[0];'],
  ['p: { r: M }', 'const r = p.r; r[0] = 9; return p.r[0];'],
  ['p: { n: number; r: M }', 'p.n = 1; return p.r[0];'],
  // An element with a type that has no model must not change the length that is known.
  ['rs: readonly [string | number, number][]', 'return rs.length ? rs[0]!.length : 2;'],
  ['p: { r: readonly [number, string | number, Date] }', 'return p.r.length;'],
  // Types and values without a fixed length, and code that is not checked.
  ['p: { r: [number, number?] }', 'return p.r[0];'],
  ['p: { r: [number, ...number[]] }', 'return p.r[0];'],
  ['x: any', 'const p: { readonly r: M } = { r: x }; return p.r[0];'],
  ['p: { r: M }', 'return trusted(p);'],
])('rejects f(%s) { %s }', async (param, body) => {
  const { verified, messages } = await run(`type M = [number, number];
/** @ensures xs[0] === 5 */
export function poke(xs: number[]): void { if (xs.length === 0) throw new Error('empty'); xs[0] = 5; }
/** @trusted
 * @ensures true */
export function trusted(p: { readonly r: M }): number { return 1; }
/** @ensures true */
export function f(${param}): number { ${body} }`);
  expect(verified).not.toContain('f');
  expect(messages.length).toBeGreaterThan(0);
});

test.each([false, true])('JSDoc types, with --isolated: %s', async (isolated) => {
  const source = (post: string) => `/** @typedef {[number, number]} Range */
/** @typedef {{ isMatch: boolean, range: Range }} Match */
/**
 * @param {readonly Range[]} ranges
 * @returns {number}
 * @ensures result === ranges.length
 */
export function countRanges(ranges) { return ranges.length; }
/**
 * @param {string} text
 * @returns {Match}
 * @ensures ${post}
 */
export function matchAll(text) { return { isMatch: true, range: [0, text.length - 1] }; }
`;
  expect(await run(source('result.range[1] === text.length - 1'), '.js', isolated)).toEqual({
    verified: ['countRanges', 'matchAll'],
    messages: [],
  });
  expect(await run(source('result.range[1] >= 0'), '.js', isolated)).toEqual({
    verified: ['countRanges'],
    messages: ['Postcondition failed'],
  });
});

test.each(['p: { readonly r: M }', 'rs: readonly M[]', 'p: { readonly q: { readonly r: M } }'])(
  'checked exports refuse f(%s)',
  async (param) => {
    const file = save(`type M = readonly [number, number];
/** @ensures result === 1 */
export function f(${param}): number { return 1; }`);
    const { diagnostics } = await compile([file], { checkedExports: true });
    expect(diagnostics.map((d) => d.message)).toContain(
      'Checked exports cannot check an array with a fixed length. Pass and return its elements by name',
    );
  },
);

// A new array of such arrays, or of objects, as an argument (#1866).
const rows = `type Range = readonly [number, number];
/** @ensures result === ranges.length */
export function countRanges(ranges: readonly Range[]): number { return ranges.length; }
/** @requires ranges.length > 0
 * @ensures Object.is(result, ranges[0][1]) */
export function firstEnd(ranges: readonly Range[]): number { return ranges[0]![1]; }
/** @requires xs.length > 0
 * @ensures result === xs[0].a */
export function firstName(xs: readonly { a: string; b: number }[]): string { return xs[0]!.a; }
/** @requires n > 0
 * @ensures result > 0 */
export function positive(n: number): number { return n; }
`;
const rowFunctions = ['countRanges', 'firstEnd', 'firstName', 'positive'];
test('passes a new array of tuples or objects', async () => {
  const callers = `/** @ensures result === 1 */
export function one(x: number): number { return countRanges([[x, 1]]); }
/** @ensures result === 2 */
export function two(x: number, r: Range): number { return countRanges([r, [x, 1]]); }
/** @ensures result === 0 */
export function none(): number { return countRanges([]); }
/** @ensures Object.is(result, y) */
export function end(x: number, y: number): number { return firstEnd([[x, y], [y, x]]); }
/** @ensures result === s */
export function name(s: string): string { return firstName([{ b: 1, a: s }]); }
/** @requires n > 0 */
export function called(n: number): number { return countRanges([[positive(n), 1]]); }`;
  expect(await run(rows + callers)).toEqual({
    verified: [...rowFunctions, 'one', 'two', 'none', 'end', 'name', 'called'],
    messages: [],
  });
  const js = `/** @param {readonly (readonly [number, number])[]} ranges
 * @returns {number}
 * @ensures result === ranges.length */
export function count(ranges) { return ranges.length; }
/** @param {number} x
 * @returns {number}
 * @ensures result === 1 */
export function one(x) { return count([[x, 1]]); }`;
  expect(await run(js, '.js', true)).toEqual({ verified: ['count', 'one'], messages: [] });
});
test.each([
  ['return countRanges([[x, 1]]);', 'Postcondition failed'],
  ['return firstEnd([]);', 'Precondition failed calling firstEnd'],
  ['return countRanges([[1, positive(x)]]);', 'Precondition failed calling positive'],
  ['return firstName([{ a: "", b: positive(x) }]).length;', 'Precondition failed calling positive'],
  // Each column is an argument, so a check could use what a later call ensures.
  ['return countRanges([[x, 1], [positive(x), 2]]);', 'Store the result of each call'],
  ['return countRanges([...rs, [1, 2]]);', 'Give an array with a spread a name'],
])('a new array of tuples or objects proves no more: %s', async (body, message) => {
  const { verified, messages } = await run(`${rows}/** @ensures result === 2 */
export function f(x: number, rs: readonly Range[]): number { ${body} }`);
  expect(verified).toEqual(rowFunctions);
  expect(messages.join('\n')).toContain(message);
});

test.each([false, true])('let copies the values of a tuple, isolated %s', async (isolated) => {
  const source = `/**
  * @param {[number, number]} angles
  * @returns {number}
  * @requires angles[0] >= 0
  * @ensures target: result >= 0
  */
  export function first(angles) {
    let [a, b] = angles;
    if (b > 0) a = 0;
    return a;
  }`;
  expect(await run(source, '.js', isolated)).toEqual({ verified: ['first'], messages: [] });
  const file = save(source.replace('result >= 0', 'result > 0'), '.js');
  expect((await verify([file], { isolated })).diagnostics).toMatchObject([
    { line: 5, clause: 'target', message: 'Postcondition failed', counterexample: { $result: '0' } },
  ]);
});

test('let patterns on tuples refuse defaults', async () => {
  expect(
    (
      await run(`/** @ensures true */
  export function first(pair: [number,number]) { let [a = 1] = pair; return a; }`)
    ).messages[0],
  ).toMatch(/plain names/);
});
