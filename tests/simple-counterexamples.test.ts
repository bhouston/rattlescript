import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, expect, test, vi } from 'vitest';
import { resourceLimits } from '../packages/ir/src/solver-limits.js';
import { verify, type Options, type QueryTiming } from '../packages/core/src/verify.js';
import { sharedContext } from '../packages/ir/tests/shared-context.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-simple-'));
const limits = { ...resourceLimits };
afterAll(() => rmSync(dir, { recursive: true, force: true }));
afterEach(() => Object.assign(resourceLimits, limits));

let index = 0;
async function failure(code: string, options: Options = {}, extension = '.vts') {
  const path = join(dir, ++index + extension);
  writeFileSync(path, code);
  const { diagnostics } = await verify([path], options);
  expect(diagnostics).toHaveLength(1);
  return diagnostics[0]!;
}
async function verifies(code: string) {
  const path = join(dir, ++index + '.vts');
  writeFileSync(path, code);
  expect((await verify([path])).diagnostics).toEqual([]);
}
const sum = (contract: string) => `export function sum(x: float64, y: float64): float64 ${contract} { return x + y; }`;

const nonFinite = 'This failure needs an input that is NaN or infinite. ';
const negativeZero = 'This failure needs an input that is NaN, infinite or -0. ';

test('a failure at ordinary values shows small integers and no hint', async () => {
  const d = await failure(sum('ensures result > x;'));
  expect(d.hint).toBeUndefined();
  expect(d.irrelevant).toBeUndefined();
  const { x, y, $result } = d.counterexample!;
  expect(['0', '1']).toContain(x);
  expect(['0', '1']).toContain(y);
  expect(Number($result)).toBe(Number(x) + Number(y));
  expect(Number($result) > Number(x)).toBe(false);
});

test('small integers are used when zero and one do not fail', async () => {
  const d = await failure(sum('requires x > 2 && y > 3; ensures result < 0;'));
  const [x, y] = [Number(d.counterexample!.x), Number(d.counterexample!.y)];
  expect([3, 4, 5, 6, 7, 8, 9, 10]).toContain(x);
  expect([4, 5, 6, 7, 8, 9, 10]).toContain(y);
  expect(d.counterexample!.$result).toBe(String(x + y));
});

test('a failure that needs a large value stays finite and is one real violation', async () => {
  const d = await failure(sum('requires Number.isFinite(x) && Number.isFinite(y); ensures Number.isFinite(result);'));
  const [x, y] = [Number(d.counterexample!.x), Number(d.counterexample!.y)];
  expect(Number.isFinite(x) && Number.isFinite(y)).toBe(true);
  expect(Number.isFinite(x + y)).toBe(false);
  expect(Number(d.counterexample!.$result)).toBe(x + y);
  expect(d.hint).toBeUndefined();
});

test('a failure that needs a subnormal value has no hint', async () => {
  const d = await failure(
    'export function half(x: float64): boolean requires x > 0; ensures result; { return x / 2 > 0; }',
  );
  expect(d.counterexample).toEqual({ x: '5e-324', $result: 'false' });
  expect(d.hint).toBeUndefined();
});

test('binary32 inputs keep binary32 values', async () => {
  const d = await failure(
    'export function scale(x: float32): float64 requires x > 20.5; ensures result < 9; { return x * 0.5; }',
  );
  const x = Number(d.counterexample!.x);
  expect(Math.fround(x)).toBe(x);
  expect(Number(d.counterexample!.$result)).toBe(x * 0.5);
});

test.each(['a: float32, b: float32', 'a: float32 | null'])('%s costs the solver nothing if unused', async (inputs) => {
  const source = `export function f(x: float64, ${inputs}): float64 ensures result === x; { return x; }`;
  const d = await failure(source, { queryResourceLimit: 10_000 });
  expect(d.message).toBe('Postcondition failed');
  const { a } = d.counterexample!;
  expect(a === 'null' || Object.is(Math.fround(Number(a)), Number(a))).toBe(true);
  expect(d.irrelevant).toContain('a');
});

