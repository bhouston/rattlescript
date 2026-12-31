import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { reviewContracts, verify, type ContractSummary } from '../packages/core/src/verify.js';
import { contractStrength, reviewFunction } from '../packages/ir/src/review.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-review-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
function fixture(name: string, code: string) {
  const path = join(dir, name);
  writeFileSync(path, code);
  return path;
}

test('only the weaker search contract permits an unconditional sentinel', async () => {
  const paths = ['examples/native/scan.vts', 'examples/native/first.vts'];
  const { review, strength, ...report } = await reviewContracts(paths);
  // The review changes nothing else in the report.
  expect(report).toEqual(await verify(paths));
  expect(strength.map(({ name, status }) => [name, status])).toEqual([
    ['findNonzero', 'loose'],
    ['allZero', 'unsupported'],
    ['firstNonzero', 'exact'],
  ]);
  expect(review.filter((item) => item.replacement === 'items.length')).toMatchObject([
    { name: 'findNonzero', file: expect.stringMatching(/scan\.vts$/), status: 'allowed', abstract: true },
    { name: 'firstNonzero', status: 'rejected' },
  ]);
  expect(review).toHaveLength(6);
});

test('reports differing inputs, equivalent results and independent rejected candidates', async () => {
  const file = fixture(
    'cases.vts',
    `
    function twice(x: bigint): bigint requires x >= 0n; ensures result >= x; { return x + x; }
    function same(x: boolean): boolean ensures result === x; { return x; }
    function fixed(): boolean ensures result; { return true; }
    function bare(): bigint { return 2n; }
  `,
  );
  const { review, diagnostics } = await reviewContracts([file]);
  expect(diagnostics).toEqual([]);
  expect(review.map(({ replacement, status }) => [replacement, status])).toEqual([
    ['0n', 'rejected'],
    ['1n', 'rejected'],
    ['x', 'allowed'],
    ['false', 'rejected'],
    ['true', 'rejected'],
    ['x', 'equivalent'],
    ['false', 'rejected'],
    ['true', 'equivalent'],
  ]);
  expect(review[2]!.counterexample!.x).not.toBe('0');
});

test('keeps an original failure and skips its group', async () => {
  const report = await reviewContracts(['examples/failing/clamp.ts']);
  expect(report.diagnostics[0]?.message).toBe('Postcondition failed');
  expect(report.review).toEqual([]);
});

test('detects weak isolated clamp bounds and distinguishes signed zeros', async () => {
  const file = fixture(
    'clamp.js',
    `
    /**
     * @param {number} value
     * @param {number} min
     * @param {number} max
     * @returns {number}
     * @requires !Number.isNaN(value) && min <= max
     * @ensures min <= result && result <= max
     */
    function clamp(value, min, max) { return Math.max(min, Math.min(max, value)); }
    /** @returns {number}
     * @ensures result === 0
     */
    function signed() { return -0; }
  `,
  );
  const { review, diagnostics } = await reviewContracts([file], { isolated: true, numericMode: 'float64' });
  expect(diagnostics).toEqual([]);
  expect(review.filter((x) => x.status === 'allowed').map((x) => x.replacement)).toEqual(['min', 'max', '0']);
});

test('an inconclusive proof or equivalence check is never a surviving alternative', async () => {
  const loc = { file: 'test.ts', line: 1, column: 1 };
  const expr = { kind: 'literal', value: true, loc } as const;
  let n = 0;
  const cases = await reviewFunction(
    { loc, name: 'a', params: [], sort: 'boolean', body: [], requires: [], ensures: [{ result: 'r', expr }] },
    async () => (++n === 2 ? undefined : { ...loc, message: 'Inconclusive solver result' }),
  );
  expect(cases.map((c) => c.status)).toEqual(['inconclusive', 'inconclusive']);
});

test('CLI separates advisory output from diagnostics and rejects incompatible modes', () => {
  const cli = ['--import', 'tsx', 'packages/cli/src/cli.ts'];
  const args = ['check', '--review', 'examples/native/scan.vts'];
  const run = (...flags: string[]) => execFileSync(process.execPath, [...cli, ...args, ...flags], { encoding: 'utf8' });
  expect(run()).toMatch(/^✓ findNonzero {3}loose\n[^]*^ {4}return items\.length is allowed[^]*^1 verified: 1 loose$/m);
  expect(JSON.parse(run('--json'))).toMatchObject({ review: { length: 3 }, strength: [{ status: 'loose' }] });
  expect(spawnSync(process.execPath, [...cli, 'build', ...args.slice(1)]).status).toBe(2);
  expect(spawnSync(process.execPath, [...cli, ...args, '--gen-tests', 'bad.mjs']).status).toBe(2);
});

