import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { compile, verify } from '../packages/core/src/verify.js';

const directory = mkdtempSync(join(tmpdir(), 'verifyscript-remainder-regressions-'));
afterAll(() => rmSync(directory, { force: true, recursive: true }));
let id = 0;
function source(text: string) {
  const file = join(directory, `input${++id}.js`);
  writeFileSync(file, text);
  return file;
}
const literal = (x: number) => (Object.is(x, -0) ? '-0' : String(x));

test('integer remainder agrees with JavaScript at sign and safe-integer boundaries', async () => {
  const pairs = [
    [0, 3],
    [-0, 3],
    [-0, -3],
    [6, -3],
    [-6, -3],
    [7, -3],
    [-7, 3],
    [Number.MAX_SAFE_INTEGER, 2],
    [-Number.MAX_SAFE_INTEGER, 2],
    [Number.MAX_SAFE_INTEGER, -Number.MAX_SAFE_INTEGER],
  ];
  const file = source(
    pairs
      .map(([a, b], i) => {
        const result = a! % b!;
        return `/** @param {int} a
 * @param {int} b
 * @requires Object.is(a, ${literal(a!)}) && Object.is(b, ${literal(b!)})
 * @ensures Object.is(result, ${literal(result)})
 */
export function case${i}(a, b) { return a % b; }`;
      })
      .join('\n'),
  );
  const report = await verify([file], { numericMode: 'mixed' });
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toHaveLength(pairs.length);
}, 30000);

test('checks the divisor only on paths that evaluate the remainder', async () => {
  const file = source(`
/** @param {int} a
 * @param {int} b
 */
export function guarded(a, b) { return b === 0 ? 0 : a % b; }
/** @param {int} a
 * @param {int} b
 */
export function unguarded(a, b) { return a % b; }
`);
  const report = await verify([file], { numericMode: 'mixed' });
  expect(report.verified).toEqual(['guarded']);
  expect(report.diagnostics).toContainEqual(expect.objectContaining({ message: 'Division by zero' }));
});

test('checks variable remainder obligations in pack preconditions and postconditions', async () => {
  const pack = join(directory, 'meter.d.ts');
  writeFileSync(
    pack,
    `interface Meter {
  /** @requires b !== 0 && a % b === 0
   * @ensures result % b === 0
   */
  sample(a: int, b: int): int;
  /** @requires a % b === 0 */
  unsafe(a: int, b: int): int;
}`,
  );
  const file = source(`
/** @param {Meter} m
 * @returns {int}
 * @ensures result % 3 === 0
 */
export function good(m) { return m.sample(6, 3); }
/** @param {Meter} m
 * @returns {int}
 */
export function bad(m) { return m.sample(7, 3); }
/** @param {Meter} m
 * @param {int} a
 * @returns {int}
 */
export function zero(m, a) { return m.unsafe(a, 0); }
`);
  const report = await verify([file, pack], { numericMode: 'mixed' });
  expect(report.verified, JSON.stringify(report.diagnostics)).toEqual(['good']);
  expect(report.diagnostics.map((d) => d.message)).toEqual([
    'Precondition failed calling Meter.sample',
    'Division by zero',
  ]);
}, 30000);

const MAX = Number.MAX_SAFE_INTEGER;
const doubles = [0, 5e-324, 2 ** -1022, 0.1, 0.5, 1 - 2 ** -53, 1, 1 + 2 ** -52, 1.5, 2.25, 1e6 + 0.1, 2 ** 51 + 0.5]
  .concat([2 ** 52 - 0.5, 2 ** 52, 2 ** 52 + 1, MAX, 2 ** 53, 1e300, Number.MAX_VALUE, Infinity, NaN])
  .flatMap((x) => [x, -x]);

test.each(['mixed', 'float64'] as const)(
  'x %% 1 agrees with JavaScript in %s mode',
  async (numericMode) => {
    const file = source(
      doubles
        .map(
          (x, i) => `/** @param {float64} x
 * @requires Object.is(x, ${literal(x)})
 * @ensures Object.is(result, ${literal(x % 1)})
 */
export function value${i}(x) { return x % 1; }
/** @param {float64} x
 * @requires Object.is(x, ${literal(x)})
 * @ensures result === ${x % 1 === 0}
 */
export function whole${i}(x) { return x % 1 === 0; }`,
        )
        .join('\n'),
    );
    const report = await verify([file], { numericMode });
    expect(report.diagnostics).toEqual([]);
    expect(report.verified).toHaveLength(2 * doubles.length);
  },
  60000,
);