test.each([
  ['no other', 'return xs[i] * gain + bias;'],
  ['an earlier', 'const scale = gain * 2 + bias; return xs[i] * scale;'],
  ['a guarded', 'if (i < 0) { return gain; } return xs[i] * bias;'],
  ['a conditional', 'const own = none === null ? gain : none; return xs[i] * own * bias;'],
])('a binary32 input that %s statement uses costs a goal without it nothing', async (_, body) => {
  const source = `export function at(xs: readonly number[], i: int, gain: float32, bias: float32, none: float32 | null): number { ${body} }`;
  const attempts: string[] = [];
  const onQuery = ({ strategy, outcome }: QueryTiming) => attempts.push(strategy + ' ' + outcome);
  const d = await failure(source, { queryResourceLimit: 10_000, onQuery });
  expect(d.message).toBe('Array index out of bounds');
  // No attempt reaches its limit.
  expect(attempts.filter((attempt) => !/^solver (?:un)?sat$/.test(attempt))).toEqual([]);
  expect(d.irrelevant).toEqual(expect.arrayContaining(['gain', 'bias']));
});

test('a binary32 input keeps its precision where only an assumption mentions it', async () => {
  // No binary32 value is equal to 0.1.
  const source = (type: string) => `
    function same(a: ${type}): float64 ensures Object.is(result, a); { return a; }
    export function f(a: ${type}): float64 ensures result !== 0.1; { return same(a); }`;
  await verifies(source('float32'));
  expect((await failure(source('float64'))).counterexample).toMatchObject({ a: '0.1', $result: '0.1' });
});

test('a goal without a binary32 input can rely on a call that ran after the input was read', async () => {
  await verifies(`
    function same(n: int): int ensures result === n; { return n; }
    export function f(n: int, a: float32): int requires n > 0; ensures result > 0; { let twice = a * 2; return same(n); }`);
});

test('impossible preconditions on a binary32 input are reported', async () => {
  const d = await failure(
    'export function f(x: float64, a: float32): float64 requires a === 0.1; ensures result === x; { return x; }',
  );
  expect(d.message).toBe('Unsatisfiable preconditions');
});

test('NaN that breaks a strict equality suggests Object.is, and the suggestion works', async () => {
  const d = await failure(sum('ensures result === x + y;'));
  expect(d.message).toBe('Postcondition failed');
  expect(d.counterexample!.$result).toBe('NaN');
  expect(d.hint).toBe(
    nonFinite + 'NaN === NaN is false, so compare with Object.is if NaN is intended, or require finite inputs',
  );
  await verifies(sum('ensures Object.is(result, x + y);'));
});

test('NaN that breaks another comparison suggests finite inputs, and the suggestion works', async () => {
  const square = (requires: string) =>
    `export function square(x: float64): float64 ${requires} ensures result >= 0; { return x * x; }`;
  const d = await failure(square(''));
  expect(d).toMatchObject({ counterexample: { x: 'NaN', $result: 'NaN' } });
  expect(d.hint).toBe(nonFinite + 'Require finite inputs, for example with Number.isFinite, or handle these values');
  await verifies(square('requires Number.isFinite(x);'));
});

test('an equality that is not the cause does not suggest Object.is', async () => {
  const d = await failure(
    'export function same(x: float64): float64 ensures result === x && x >= -Infinity; { return x; }',
  );
  expect(d).toMatchObject({ counterexample: { x: 'NaN', $result: 'NaN' } });
  expect(d.hint).toBe(nonFinite + 'Require finite inputs, for example with Number.isFinite, or handle these values');
});

