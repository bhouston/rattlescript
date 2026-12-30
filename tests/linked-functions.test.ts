import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify, verifyWithAssumptions } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-linked-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
writeFileSync(
  join(dir, 'helpers.ts'),
  `let state = 0;
/** @ensures result === (value !== undefined && value !== null) */
export function isDefined(value: unknown): boolean { return value !== undefined && value !== null; }
/** @ensures result === (value !== undefined) */
export function has<T>(value: T | undefined): value is T { return value !== undefined; }
/** @ensures result >= 0
 * @ensures result <= 10 */
export default function clamp(n: number): number { return n > 10 ? 10 : n >= 0 ? n : 0; }
/** @requires n > 0
 * @ensures result > 0 */
export function positive(n: number): number { return n; }
/** @ensures result === n + 1 */
export function wrong(n: number): number { return n; }
/** @ensures result === 1 */
export function sets(n: number): number { state = n; return 1; }
export function check(ok: boolean): void { if (!ok) throw new Error('no'); }
export function second(a: number, b = 2): number { return b; }
export async function later(n: number): Promise<number> { return n; }
/** @ensures result === 10 */
export function count(): number { let i = 0; while (i < 10) i++; return i; }
/** @trusted
 * @ensures result >= 0 */
function sensor(): number { return Date.now(); }
/** @ensures result >= 1 */
export function measure(): number { return sensor() + 1; }
/** @ensures result === xs.length */
export function size(xs: readonly number[]): number { return xs.length; }
/** @requires xs.every((x) => x >= 0)
 * @ensures result >= 0 */
export function total(xs: readonly number[]): number { let s = 0; for (const x of xs) s += x; return s; }
/** @ensures result === xs.includes(x) */
export function contains<T extends string>(xs: readonly T[], x: T): boolean { return xs.includes(x); }
/** @requires xs.length > 0
 * @ensures xs[0] === 1 */
export function fill(xs: number[]): void { xs[0] = 1; }
/** @ensures result === (s ?? 'z') */
export function orZ(s: string | null | undefined): string { return s ?? 'z'; }
export const least = (n: number): number => (n > 1 ? n : 1);
`,
);
const names =
  'clamp, { isDefined, has, positive as above, wrong, sets, check, second, later, count, measure, least, size, total, contains, fill, orZ }';
let id = 0;
function write(body: string) {
  const file = join(dir, `case${++id}.ts`);
  writeFileSync(
    file,
    `import ${names} from './helpers';
/** @ensures result === 2 */
function two(): number { return 2; }
/** @invariant this.n >= 0 */
export class A {
  n = 0;
  items: number[] = [];
  ${body}
}`,
  );
  return file;
}
async function run(body: string) {
  const { verified, diagnostics } = await verify([write(body)]);
  const own = diagnostics.filter(({ file }) => file.includes('case'));
  return { ok: verified.includes('A.f'), messages: own.map(({ message }) => message) };
}
const proved = { ok: true, messages: [] };
const refuted = { ok: false, messages: ['Postcondition failed'] };

test('a method uses the contract of an imported function, and no more than that', async () => {
  const add = (claim: string) =>
    run(`/** @requires Number.isSafeInteger(this.n + 1)
   * @ensures ${claim} */
  f(value: string | undefined): void { if (!isDefined(value)) return; this.n += 1; }`);
  expect(await add('this.n >= old(this.n)')).toEqual(proved);
  expect(await add('this.n > old(this.n)')).toEqual(refuted);
  const limit = (claim: string) => run(`/** @ensures ${claim} */ f(v: number): void { this.n = clamp(v); }`);
  expect(await limit('this.n <= 10')).toEqual(proved);
  expect(await limit('this.n <= 9')).toEqual(refuted);
});