const remainder = (returned: string, ensures: string, requires = 'true', type = 'number') =>
  `/** @param {${type}} x
 * @requires ${requires}
 * @ensures ${ensures}
 */
export function f(x) { return ${returned}; }`;

test.each([
  ['x % 1 === 0', 'result === Number.isInteger(x)'],
  ['0 == x % 1.0', 'result === Number.isInteger(x)'],
  ['x % (1) !== -0', 'result === !Number.isInteger(x)'],
  ['0 != x % 1', 'result === !Number.isInteger(x)'],
  ['Number.isInteger(x)', 'result === (x % 1 === 0)'],
  ['x % 1 === 0', 'result === Number.isInteger(x)', 'true', 'float32'],
  ['!(x % 1)', 'result === (Number.isInteger(x) || !Number.isFinite(x))'],
  ['x % 1', 'Number.isNaN(result) === !Number.isFinite(x)'],
  ['x % 1', '0 <= result && result < 1', '0 <= x && x < Infinity'],
  ['x % 1', '-1 < result && result < 1', 'Number.isFinite(x)'],
  ['x % 1', 'result === x', '-1 < x && x < 1'],
  ['Object.is(x % 1, 0)', 'result === !Object.is(x, -0)', 'Number.isInteger(x) && x >= 0'],
])(
  'verifies %s with %s',
  async (returned, ensures, requires?: string, type?: string) => {
    const file = source(remainder(returned, ensures, requires, type));
    for (const isolated of [false, true]) {
      const report = await verify([file], { isolated });
      expect(report.diagnostics).toEqual([]);
      expect(report.verified).toEqual(['f']);
    }
  },
  60000,
);

test.each([
  // Wrong only for NaN and the infinities.
  ['x % 1 !== 0', 'result === (Number.isFinite(x) && !Number.isInteger(x))'],
  ['x % 1 === 0', 'result === !(x % 1)'],
  ['x % 1', 'result > -1'],
  ['x % 1', '!Number.isNaN(result)', '!Number.isNaN(x)'],
  // Wrong only for -0, and then for every negative integer.
  ['Object.is(x % 1, 0)', 'result', 'Number.isInteger(x) && x >= 0'],
  ['Object.is(x % 1, 0)', 'result', 'Number.isInteger(x) && x < 0'],
  // Wrong only for fractions, and then only for negative ones.
  ['x % 1 === 0', 'result', 'Number.isFinite(x)'],
  ['x % 1', 'result >= 0', 'Number.isFinite(x)'],
  // Wrong only outside the safe integers.
  ['x % 1 === 0', 'result === Number.isSafeInteger(x)'],
])(
  'rejects %s with %s',
  async (returned, ensures, requires?: string) => {
    const report = await verify([source(remainder(returned, ensures, requires))]);
    expect(report.verified).toEqual([]);
    const { message, counterexample } = report.diagnostics[0]!;
    expect(message).toBe('Postcondition failed');
    // The counterexample breaks the contract in JavaScript too.
    const x = Number(counterexample!.x);
    const run = (code: string, result?: unknown) => new Function('x', 'result', `return ${code}`)(x, result);
    expect(run(requires ?? 'true')).toBe(true);
    expect(run(ensures, run(returned))).toBe(false);
  },
  60000,
);

test.each(['x % 2', 'x % 0', 'x % -1', 'x % 1.5', 'x % x', '1 % x', '(x + 0.5) % (x > 0 ? 1 : 2)'])(
  'refuses the floating remainder %s',
  async (returned) => {
    const report = await verify([source(remainder(returned, 'true'))]);
    expect(report.verified).toEqual([]);
    // An int helps unless the other operand is a fraction.
    const hint = /^(?:x|1) % (?:-?\d|x)$/.test(returned) ? '. Declare x as int if it is always whole' : '';
    expect(report.diagnostics[0]?.message).toBe(
      'Unsupported float64 remainder. Use x % 1 for a fraction or a positive integer literal after rounding to a safe integer' +
        hint,
    );
  },
);