const discounts = `
  /** @requires price >= 0n && coupon >= 0n
   * @ensures result >= 0n */
  export function discount(price: bigint, coupon: bigint): bigint {
    if (coupon >= price) return 0n;
    return price - coupon;
  }
  /** @requires price >= 0n && coupon >= 0n
   * @ensures result === (coupon >= price ? 0n : price - coupon) */
  export function restated(price: bigint, coupon: bigint): bigint {
    if (coupon >= price) return 0n;
    const rest = price - coupon;
    return rest;
  }
  /** @requires price >= 0n && coupon >= 0n
   * @ensures 0n <= result && result <= price
   * @ensures implies(coupon < price, result + coupon === price)
   * @ensures implies(coupon >= price, result === 0n) */
  export function strong(price: bigint, coupon: bigint): bigint {
    return coupon >= price ? 0n : price - coupon;
  }
  /** @requires price >= 0n */
  export function charge(price: bigint): bigint { return price; }
  /** @ensures true */
  export function literal(price: bigint): bigint { return price; }
  /** @ensures result.length === 2 */
  export function pair(price: bigint): bigint[] { return [price, price]; }
  /** @requires price >= 0n
   * @ensures result === price */
  export function checked(price: bigint): bigint {
    if (price > 100n) throw new Error('Too much');
    return price;
  }`;

test('says whether a contract determines the result', async () => {
  const { strength, diagnostics } = await reviewContracts([fixture('discounts.ts', discounts)]);
  expect(diagnostics).toEqual([]);
  expect(strength.map(({ name, status, restated }) => [name, status, restated])).toEqual([
    ['discount', 'loose', false],
    ['restated', 'exact', true],
    ['strong', 'exact', false],
    ['charge', 'none', false],
    ['literal', 'none', false],
    ['pair', 'unsupported', false],
    ['checked', 'exact', true],
  ]);
  const { input, results } = strength[0]!.witness!;
  expect(Object.keys(input)).toEqual(['price', 'coupon']);
  expect(new Set(results).size).toBe(2);
  for (const result of results) expect(BigInt(result)).toBeGreaterThanOrEqual(0n);
});

test('a contract that leaves out the inputs outside a range is loose', async () => {
  const clamp = (name: string, ...ensures: string[]) => `
    /**
     * @param {number} x
     * @param {number} low
     * @param {number} high
     * @returns {number}
     * @requires low <= high && !Number.isNaN(x)
     ${ensures.map((e) => '* @ensures ' + e).join('\n     ')}
     */
    export function ${name}(x, low, high) { return Math.min(high, Math.max(low, x)); }`;
  const file = fixture(
    'clamps.js',
    clamp('loose', 'low <= result && result <= high', 'implies(low <= x && x <= high, result === x)') +
      clamp(
        'exact',
        'implies(low <= x && x <= high, result === x)',
        'implies(x < low, result === low)',
        'implies(x > high, result === high)',
      ),
  );
  const { strength } = await reviewContracts([file], { isolated: true });
  expect(strength.map(({ status }) => status)).toEqual(['loose', 'exact']);
  const { input, results } = strength[0]!.witness!;
  const [x, low, high] = [input.x, input.low, input.high].map(Number) as [number, number, number];
  expect(x < low || x > high).toBe(true);
  for (const result of results.map(Number)) expect(low <= result && result <= high).toBe(true);
});

test('leaves out results for which a clause has no value', async () => {
  // `result * perPage` is no safe integer for some results, and `xs[result]` needs an index.
  const file = fixture(
    'defined.ts',
    `import type { int } from '@verifyscript/core';
    /** @requires 0 <= items && items <= 1000000 && 1 <= perPage && perPage <= 100
     * @ensures result * perPage >= items
     * @ensures result === 0 || (result - 1) * perPage < items */
    export function pageCount(items: int, perPage: int): int { return Math.ceil(items / perPage); }
    /** @requires xs.length > 0
     * @ensures xs[result] === xs[0] */
    export function some(xs: readonly bigint[]): int { return 0; }`,
  );
  const { strength, diagnostics } = await reviewContracts([file]);
  expect(diagnostics).toEqual([]);
  expect(strength.map(({ status }) => status)).toEqual(['exact', 'loose']);
});