test.each([
  ['a type parameter', 'result === (v !== undefined)', 'result', 'v: string | undefined', 'boolean', 'has(v)'],
  ['an arrow function', 'result >= 1', 'result > 1', 'v: number', 'number', 'least(v)'],
  ['a function of the same file', 'result === 2', 'result === 3', '', 'number', 'two()'],
  ['a function with a loop', 'result === 10', 'result === 9', '', 'number', 'count()'],
  [
    'a function that reads an array',
    'result === xs.length',
    'result > 0',
    'xs: readonly number[]',
    'number',
    'size(xs)',
  ],
  [
    'a function that reads an array of strings',
    'result === xs.includes("a")',
    'result',
    'xs: readonly string[]',
    'boolean',
    "contains(xs, 'a')",
  ],
  ['a function with null', "result === 'z'", "result === ''", '', 'string', 'orZ(null)'],
  ['a function with undefined', "result === 'z'", "result === ''", '', 'string', 'orZ(undefined)'],
  ['a function that calls others', 'result >= 1', 'result >= 2', '', 'number', 'measure()'],
])('a method can call %s', async (_, claim, wrong, params, type, call) => {
  const text = (ensures: string) => `/** @ensures ${ensures} */ f(${params}): ${type} { return ${call}; }`;
  expect(await run(text(claim))).toEqual(proved);
  expect(await run(text(wrong))).toEqual(refuted);
});

test('a call proves the precondition, and a throw must keep the invariant', async () => {
  const call = (tag: string) => run(`/** ${tag}\n * @ensures result > 0 */ f(v: number): number { return above(v); }`);
  expect(await call('@requires v > 0')).toEqual(proved);
  expect(await call('')).toEqual({ ok: false, messages: ['Precondition failed calling positive'] });
  const array = (tag: string) =>
    run(`/** ${tag}\n * @ensures result >= 0 */ f(xs: readonly number[]): number { return total(xs); }`);
  expect(await array('@requires xs.every((x) => x >= 0)')).toEqual(proved);
  expect(await array('')).toEqual({ ok: false, messages: ['Precondition failed calling total'] });
  const thrown = (body: string) => run(`/** @ensures this.n === 1 */ f(ok: boolean): void { ${body} this.n = 1; }`);
  expect(await thrown('check(ok);')).toEqual(proved);
  expect(await thrown('this.n = -1; check(ok);')).toEqual({
    ok: false,
    messages: ['The class invariant of A can be broken where this throws'],
  });
});

test.each([
  ['return wrong(v);', 'Unverified callee wrong'],
  ['return sets(v);', 'Unverified callee sets'],
  ['later(v); return 1;', 'A method can call later only if its result is a number'],
  ['return second(v);', 'Pass a value that is not undefined for b of second'],
  ['isDefined(this); return 1;', 'Expected unknown, got object'],
  ['has(this); return 1;', 'An object cannot be an argument for a type parameter here'],
  // The write could change an array of the object.
  ['const xs = [v]; fill(xs); return 1;', 'A method can call fill only if its result is a number'],
  ['return size(this.items);', 'Expected the name of a float64[] array'],
])('refuses %s', async (body, message) => {
  const { ok, messages } = await run(`/** @ensures result === result */ f(v: number): number { ${body} }`);
  expect(ok).toBe(false);
  expect(messages).toEqual([expect.stringContaining(message)]);
});

test('the report lists a linked function once, and what it trusts belongs to the method', async () => {
  const file = write('/** @ensures result >= 1 */ f(): number { return measure(); }');
  const { verified, assumptions } = await verifyWithAssumptions([file]);
  expect(verified.filter((name) => name === 'measure')).toHaveLength(1);
  expect(assumptions.filter(({ name }) => name === 'measure')).toHaveLength(1);
  expect(assumptions.find(({ name }) => name === 'A.f')).toMatchObject({
    callees: ['measure'],
    trusted: [{ name: 'sensor' }],
  });
});

test('a method cannot pass an array that a write to a field can change', async () => {
  const { ok, messages } = await run(`/** @ensures this.n === xs.length */
  f(xs: readonly number[]): void { this.items.push(1); this.n = size(xs); }`);
  expect(ok).toBe(false);
  expect(messages).toEqual(['A write to an array is unsupported in a method with a readonly array']);
});