test('a signed zero that breaks Object.is suggests ===, and the suggestion works', async () => {
  const zero = (ensures: string) =>
    `export function zero(x: float64): float64 requires Number.isFinite(x); ensures ${ensures}; { return x + 0; }`;
  const d = await failure(zero('Object.is(result, x)'));
  expect(d.counterexample).toEqual({ x: '-0', $result: '0' });
  expect(d.hint).toBe(negativeZero + 'Compare with === if the sign of zero does not matter');
  await verifies(zero('result === x'));
});

test('a signed zero that === would not fix asks to exclude it', async () => {
  const d = await failure(
    'export function same(x: float64): float64 requires Number.isFinite(x); ensures !Object.is(result, -0); { return x; }',
  );
  expect(d.counterexample).toEqual({ x: '-0', $result: '-0' });
  expect(d.hint).toBe(negativeZero + 'Exclude these inputs or handle them');
});

test('an unsafe operation, which has no clause, still explains special values', async () => {
  const d = await failure(
    `export function index(x: float64): int { return x >= 0 && x <= 5 ? 0 : Number.isFinite(x) ? 1 : toInt(x); }
     function toInt(x: float64): int requires Number.isFinite(x); { return 0; }`,
  );
  expect(d.hint).toMatch(nonFinite);
});

test('inputs that cannot affect the failure are listed and keep their values', async () => {
  const d = await failure(
    `export function first(x: float64, y: float64, n: int, s: string, b: boolean): float64
      ensures result > 0; { return x; }`,
  );
  expect(d.irrelevant).toEqual(['y', 'n', 's', 'b']);
  expect(Object.keys(d.counterexample!)).toEqual(['x', 'y', 'n', 's', 'b', '$result']);
});

test('inputs used by a precondition or by the path are relevant', async () => {
  const d = await failure(
    `export function pick(x: float64, y: float64, n: int, b: boolean, unused: int): float64
      requires y > 2;
      ensures result > 0;
    { if (n > 5 && b) return x; return 1; }`,
  );
  expect(d.irrelevant).toEqual(['unused']);
  expect(Number(d.counterexample!.y)).toBeGreaterThan(2);
  expect(Number(d.counterexample!.n)).toBeGreaterThan(5);
  expect(d.counterexample!.b).toBe('true');
});

test('an input used only by the contract of a callee is relevant', async () => {
  const path = join(dir, 'callee.vts');
  writeFileSync(
    path,
    `export function above(y: int): int requires y < 100; ensures result > y; { return y + 1; }
     export function next(y: int, unused: int): int requires y < 100; ensures result > 5; { return above(y); }`,
  );
  const { verified, diagnostics } = await verify([path]);
  expect(verified).toEqual(['above']);
  expect(diagnostics[0]!.irrelevant).toEqual(['unused']);
});

test('arrays and collections are always shown', async () => {
  const d = await failure(
    `export function pick(xs: readonly int[], m: ReadonlyMap<int, int>, n: int): int
      requires n === 1; ensures result > 1; { return n; }`,
  );
  expect(d.irrelevant).toBeUndefined();
});

test('a simpler number does not replace an array that prints in full', async () => {
  const ctx = await sharedContext();
  using check = vi.spyOn(ctx.Solver.prototype, 'check');
  const queries: QueryTiming[] = [];
  const d = await failure(
    `export function read(xs: readonly int[], k: float64): boolean
      requires xs.length === 1 ? k > 1e300 : (k === 1 || k === 2) && xs.length === 100;
      ensures result; { return k === 1; }`,
    {
      // This leaves out the easier forms of the query, which would answer before the retry.
      queryResourceLimit: 30_000,
      onQuery(q) {
        queries.push(q);
        // Without an answer from the main query, the retry with at most three elements finds the violation.
        if (q.message === 'Missing return') check.mockResolvedValueOnce('unknown');
      },
    },
  );
  expect(queries).toContainEqual(expect.objectContaining({ strategy: 'retry', outcome: 'sat' }));
  expect(queries).toContainEqual(expect.objectContaining({ strategy: 'simplify', outcome: 'sat' }));
  expect(d.counterexample).toMatchObject({ 'xs.length': '1', xs: expect.any(String) });
  expect(d.abstract).toBeUndefined();
});

