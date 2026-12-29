import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { init, type Bool, type Expr, type FP } from 'z3-solver';
import * as fp from '../packages/core/src/float64.js';
import { LoopLimits } from '../packages/core/src/loop-limits.js';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-loop-limits-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let count = 0;
async function check(requires: string, ensures: string, head: string, body: string) {
  const file = join(dir, `case${count++}.ts`);
  const code = `import type { int } from '@verifyscript/core';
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
  ['the last pass', 'n < 1000', n, last('i < n'), 'result === 0 || result - 1 < n', 'result - 1 < n'],
  ['a literal test first', 'true', n, last('i < 5 && i < n'), 'result === 0 || n > 0', 'result === 0 || n > 1'],
  ['!== and a literal', 'true', n, last('i !== n && i < 9'), 'n !== 0 || result === 0', 'n !== 0 || result === 9'],
  ['a negated limit', 'true', n, last('i < -n && i < 5'), 'result === 0 || n < 0', 'result === 0 || n <= -1'],
  [
    'a size',
    'true',
    n,
    last('i < Math.abs(n) && i < 5'),
    `result >= Math.abs(n) || result === 5 || ${isNan}`,
    'result === 0 || n > 0',
  ],
  [
    'a quotient',
    'true',
    n,
    last('i < 1 / n && i < 5'),
    'result === 0 || n > 0 || Object.is(n, 0)',
    'n !== 0 || result === 5',
  ],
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
  ['a smaller limit', 'true', n, last('i < Math.min(n, 100)'), 'result <= 100', 'result < 100'],
  ['a larger limit', 'n < 100', n, last('i < Math.max(n, 3)'), `result >= n || ${isNan}`, 'result === 3 || n > 4'],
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
  expect(found).toEqual([
    expect.stringMatching(/^(?:Inconclusive solver result for unproved postcondition|Postcondition failed)/),
  ]);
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

test.each([
  ['true', 'n'],
  ['n > 0', 'n'],
  ['Number.isInteger(n)', 'n'],
  ['n <= 9007199254740992', 'n'],
  ['true', 'n / 2'],
  ['true', 'Math.max(n, 0)'],
])('a loop that may not end: %s, %s', async (requires, limit) => {
  const { verified, diagnostics } = await check(requires, 'true', n, counted(`i < ${limit}`));
  expect(verified).toEqual([]);
  expect(diagnostics).toEqual([
    expect.objectContaining({
      message: 'Unsafe integer arithmetic',
      hint: expect.stringContaining('the loop may not end'),
      counterexample: expect.objectContaining({ n: expect.stringMatching(/^(?:9007199254740992|Infinity|\d+)$/) }),
    }),
  ]);
});

test('a loop up to the end of the safe range', async () => {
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

// `const i: int = x` can throw, and the tests before it are true for a fraction too. The integer of `i` says nothing
// about `x` there.
const between = (rest: string) => `let r: int = 0; if (x > n && x < m) { const i: int = x; r = 1; ${rest} } return r;`;
const twice = 'if (i > n && i < m) r = 2;';
const loops = 'let j = 0; while (j < n) j++; let k = 0; while (k < m) k++;';
const upTo = (limit: string, bound: string) => `let k = 0; while (k < ${limit} && k < ${bound}) k++;`;
const xnm = '(x: number, n: number, m: number): int';
const zeroOne = 'n >= 0 && n <= 0 && m >= 1 && m <= 1';
const wholeUpTo = 'Number.isInteger(n) && n >= 0 && n <= 1000';
test.each<[string, string, string, string]>([
  ['two limits', zeroOne, xnm, `${loops} ${between(twice)}`],
  [
    'a sum',
    wholeUpTo,
    '(x: number, n: number): int',
    `const m = n + 1; let k = 0; while (k < m) k++; ${between(twice)}`,
  ],
  [
    'one test',
    wholeUpTo,
    '(x: number, n: number): int',
    `const m = n + 1; let k = 0; while (k < m) k++; ${between('')}`,
  ],
  ['no loop', zeroOne, xnm, between(twice)],
  [
    'loops with an invariant',
    zeroOne,
    xnm,
    `let j = 0;
    /** @invariant 0 <= j && j <= 1
     * @decreases 1 - j */
    while (j < n) j++;
    ${between(twice)}`,
  ],
  [
    'Math.ceil',
    zeroOne,
    xnm,
    `const c = Math.ceil(x); ${upTo('c', 'm')} let r: int = 0;
    if (c >= m && x < m) { const i: int = x; const f: number = i; r = i < m && Math.ceil(f) >= m ? 2 : 1; } return r;`,
  ],
  ...['Math.max(@, n)', 'Math.min(@, 9)', '@ + 3'].map((of): [string, string, string, string] => [
    of.replace('@', 'x'),
    zeroOne,
    xnm,
    `const c = ${of.replace('@', 'x')}; ${upTo('c', '9')} let r: int = 0;
    if (c > 5 && c < 6) { const i: int = x; const f: number = i; r = ${of.replace('@', 'f')} > 5 ? 2 : 1; } return r;`,
  ]),
])('a conversion that can throw: %s', async (_, requires, head, body) => {
  expect(await messages(requires, 'result === 0', head, body)).toEqual([
    expect.stringMatching(/^Conversion to int requires a safe integer/),
  ]);
});

test('a conversion of a whole number', async () => {
  const body = `const m = n + 1; let k = 0; while (k < m) k++;
  let r: int = 0; if (Number.isSafeInteger(x) && x > n && x < m) { const i: int = x; ${twice} } return r;`;
  const requires = 'Number.isInteger(n) && n >= 0 && n <= 1000';
  expect((await check(requires, 'result === 0', '(x: number, n: number): int', body)).verified).toEqual(['f']);
});

// A wrong fact about a limit would prove wrong claims, so try each one in models where rounding changes something. The
// code can be on a path that such a model does not take, so the facts have to be right without any check of the code.
test('the integer form of a limit is right in every model', async () => {
  const { Context } = await init();
  const ctx = Context('main');
  const sort = ctx.Float.sort64();
  const x = ctx.Float.const('x', sort);
  const k = ctx.Int.const('k');
  const sign = ctx.Bool.const('sign');
  const float = (value: number) => fp.floating(ctx.Float.val(value, sort));
  // After `const i: int = x`, the integer of `i` is only a part of `x`.
  const part: fp.FloatTerm = { ...fp.floating(x), integer: { sort: 'number', z: ctx.ToInt(x.toReal()), original: x } };
  const made = (negativeZero?: Bool): fp.FloatTerm => ({
    ...fp.floating(fp.promote(k, negativeZero)),
    integer: { sort: 'number', z: k, negativeZero },
  });
  const inputs = [part, made(), made(sign)];
  const operations: [string, number?][] = [
    ...['floor', 'ceil', 'trunc', 'round', 'abs', 'sign'].map((op): [string] => [op]),
    ...[2.5, -3, Infinity, NaN].flatMap((y): [string, number][] => [
      ['min', y],
      ['max', y],
    ]),
    ...[1, -1, 3, 0.5, 2 ** 52, Number.MAX_SAFE_INTEGER, Infinity].flatMap((y): [string, number][] => [
      ['+', y],
      ['-', y],
    ]),
    ...[0, 0.1, 0.5, 1 - 2 ** -53, 2, -1].map((y): [string, number] => ['*', y]),
    ...[0.5, 1.5, 2, 1e308, Infinity].map((y): [string, number] => ['/', y]),
  ];
  const near = [-1, -0.5, 0, 0.5, 1];
  const values = [
    ...[0, 2, 2 ** 52, 2 ** 53].flatMap((v) => near.flatMap((d) => [v + d, -v - d])),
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
  const big = 2n ** 53n;
  const integers = [0n, 1n, -1n, 2n, big - 1n, 1n - big, big, -big, big + 1n, 2n * big, 5n * big + 3n];
  const wrong: string[] = [];
  let decided = 0;
  for (const input of inputs)
    for (const [op, by] of operations) {
      const args = by === undefined ? [input] : [input, float(by)];
      const limits = new LoopLimits(ctx);
      const sum = by !== undefined && fp.arithmetic(ctx, op, args[0]!, args[1]!)?.z;
      const zs = args.map((arg) => arg.z);
      const z = fp.floating(sum || fp.math(ctx, op, zs)!);
      // The same operation on the same value, for which the code knows no integer.
      limits.from(op, z.z, args);
      limits.from(op, z.z, zs.map(fp.floating));
      for (const other of [input, z, float(2.5)])
        for (const compare of ['<', '<=', '>', '>=', '===', '!=='])
          limits.comparison(compare, z, other, fp.compare(compare, z.z, other.z)!, true);
      for (const method of ['isInteger', 'isSafeInteger'] as const)
        for (const value of [z, input]) {
          limits.whole(method, value.z, fp.classify(method, value));
          limits.whole(method, value.z, fp.classify(method, fp.floating(value.z)));
        }
      const used = limits.used();
      const tests = used.flatMap((limit) => limit.tests);
      expect(tests.length).toBeGreaterThan(10);
      const right = ctx.And(
        ...used.map(({ facts }) => facts),
        ...tests.map((t) => t.decided.implies(t.test.eq(t.form))),
      );
      const model = input.z.eqIdentity(x) ? values.map((value): [Expr, Expr][] => [[x, float(value).z]]) : [];
      const whole = integers.flatMap((value) =>
        (input === inputs[2] ? [true, false] : [true]).map((minus): [Expr, Expr][] => [
          [k, ctx.Int.val(value)],
          [sign, ctx.Bool.val(minus)],
        ]),
      );
      for (const given of model.length ? model : whole) {
        const floors: [Expr, Expr][] = [];
        for (const limit of used) {
          const value = fp.constant((await ctx.simplify(ctx.substitute(limit.x, ...given))) as FP)!;
          const floor = Math.min(Math.max(Math.floor(value), -(2 ** 53)), 2 ** 53);
          if (fp.constant(limit.x) !== undefined) continue;
          floors.push(
            [limit.floor, ctx.Int.val(BigInt(Number.isNaN(value) ? 0 : floor))],
            [limit.fraction, ctx.Bool.val(Number.isFinite(value) && !Number.isInteger(value))],
            [limit.nan, ctx.Bool.val(Number.isNaN(value))],
          );
        }
        const result = await ctx.simplify(ctx.substitute(right, ...floors, ...given) as Bool);
        if (!ctx.isTrue(result)) wrong.push(`${op} ${by} at ${given.map(([, v]) => v.sexpr()).join()}`);
        else decided++;
      }
    }
  expect(wrong).toEqual([]);
  expect(decided).toBeGreaterThan(1000);
}, 120_000);
