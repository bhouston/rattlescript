import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { compile, verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'rattlescript-filter-reduce-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

let count = 0;
function write(source: string, extension = 'rts') {
  const file = join(dir, `fold${count++}.${extension}`);
  writeFileSync(file, source);
  return file;
}
const check = (source: string, extension = 'rts') =>
  verify([write(source, extension)], { numericMode: 'safe-integer' });
const messages = async (source: string, extension = 'rts') =>
  (await check(source, extension)).diagnostics.map((d) => d.message);
const execute = (js: string) => import(/* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(js));

function random(givenSeed: number) {
  let seed = givenSeed;
  return () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
}

const positive = `
export function positives(xs: readonly number[]): readonly number[]
  ensures result.length <= xs.length;
  ensures result.every(x => x > 0);
  ensures !xs.some(x => x > 0) || result.length > 0;
  ensures result.length === xs.length || xs.some(x => x <= 0);
  ensures xs.length !== 2 || !xs.every(x => x > 0) || (result[0] === xs[0] && result[1] === xs[1]);
{
  return xs.filter(x => x > 0);
}

export function quadrupledEvens(xs: readonly bigint[]): readonly bigint[]
  ensures result.every(y => y % 4n === 0n);
{
  const evens = xs.filter(x => x % 2n === 0n);
  return evens.map(x => x * 2n);
}

export function sum(xs: readonly number[]): number
  requires xs.length <= 1000;
  requires xs.every(x => 0 <= x && x <= 100);
  ensures 0 <= result && result <= 100 * xs.length;
{
  return xs.reduce((acc, x, i) => {
    invariant 0 <= acc && acc <= 100 * i;
    return acc + x;
  }, 0);
}

export function total(xs: readonly bigint[], start: bigint): bigint
  ensures xs.length > 0 || result === start;
{
  return xs.reduce((acc, x) => acc + x, start);
}

export function count(xs: readonly number[]): number
  ensures 0 <= result && result <= xs.length;
{
  return xs.reduce((n, x, i) => {
    invariant 0 <= n && n <= i;
    return x > 0 ? n + 1 : n;
  }, 0);
}
`;

test('proves filter order, membership and completeness, and reduce invariants', async () => {
  const report = await verify([write(positive)], { numericMode: 'safe-integer' });
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toEqual(['positives', 'quadrupledEvens', 'sum', 'total', 'count']);
}, 60_000);

test('runs the emitted code on random inputs and agrees with each guarantee', async () => {
  const report = await compile([write(positive)], { numericMode: 'safe-integer' });
  expect(report.diagnostics).toEqual([]);
  const { javascript } = report.outputs[0];
  // Fold invariants are erased. The callback body ships unchanged.
  expect(javascript).not.toContain('invariant');
  expect(javascript).toContain('return acc + x;');
  const m = await execute(javascript);
  const next = random(11);
  for (let round = 0; round < 300; round++) {
    const xs = Array.from({ length: Math.floor(next() * 6) }, () => Math.floor(next() * 9) - 4);
    const bs = xs.map(BigInt);
    const kept = m.positives(xs);
    expect(kept).toEqual(xs.filter((x) => x > 0));
    expect(kept.length <= xs.length && kept.every((x: number) => x > 0)).toBe(true);
    expect(m.quadrupledEvens(bs).every((y: bigint) => y % 4n === 0n)).toBe(true);
    const scores = xs.map((x) => (x + 4) * 12);
    const s = m.sum(scores);
    expect(s).toBe(scores.reduce((a, b) => a + b, 0));
    expect(0 <= s && s <= 100 * scores.length).toBe(true);
    expect(m.total(bs, 3n)).toBe(bs.reduce((a, b) => a + b, 3n));
    expect(m.count(xs)).toBe(xs.filter((x) => x > 0).length);
  }
}, 60_000);

test('rejects claims that would pass with a wrong filter encoding', async () => {
  // Order: the first kept element is the earliest match.
  expect(
    await messages(`export function f(xs: readonly number[]): readonly number[]
      ensures xs.length !== 2 || !xs.every(x => x > 0) || result[0] === xs[1];
    { return xs.filter(x => x > 0); }`),
  ).toEqual(['Postcondition failed']);
  // Count: elements that fail the predicate are dropped.
  expect(
    await messages(`export function f(xs: readonly number[]): readonly number[]
      ensures result.length === xs.length;
    { return xs.filter(x => x > 0); }`),
  ).toEqual(['Postcondition failed']);
  // Membership: a kept element always satisfies the predicate.
  expect(
    await messages(`export function f(xs: readonly number[]): readonly number[]
      ensures result.every(x => x > 1);
    { return xs.filter(x => x > 0); }`),
  ).toEqual(['Postcondition failed']);
  // Completeness is not vacuous: an empty result needs no matches.
  expect(
    await messages(`export function f(xs: readonly number[]): readonly number[]
      ensures result.length === 0;
    { return xs.filter(x => x > 0); }`),
  ).toEqual(['Postcondition failed']);
  expect(
    await messages(`export function f(xs: readonly number[]): number
      { const ys = xs.filter(x => x > 0); return ys[0]; }`),
  ).toEqual(['Array index out of bounds']);
  expect(
    await messages(`export function f(xs: readonly number[]): readonly number[] { return xs.filter(x => x + 1 > 0); }`),
  ).toEqual(['Unsafe integer arithmetic']);
  // Node confirms the concrete witnesses.
  const { f } = await execute('export function f(xs) { return xs.filter((x) => x > 0); }');
  expect(f([1, 2])[0]).not.toBe(2);
  expect(f([0]).length).not.toBe(1);
}, 60_000);

test('finds filter counterexamples at small lengths after the main query gives up', async () => {
  // A budget of one step makes the unrestricted search give up, so the verdict must
  // come from the retry that bounds every array parameter to three elements.
  const timings: string[] = [];
  for (const claim of ['result.every(x => x > 1)', 'result.length === 0']) {
    const report = await verify(
      [
        write(`export function f(xs: readonly int[]): readonly int[]
          ensures ${claim};
        { return xs.filter(x => x > 0); }`),
      ],
      { queryResourceLimit: 1, onQuery: (q) => timings.push(q.strategy + ' ' + q.outcome) },
    );
    expect(report.diagnostics.map((d) => d.message)).toEqual(['Postcondition failed']);
  }
  expect(timings.filter((t) => t === 'retry sat')).toHaveLength(2);
}, 60_000);

test('checks reducer obligations in every state allowed by the invariant', async () => {
  // A plain sum of safe integers can overflow without a bound.
  expect(
    await messages(`export function f(xs: readonly number[]): number { return xs.reduce((acc, x) => acc + x, 0); }`),
  ).toEqual([
    'Unsafe integer arithmetic. Nothing is known about acc until the reduce callback starts with invariant(...)',
  ]);
  // Preconditions on the elements alone do not bound the accumulator.
  expect(
    await messages(`export function f(xs: readonly number[]): number
      requires xs.length <= 1000;
      requires xs.every(x => 0 <= x && x <= 100);
    { return xs.reduce((acc, x) => acc + x, 0); }`),
  ).toEqual([
    'Unsafe integer arithmetic. Nothing is known about acc until the reduce callback starts with invariant(...)',
  ]);
  // An invariant that is not inductive.
  expect(
    await messages(`export function f(xs: readonly number[]): number
      requires xs.length <= 1000;
      requires xs.every(x => 0 <= x && x <= 100);
    {
      return xs.reduce((acc, x, i) => {
        invariant 0 <= acc && acc <= 10 * i;
        return acc + x;
      }, 0);
    }`),
  ).toEqual(['Reduce invariant not preserved']);
  // An invariant that the initial value violates.
  expect(
    await messages(`export function f(xs: readonly bigint[]): bigint
      requires xs.every(x => x >= 0n);
    {
      return xs.reduce((acc, x) => {
        invariant acc >= 1n;
        return acc + x;
      }, 0n);
    }`),
  ).toEqual(['Reduce invariant failed on entry']);
  // Without an invariant only the empty case is known.
  expect(
    await messages(`export function f(xs: readonly bigint[]): bigint
      requires xs.every(x => x >= 0n);
      ensures result >= 0n;
    { return xs.reduce((acc, x) => acc + x, 0n); }`),
  ).toEqual(['Postcondition failed. Nothing is known about acc until the reduce callback starts with invariant(...)']);
  // The invariant holds at the end, but it does not imply the claim.
  expect(
    await messages(`export function f(xs: readonly number[]): number
      requires xs.length <= 1000;
      requires xs.every(x => 0 <= x && x <= 100);
      ensures result <= 50 * xs.length;
    {
      return xs.reduce((acc, x, i) => {
        invariant 0 <= acc && acc <= 100 * i;
        return acc + x;
      }, 0);
    }`),
  ).toEqual(['Postcondition failed']);
  expect(
    await messages(`export function f(xs: readonly bigint[]): bigint {
      return xs.reduce((acc, x) => acc + 10n / x, 0n);
    }`),
  ).toEqual(['Division by zero']);
}, 60_000);

test('rejects unsupported folds', async () => {
  const cases: [string, string][] = [
    ['xs.reduce((a, x) => a + x)', 'Expected reduce((acc, x) => e, init) with an explicit initial value'],
    ['xs.reduceRight((a, x) => a + x, 0n)', 'Array reduceRight is unsupported. Use reduce'],
    [
      'xs.reduce((a, x, i, all) => a + x, 0n)',
      'Expected reduce((acc, x) => e, init) or reduce((acc, x, i) => e, init) with an inline arrow',
    ],
    [
      'xs.reduce(add, 0n)',
      'Expected reduce((acc, x) => e, init) or reduce((acc, x, i) => e, init) with an inline arrow',
    ],
    ['xs.reduce((a, x) => add(a, x), 0n)', 'Array callbacks can only call specification functions in contracts'],
  ];
  for (const [body, message] of cases) {
    const source = `function add(a: bigint, b: bigint): bigint { return a + b; }
    export function f(xs: readonly bigint[]): bigint { return ${body}; }`;
    expect(await messages(source, 'ts'), body).toEqual([message]);
  }
  expect(
    await messages(
      `import { invariant } from '@rattlescript/core';
    export function f(xs: readonly bigint[]): bigint {
      return xs.reduce((a, x) => {
        invariant(x >= 0n);
        return a + x;
      }, 0n);
    }`,
      'ts',
    ),
  ).toEqual(["Unknown or unsupported variable 'x'"]);
  expect(
    await messages(`export function f(xs: readonly bigint[]): number { return xs.map(x => x > 0n).length; }`, 'ts'),
  ).toEqual(['Array elements must be bigint or numeric']);
}, 60_000);

test('reduce callbacks allow local constants while checking their initializers', async () => {
  const source = `export function f(xs: readonly bigint[]): bigint {
    return xs.reduce((a, x) => { const b = a; return b + x; }, 0n);
  }`;
  const report = await check(source, 'ts');
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toEqual(['f']);
  expect(
    await messages(
      `export function f(xs: readonly bigint[]): bigint {
      return xs.reduce((a, x) => { const b = 1n / x; return a; }, 0n);
    }`,
      'ts',
    ),
  ).toEqual(['Division by zero']);
}, 30_000);

test('supports invariant helpers in JavaScript and TypeScript', async () => {
  const js = await check(
    `import { invariant } from '@rattlescript/core';
/**
 * @param {readonly number[]} xs
 * @returns {number}
 * @requires xs.length <= 1000
 * @requires xs.every((x) => 0 <= x && x <= 100)
 * @ensures 0 <= result && result <= 100 * xs.length
 */
export function sum(xs) {
  return xs.reduce((acc, x, i) => {
    invariant(0 <= acc && acc <= 100 * i);
    return acc + x;
  }, 0);
}`,
    'js',
  );
  expect(js.diagnostics).toEqual([]);
  const ts = await check(
    `import { ensures, invariant, forall } from '@rattlescript/core';
export function allPositive(xs: readonly number[]): boolean {
  ensures((result: boolean) => result === xs.every((x) => x > 0));
  return xs.reduce((ok, x, i) => {
    invariant(ok === forall(0, i, (j) => xs[j] > 0));
    return ok && x > 0;
  }, true);
}`,
    'ts',
  );
  expect(ts.diagnostics).toEqual([]);
}, 60_000);