test('two NaNs and two zeros are the same result', async () => {
  const file = fixture(
    'same.ts',
    `/** @ensures result === x || (Number.isNaN(x) && Number.isNaN(result)) */
    export function same(x: number): number { return x; }
    /** @ensures result === x || Number.isNaN(x) */
    export function anyForNaN(x: number): number { return x; }`,
  );
  const { strength } = await reviewContracts([file]);
  expect(strength.map(({ status }) => status)).toEqual(['exact', 'loose']);
  expect(strength[1]!.witness!.input).toEqual({ x: 'NaN' });
});

test('finds a copied formula by its meaning and not by a similar shape', async () => {
  const file = fixture(
    'copies.ts',
    `/** @requires 0n <= a && 1n <= b
     * @ensures copied: 0n <= result && a / b + 1n === result */
    export function pages(a: bigint, b: bigint): bigint { const q = a / b; return q + 1n; }
    /** @requires 0n <= a && 0n <= b
     * @ensures result === b + a */
    export function sum(a: bigint, b: bigint): bigint { return a + b; }
    /** @requires xs.length > 0
     * @ensures result === xs.every((x) => x > 0n) */
    export function positive(xs: readonly bigint[]): boolean { return xs.every((value) => value > 0n); }`,
  );
  const { strength } = await reviewContracts([file]);
  expect(strength.map(({ name, status, restated }) => [name, status, restated])).toEqual([
    ['pages', 'exact', true],
    ['sum', 'exact', false],
    ['positive', 'exact', true],
  ]);
});

test('tries small changes only for contracts that are not exact', async () => {
  const { strength, review } = await reviewContracts([fixture('changes.ts', discounts)], {}, { changes: true });
  expect(strength.flatMap(({ name, changes }) => (changes ? [name] : []))).toEqual(['discount']);
  const changes = review.filter((item) => item.line);
  const shown = changes.map(({ replacement, line, status }) => [line, replacement, status]);
  expect(shown).toContainEqual([6, 'price - coupon → price + coupon', 'allowed']);
  expect(shown).toContainEqual([5, 'coupon >= price ? 0n : price - coupon → price - coupon', 'rejected']);
  // Both branches give zero for equal inputs.
  expect(shown).toContainEqual([5, 'coupon >= price → coupon > price', 'equivalent']);
  const { rejected, allowed, equivalent, inconclusive } = strength[0]!.changes!;
  expect(rejected + allowed + equivalent + inconclusive).toBe(changes.length);
  expect(allowed).toBe(changes.filter((item) => item.status === 'allowed').length);
});

test('a limit of the solver never makes a contract exact', async () => {
  const loc = { file: 'test.ts', line: 1, column: 1 };
  const expr = { kind: 'literal', value: true, loc } as const;
  const fn = { loc, name: 'a', params: [], sort: 'boolean' as const, body: [], requires: [] };
  const summary = { ...loc, name: 'a', preconditions: 0, postconditions: 1, trivialPostconditions: 0 };
  const status = async (failure: object | undefined) => {
    const check = async () => failure && { ...loc, message: 'failed', ...failure };
    const { strength } = await contractStrength(
      { ...fn, ensures: [{ result: 'r', expr }] },
      summary as unknown as ContractSummary,
      true,
      check,
    );
    return strength.status;
  };
  expect(await status(undefined)).toBe('exact');
  expect(await status({ kind: 'postcondition' })).toBe('inconclusive');
  expect(await status({ kind: 'other', counterexample: {} })).toBe('inconclusive');
  expect(await status({})).toBe('unsupported');
});

test('measures the functions that verified beside one that failed', async () => {
  const file = fixture(
    'mixed.ts',
    `/** @ensures result === x */ export function good(x: bigint): bigint { return x; }
    /** @ensures result === x */ export function bad(x: bigint): bigint { return x + 1n; }`,
  );
  expect(await reviewContracts([file])).toMatchObject({
    verified: ['good'],
    diagnostics: [{ message: 'Postcondition failed' }],
    review: [],
    strength: [{ name: 'good', status: 'exact' }],
  });
});