test('checks the lodash isLength and runs its emitted JavaScript', async () => {
  const file = join(directory, 'length.vts');
  writeFileSync(
    file,
    `const MAX_SAFE_INTEGER = 9007199254740991;
export function isLength(value: unknown): boolean
  ensures result === (typeof value === 'number' && value % 1 === 0 && value > -1 && value <= MAX_SAFE_INTEGER);
  ensures !result || (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0);
{
  return typeof value == 'number' && value > -1 && value % 1 == 0 && value <= MAX_SAFE_INTEGER;
}`,
  );
  const report = await compile([file]);
  expect(report.diagnostics).toEqual([]);
  const { isLength } = await import(
    /* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(report.outputs[0]!.javascript)
  );
  for (const x of [...doubles, '1', 1n, null, undefined, true, {}])
    expect(isLength(x)).toBe(Number.isSafeInteger(x) && (x as number) >= 0);
}, 60000);

test('evaluates the dividend of x % 1 once and keeps the integer remainder', async () => {
  const file = source(`
export class Counter {
  constructor() {
    /** @type {int} */
    this.n = 0;
  }
  /** @requires this.n >= 0 && this.n < 100
   * @modifies this.n
   * @ensures this.n === old(this.n) + 1
   * @returns {float64}
   */
  next() { this.n += 1; return this.n / 2; }
  /** @requires this.n >= 0 && this.n < 100
   * @modifies this.n
   * @ensures this.n === old(this.n) + 1
   * @returns {boolean}
   */
  once() { return this.next() % 1 === 0; }
}
/** @param {int} n
 * @ensures result === 0
 */
export function int(n) { return n % 1; }
/** @param {bigint} n
 * @ensures result === 0n
 */
export function big(n) { return n % 1n; }
`);
  const report = await verify([file]);
  expect(report.diagnostics).toEqual([]);
  expect(report.verified.toSorted()).toEqual(['Counter.next', 'Counter.once', 'big', 'int']);
}, 60000);

test('rounded seconds give a bounded remainder', async () => {
  const code = remainder(
    'Math.round(x) % 60',
    'result >= 0 && result < 60',
    'Number.isFinite(x) && x > 0 && x <= 2147483.647',
  );
  const report = await verify([source(code)]);
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toEqual(['f']);
});
test.each([
  [-120, -0],
  [-0.5, -0],
  [-61.4, -1],
  [59.5, 0],
  [61.4, 1],
])('rounded remainder at %s preserves its sign', async (x, expected) => {
  const code = remainder(
    'Math.round(x) % 60',
    'Object.is(result, ' + literal(expected) + ')',
    'Object.is(x, ' + literal(x) + ')',
  );
  expect((await verify([source(code)])).verified).toEqual(['f']);
});
test('an unsafe rounded dividend is rejected', async () => {
  const code = remainder('Math.round(x) % 60', 'result < 60', 'x === Infinity');
  const report = await verify([source(code)]);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]?.message).toContain('safe integer');
});

test.each(['round', 'floor', 'ceil', 'trunc'])('Math.%s remainder rejects the wrong sign', async (method) => {
  const code = remainder(`Math.${method}(x) % 60`, 'result >= 0', 'x === -61');
  const report = await verify([source(code)]);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]?.message).toBe('Postcondition failed');
});

test('normalizes a signed integral number and rejects a constant that satisfies the bounds', async () => {
  const path = 'examples/normalize-angle.ts';
  expect(await verify([path])).toEqual({ verified: ['normalizeAngle'], diagnostics: [] });
  const code = readFileSync(path, 'utf8');
  const check = async (from: string, to: string) => {
    const text = code.replace(from, to);
    const file = join(directory, 'angle.ts');
    writeFileSync(file, text);
    return (await verify([file])).diagnostics;
  };
  expect(await check('((angle % 180) + 180) % 180', '0')).toMatchObject([
    { message: 'Postcondition failed', clause: 'congruent' },
  ]);
  expect((await check(' && angle >= -360 && angle <= 360', ''))[0]?.message).toMatch(/safe integer/);
});

test('an integral parameter does not justify a fractional dividend', async () => {
  const code = remainder('(x + 0.5) % 180', 'true', 'Number.isSafeInteger(x) && x === 0');
  expect((await verify([source(code)])).diagnostics[0]?.message).toMatch(/safe integer/);
});

test('guarded remainder preserves negative zero for a negative multiple', async () => {
  const code = remainder('x % 180', 'Object.is(result, -0)', 'Number.isSafeInteger(x) && x === -180');
  expect((await verify([source(code)])).verified).toEqual(['f']);
});
