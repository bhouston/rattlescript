import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { init, type Bool, type Expr } from 'z3-solver';
import * as fp from '../packages/core/src/float64.js';
import { LoopLimits } from '../packages/core/src/loop-limits.js';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'rattlescript-loop-limits-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let count = 0;
async function check(requires: string, ensures: string, head: string, body: string) {
  const file = join(dir, `case${count++}.ts`);
  const code = `import type { int } from '@rattlescript/core';
/**
 * @requires ${requires}
 * @ensures ${ensures}
 */
export function f${head} { ${body} }`;
  writeFileSync(file, code);
  return verify([file]);
}
const messages = async (...args: Parameters<typeof check>) =>
  (await check(...args)).diagnostics.map(({ message }) => message);

const counted = (guard: string, start = 'let i = 0', step = 'i++') =>
  `let c = 0; for (${start}; ${guard}; ${step}) c++; return c;`;
const last = (guard: string, start = 'let i = 0', step = 'i++') => `${start}; while (${guard}) { ${step}; } return i;`;
const n = '(n: number): number';
const isNan = 'n !== n';

// Each row has a contract that holds and one that does not. The wrong ones hold for a whole limit, or for one that is
// not NaN, or for a limit that is not below the start.
test.each([
  ['a count', 'n < 1000', n, counted('i < n'), 'result >= 0', 'result > 0'],
  ['a whole limit', 'Number.isInteger(n) && 0 <= n && n < 1000', n, counted('i < n'), 'result === n', 'result < n'],
  ['a fraction', 'n < 1000 && n >= 0', n, counted('i < n'), 'result >= n', 'result === n'],
  ['a limit that can be NaN', 'n < 1000 || n !== n', n, last('i < n'), `result >= n || ${isNan}`, 'result >= n'],
  ['a limit below the start', 'n < 0', n, last('i < n'), 'result === 0', 'result === n'],
  ['<=', 'n < 1000', n, last('i <= n'), 'result > n', 'result >= n + 1'],
  ['a limit on the left', 'n < 1000', n, last('n > i'), 'result >= n', 'result === n'],
  ['a step of 2', 'n < 1000 && n > 0', n, last('i < n', 'let i = 0', 'i += 2'), 'result >= n', 'result === n'],
  ['a start at 1', 'n < 1000', n, last('i <= n', 'let i = 1'), 'result >= 1', 'result > 1'],
  [
    'a counter that goes down',
    'n > -1000',
    n,
    last('i > n', 'let i = 10', 'i--'),
    `result <= n || ${isNan}`,
    'result === n || n >= 10',
  ],
  ['a literal fraction', 'true', n, last('i < 2.5'), 'result === 3', 'result === 2'],
  ['a limit that is not finite', 'n === -Infinity || n !== n', n, counted('i < n'), 'result === 0', 'result > 0'],
  ['a check in the code', 'true', n, `if (!(n < 1000)) return 0; ${counted('i < n')}`, 'result >= 0', 'result > 0'],
  ['two tests', 'true', n, last('i < n && i < 10'), 'result <= 10', 'result < 10'],
  [
    'a rounded sum',
    'n < 1000',
    n,
    'let s = 0; for (let i = 0; i < n; i++) s += i; return s;',
    'result >= 0',
    'result > 0',
  ],
  ['a half', 'n < 1000', n, last('i < n / 2'), 'result >= 0', 'result <= n'],
  [
    'a rounded limit',
    'n < 1000',
    n,
    `const m = Math.floor(n / 2); ${last('i < m')}`,
    'result >= 0',
    'result === m'.replace('m', 'n / 2'),
  ],
  ['a minimum', 'true', n, `const m = Math.min(Math.ceil(n), 100); ${last('i < m')}`, 'result <= 100', 'result < 100'],
  ['a maximum', 'n < 100', n, `const m = Math.max(n - 1, 0); ${last('i < m')}`, 'result >= 0', 'result === 0'],
  [
    'a length',
    'true',
    '(xs: readonly number[]): number',
    last('i < xs.length - 1'),
    'result === 0 || result === xs.length - 1',
    'result === xs.length - 1',
  ],
  ['half of an integer', '0 < k && k < 100', '(k: int): int', last('i < k / 2'), 'result >= 1', 'result === 1'],
  [
    'an element',
    'xs.length > 1 && xs[0]! < 10',
    '(xs: readonly number[]): number',
    `const m = xs[0]!; ${last('i < m')}`,
    'result <= 10',
    'xs.every((x) => x < 10)',
  ],
  ['a fraction or not', '0 < n && n < 10', n, last('i < n'), 'Number.isInteger(n) || result > n', 'result > n'],
  [
    'a product',
    'n < 100n',
    '(n: bigint): bigint',
    last('i < 2n * n', 'let i = 0n'),
    'result >= 2n * n',
    'result === 2n * n',
  ],
])('%s', async (_, requires, head, body, right, wrong) => {
  expect((await check(requires, right, head, body)).verified).toEqual(['f']);
  const found = await messages(requires, wrong, head, body);
  expect(found).toEqual([expect.stringMatching(/^(?:Inconclusive solver result for )?Postcondition failed/)]);
});