test('reviews static methods with their public names and leaves instance methods out', async () => {
  const file = fixture(
    'convert.ts',
    `
    export class Convert {
      /** @ensures result === value */
      static identity(value: string): string { return value; }
      /** @ensures result.length >= 0 */
      static any(value: string): string { return value; }
      /** @ensures result === value */
      instance(value: string): string { return value; }
    }`,
  );
  const { diagnostics, strength, review } = await reviewContracts([file]);
  expect(diagnostics).toEqual([]);
  expect(strength).toMatchObject([
    { file, name: 'Convert.identity', status: 'exact', restated: true },
    { file, name: 'Convert.any', status: 'loose', restated: false },
    { file, name: 'Convert.instance', status: 'unsupported' },
  ]);
  expect(review).toContainEqual(expect.objectContaining({ file, name: 'Convert.any', status: 'allowed' }));
});

test('compares all record fields together and distinguishes missing objects', async () => {
  const file = fixture(
    'records.ts',
    `
    /** @ensures result.x === x */
    export function pair(x: bigint): { x: bigint; y: string } { return {x, y: 'a'}; }
    /** @ensures result.a.b === x */
    export function nested(x: bigint): {a:{b:bigint}} {return {a:{b:x}};}
    /** @ensures result !== null && result.x === x */
    export function maybe(x: bigint): { x: bigint } | null { return {x}; }
    /** @ensures result === null */
    export function missing(x: bigint): { x: bigint } | null { return null; }
    /** @ensures result === null || result.x === x */
    export function either(x: bigint): { x: bigint } | null { return {x}; }
    /** @ensures result.x === result.y */
    export function same(x: bigint): { x: bigint; y: bigint } {return {x,y:x};}
  `,
  );
  const { strength, diagnostics, review } = await reviewContracts([file], {}, { changes: true });
  expect(diagnostics).toEqual([]);
  expect(review).toEqual([]);
  expect(strength.map(({ name, status, restated }) => [name, status, restated])).toEqual([
    ['pair', 'loose', false],
    ['nested', 'exact', true],
    ['maybe', 'exact', false],
    ['missing', 'exact', false],
    ['either', 'loose', false],
    ['same', 'loose', false],
  ]);
  const { input, results } = strength[0]!.witness!;
  expect(Object.keys(input)).toEqual(['x']);
  expect(new Set(results).size).toBe(2);
  for (const value of results) expect(value).toContain('x: ' + input.x + ', y: ');
  expect(strength[4]!.witness!.results).toContain('null');
});

test('reviews only normal returns for a throwing function and skips all replacements', async () => {
  const file = fixture(
    'throws.ts',
    `
    /** @ensures result >= 0n */
    export function nonnegative(x: bigint): bigint { if (x < 0n) throw new Error(); return x + 1n; }
  `,
  );
  expect(await reviewContracts([file], {}, { changes: true })).toMatchObject({
    diagnostics: [],
    mayThrow: ['nonnegative'],
    strength: [{ status: 'loose' }],
    review: [],
  });
});

test('tuple witnesses show distinct results and leave only source parameters in the input', async () => {
  const file = fixture(
    'tuples.ts',
    `
    /** @ensures result[0] === x[0] */
    export function tuple(x: readonly [bigint,bigint]): readonly [bigint,bigint] {return [x[0],x[1]];}
    /** @ensures result[0] === x */
    export function scalar(x: bigint): readonly [bigint,bigint] {return [x,x];}
  `,
  );
  const { diagnostics, strength } = await reviewContracts([file]);
  expect(diagnostics).toEqual([]);
  expect(strength.map(({ status }) => status)).toEqual(['loose', 'loose']);
  for (const { name, witness } of strength) {
    const { input, results } = witness!;
    const names = name === 'tuple' ? ['x[0]', 'x[1]'] : ['x'];
    expect(Object.keys(input)).toEqual(names);
    expect(new Set(results).size).toBe(2);
    for (const value of results) {
      expect(value.startsWith('[' + input[names[0]!] + ', ')).toBe(true);
      expect(value).not.toContain('undefined');
    }
  }
});

test('a guard ending in throw can still return a different expression on one path', async () => {
  const file = fixture(
    'early.ts',
    `
    /** @ensures result === x */
    export function branch(x:bigint,yes:boolean):bigint {
      if(x===0n){ if(yes)return 0n; throw new Error(); }
      return x;
    }
    /** @ensures result === x */
    export function other(x:bigint,yes:boolean):bigint {
      if(x!==0n)return x;
      else { if(yes)return 0n; throw new Error(); }
    }
  `,
  );
  expect(await reviewContracts([file])).toMatchObject({
    diagnostics: [],
    strength: [
      { name: 'branch', status: 'exact', restated: false },
      { name: 'other', status: 'exact', restated: false },
    ],
  });
});