const vectors = `class V {
  constructor() { this.x = 0; this.y = 0; }
  /** @param {V} v
   * @return {V}
   * @ensures this.x === old(this.x) + old(v.x) */
  add(v) { this.x += v.x; this.y += v.y; return this; }
}`;

test('isolated methods map omitted fields to their source names', async () => {
  const d = await failure(vectors, { isolated: true, numericMode: 'float64' }, '.js');
  expect(d).toMatchObject({ message: 'Postcondition failed', hint: expect.stringContaining('Object.is') });
  expect(Object.values(d.counterexample!)).toContain('NaN');
  for (const name of d.irrelevant ?? []) expect(d.counterexample).toHaveProperty([name]);
  expect(d.irrelevant ?? []).not.toContain('this.x');
  expect(d.irrelevant ?? []).not.toContain('v.x');
});

test.each([
  ['each attempt', { simpler: 1 }],
  ['the total', { simplest: 0 }],
])('running out of %s keeps a violation and claims nothing', async (_, change) => {
  Object.assign(resourceLimits, change);
  const queries: QueryTiming[] = [];
  const d = await failure(sum('ensures result === x + y;'), { onQuery: (q) => queries.push(q) });
  const attempts = queries.filter((q) => q.strategy === 'simplify');
  expect(attempts.every((q) => q.outcome === 'unknown')).toBe(true);
  expect(attempts.length > 0).toBe('simpler' in change);
  expect(d).toMatchObject({ message: 'Postcondition failed', counterexample: { $result: 'NaN' } });
  expect(d.hint).toBeUndefined();
});

test('the extra work stays within its limit', async () => {
  const queries: QueryTiming[] = [];
  Object.assign(resourceLimits, { simpler: 50_000, simplest: 100_000 });
  await failure('export function half(x: float64): boolean requires x > 0; ensures result; { return x / 2 > 0; }', {
    onQuery: (q) => queries.push(q),
  });
  const attempts = queries.filter((q) => q.strategy === 'simplify');
  expect(attempts.map((q) => q.resourceLimit)).toEqual(
    attempts.map((_, i) => Math.min(50_000, 100_000 - attempts.slice(0, i).reduce((n, q) => n + q.resources, 0))),
  );
  expect(attempts.length).toBeGreaterThan(1);
});

test('no simpler model is sought for a proof', async () => {
  const path = join(dir, 'proof.vts');
  writeFileSync(path, sum('ensures Object.is(result, x + y);'));
  const queries: QueryTiming[] = [];
  expect((await verify([path], { onQuery: (q) => queries.push(q) })).diagnostics).toEqual([]);
  expect(queries.map((q) => q.strategy)).not.toContain('simplify');
});

test.each([
  ['implies(Number.isSafeInteger(value), result === String(value))', true],
  ["implies(typeof value === 'number', result !== '-0')", true],
  ['implies(Number.isSafeInteger(value) && !Object.is(value, -0), result === String(value))', false],
])('the text of a value of any type: %s', async (claim, fails) => {
  const code = `const INFINITY = 1 / 0;
/** @ensures ${claim} */
export function toKey(value: any): any {
  if (typeof value === 'string' || typeof value === 'symbol') return value;
  const result = value + '';
  return result == '0' && 1 / +value == -INFINITY ? '-0' : result;
}`;
  if (fails) expect((await failure(code, {}, '.ts')).counterexample).toEqual({ value: '-0', $result: '"-0"' });
  else {
    const path = join(dir, ++index + '.ts');
    writeFileSync(path, code);
    expect(await verify([path])).toMatchObject({ verified: ['toKey'], diagnostics: [] });
  }
});