test.each([
  ['int', '', '2'],
  ['bigint', 'n', '2n'],
])('two counters of type %s', async (type, suffix, two) => {
  const head = `(a: ${type}, b: ${type}): ${type}`;
  const body = `let x = a; let y = b; while (x < y) { x++; y--; } return x - y;`;
  const requires = `-100${suffix} < a && a <= b && b < 100${suffix}`;
  expect((await check(requires, `0${suffix} <= result && result < ${two}`, head, body)).verified).toEqual(['f']);
  // They meet or pass each other.
  expect(await messages(requires, `result === 0${suffix}`, head, body)).toEqual([
    expect.stringMatching(/^Postcondition failed/),
  ]);
});

test('a loop that may not end', async () => {
  for (const [requires, limit] of [
    ['true', 'n'],
    ['n > 0', 'n'],
    ['Number.isInteger(n)', 'n'],
    ['n <= 9007199254740992', 'n'],
    ['true', 'n / 2'],
    ['true', 'Math.max(n, 0)'],
  ] as const) {
    const { verified, diagnostics } = await check(requires, 'true', n, counted(`i < ${limit}`));
    expect(verified).toEqual([]);
    expect(diagnostics).toEqual([
      expect.objectContaining({
        message: 'Unsafe integer arithmetic',
        hint: expect.stringContaining('the loop may not end'),
        counterexample: expect.objectContaining({ n: expect.stringMatching(/^(?:9007199254740992|Infinity|\d+)$/) }),
      }),
    ]);
  }
  expect((await check('n <= Number.MAX_SAFE_INTEGER', 'true', n, counted('i < n'))).verified).toEqual(['f']);
  // The last step leaves the safe range.
  expect((await check('n <= Number.MAX_SAFE_INTEGER', 'true', n, counted('i <= n'))).verified).toEqual([]);
});

test('a limit that the solver cannot bound gets no counterexample', async () => {
  const body = `const m = xs[0]!; ${last('i < m')}`;
  const { diagnostics } = await check(
    'xs.length > 0 && xs.every((x) => x < 10)',
    'true',
    '(xs: readonly number[]): number',
    body,
  );
  expect(diagnostics).toEqual([
    expect.objectContaining({ message: expect.stringMatching(/^Inconclusive .* Unsafe integer arithmetic/) }),
  ]);
  expect(diagnostics[0]).not.toHaveProperty('counterexample');
});

test('a limit or a counter that the body changes otherwise is not one', async () => {
  for (const body of [
    'let m = n; let i = 0; while (i < m) { i++; m += 0.5; } return i;',
    'let i = 0; while (i < n) { if (n > 5) i++; } return i;',
    'let i = 0; while (i < n) { i++; i--; } return i;',
    'let i = 0; while (i > n) { i++; } return i;',
    'let i = n; while (i > 0) { i--; } return i;',
    'let i = 0; while (i < n) { i += 0.5; } return i;',
  ])
    expect((await check('n < 1000', 'true', n, body)).verified).toEqual([]);
});

// A wrong fact about a limit would prove wrong claims, so try each one with the values where rounding changes something.
test('the integer form of a limit is exact', async () => {
  const { Context } = await init();
  const ctx = Context('main');
  const sort = ctx.Float.sort64();
  const x = ctx.Float.const('x', sort);
  const float = (value: number) => ctx.Float.val(value, sort);
  const sum = (by: number) => (value: number) => value + by;
  const operations: [string, number | undefined, (x: number) => number][] = [
    ...(['floor', 'ceil', 'trunc', 'round'] as const).map((op): [string, undefined, (x: number) => number] => [
      op,
      undefined,
      (value) => Math[op](value),
    ]),
    ...[2.5, -3, Infinity, NaN].flatMap((y): [string, number, (x: number) => number][] => [
      ['min', y, (value) => Math.min(value, y)],
      ['max', y, (value) => Math.max(value, y)],
    ]),
    ...[1, -1, 3, 2 ** 52, Number.MAX_SAFE_INTEGER].flatMap((y): [string, number, (x: number) => number][] => [
      ['+', y, sum(y)],
      ['-', y, sum(-y)],
    ]),
    ...[0, 0.1, 0.5, 1 - 2 ** -53].map((y): [string, number, (x: number) => number] => ['*', y, (value) => value * y]),
    ...[1.5, 2, 1e308].map((y): [string, number, (x: number) => number] => ['/', y, (value) => value / y]),
  ];
  const near = (value: number) => [value - 1, value - 0.5, value - 0.25, value, value + 0.25, value + 0.5, value + 1];
  const values = [
    ...[0, 2, 1e6, 2 ** 51, 2 ** 52, 2 ** 53, 2 ** 53 + 4].flatMap((value) => [...near(value), ...near(-value)]),
    -0,
    5e-324,
    -5e-324,
    0.1,
    1 - 2 ** -53,
    1e300,
    -1e300,
    Infinity,
    -Infinity,
    NaN,
  ];
  const integers = [0, 1, -1, 2, 2 ** 51, 2 ** 52, Number.MAX_SAFE_INTEGER, -Number.MAX_SAFE_INTEGER];
  const wrong: string[] = [];
  for (const [op, by, calculate] of operations) {
    const args = by === undefined ? [fp.floating(x)] : [fp.floating(x), fp.floating(float(by))];
    const limits = new LoopLimits(ctx);
    const y = by !== undefined && fp.arithmetic(ctx, op, args[0]!, args[1]!)?.z;
    const z =
      y ||
      fp.math(
        ctx,
        op,
        args.map((arg) => arg.z),
      )!;
    limits.from(op, z, args);
    const compared = ['<', '<=', '>', '>=', '===', '!=='].flatMap((test) =>
      integers.map((n) => {
        const holds = fp.compare(test, float(n), z)!;
        limits.comparison(test, ctx.Int.val(n), z, holds, true);
        return holds;
      }),
    );
    limits.whole(fp.floating(z), fp.classify('isInteger', fp.floating(z)));
    const used = limits.used();
    expect(used.some((limit) => limit.x.eqIdentity(x))).toBe(true);
    expect(used.flatMap(({ tests }) => tests).length).toBeGreaterThan(compared.length);
    const all = ctx.And(...used.flatMap(({ facts, tests }) => [facts, ...tests.map(([a, b]) => a.eq(b))]));
    for (const value of values) {
      const given = used.flatMap(({ x: term, floor, fraction, nan }): [Expr, Expr][] => {
        if (fp.constant(term) !== undefined) return [];
        const real = term.eqIdentity(x) ? value : calculate(value);
        const whole = Math.min(Math.max(Math.floor(real), -(2 ** 53)), 2 ** 53);
        return [
          [floor, ctx.Int.val(BigInt(Number.isNaN(real) ? 0 : whole))],
          [fraction, ctx.Bool.val(Number.isFinite(real) && !Number.isInteger(real))],
          [nan, ctx.Bool.val(Number.isNaN(real))],
        ];
      });
      const result = await ctx.simplify(ctx.substitute(all, ...given, [x, float(value)]) as Bool);
      if (!ctx.isTrue(result)) wrong.push(`${op} ${by} at ${value}: ${result.sexpr().slice(0, 200)}`);
    }
  }
  expect(wrong).toEqual([]);
});
