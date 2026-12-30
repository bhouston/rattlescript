import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { compile, verify } from '../packages/core/src/verify.js';

const directory = mkdtempSync(join(tmpdir(), 'verifyscript-remainder-regressions-'));
afterAll(() => rmSync(directory, { force: true, recursive: true }));
let id = 0;
function source(text: string, extension = 'js') {
  const file = join(directory, `input${++id}.${extension}`);
  writeFileSync(file, text);
  return file;
}
// An integer token above 2^53 is rejected, so write it with an exponent.
const literal = (x: number) =>
  Object.is(x, -0) ? '-0' : Number.isInteger(x) && !Number.isSafeInteger(x) ? x.toExponential() : String(x);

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

const divisors = [2, 4, 2 ** 40, 0.5, 0.1, 1.5, 3, 180, 1e6, 2 ** 53 - 1, 1e300, Number.MAX_VALUE, 5e-324, 2 ** -1022];
const power = (d: number) => d >= 1 && 2 ** Math.round(Math.log2(d)) === d;
// The model of these is exact. Elsewhere it only knows the range and the sign.
const exact = (x: number, d: number) => !Number.isFinite(x) || power(d) || Math.abs(x) < 2 * d;
let state = 1425;
const random = () => {
  state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
  return state / 2 ** 32;
};
const samples = [-0.5, 90, 100, 180, 270, 360, 540, -180, -360, 719.9999999999999, 3 * 2 ** 40, 1e308]
  .flatMap((x) => [x, -x])
  .concat(Array.from({ length: 30 }, () => (random() - 0.5) * 2 ** Math.floor(random() * 80 - 20)));

test.each(['mixed', 'float64'] as const)(
  'the remainder by a literal agrees with JavaScript in %s mode',
  async (numericMode) => {
    const code = [...doubles, ...samples].map((x, i) => {
      const facts = divisors.map((d) => {
        const r = x % d;
        const term = `x % ${literal(d)}`;
        if (exact(x, d)) return `Object.is(${term}, ${literal(r)}) && (${term} === 0) === ${r === 0}`;
        expect(Math.abs(r) < d && (x < 0 ? r <= 0 : r >= 0)).toBe(true);
        return x < 0 ? `(-${literal(d)} < ${term} && ${term} <= 0)` : `(0 <= ${term} && ${term} < ${literal(d)})`;
      });
      return `/** @param {float64} x
 * @requires Object.is(x, ${literal(x)})
 * @ensures result === true
 */
export function f${i}(x) { return ${facts.join(' && ')}; }`;
    });
    const queries: number[] = [];
    const report = await verify([source(code.join('\n'))], { numericMode, onQuery: (q) => queries.push(q.resources) });
    expect(report.diagnostics).toEqual([]);
    expect(report.verified).toHaveLength(code.length);
    // Unlike the time, the steps are the same on each computer. The timeout is only a safety net.
    expect(queries.reduce((a, b) => a + b, 0)).toBeLessThan(15_000_000);
  },
  300_000,
);

test.each([
  ['((x % 180) + 180) % 180', 'Number.isFinite(x) ? result >= 0 && result < 180 : Number.isNaN(result)'],
  ['(x + 360) % 360', 'result >= 0 && result < 360', 'x >= -360 && x <= 1e9'],
  ['x % 360 - 180', 'result >= -540 && result < 180', 'Number.isFinite(x)'],
  ['x % 0.1', 'Math.abs(result) < 0.1 && (x < 0 ? result <= 0 : result >= 0)', 'Number.isFinite(x)'],
  ['x % 180', 'Object.is(result, x)', 'Math.abs(x) < 180'],
  ['x % 180', 'Object.is(result, x % 180)'],
  ['x % 180', 'Number.isNaN(result) === !Number.isFinite(x)'],
  ['x % 2 === 0', 'result === !(x % 2) && (!result || Number.isInteger(x))', 'Number.isFinite(x)'],
])(
  'proves for %s that %s',
  async (returned, ensures, requires?: string) => {
    const queries: number[] = [];
    const report = await verify([source(remainder(returned, ensures, requires))], {
      onQuery: (q) => queries.push(q.resources),
    });
    expect(report).toEqual({ verified: ['f'], diagnostics: [] });
    expect(queries.reduce((a, b) => a + b, 0)).toBeLessThan(1_000_000);
  },
  60_000,
);

test.each([
  ['((x % 180) + 180) % 180', 'result <= 90', 'x === 100'],
  ['((x % 180) + 180) % 180', 'result >= 0 && result < 180'],
  ['x % 180', 'result >= 0', 'Number.isFinite(x)'],
  ['x % 180', '!Object.is(result, -0)', 'x === -180'],
  ['x % 180', 'result > -80', '-300 < x && x < 0'],
  ['x % 2 === 0', 'result === Number.isInteger(x)'],
  ['x % 1.5', 'result !== 1', 'x > 0'],
])(
  'rejects for %s that %s',
  async (returned, ensures, requires?: string) => {
    const report = await verify([source(remainder(returned, ensures, requires))]);
    expect(report.verified).toEqual([]);
    const { message, counterexample } = report.diagnostics[0]!;
    expect(message).toBe('Postcondition failed');
    const run = (code: string, x: number, result?: unknown) => new Function('x', 'result', `return ${code}`)(x, result);
    const x = Number(counterexample!.x);
    expect(run(requires ?? 'true', x)).toBe(true);
    expect(run(ensures, x, run(returned, x))).toBe(false);
  },
  60_000,
);

const wrap = (ensures: string, requires = 'true') => `/** @param {number} x
 * @param {number} size
 * @returns {number}
 * @requires ${requires}
 * @ensures ${ensures}
 */
export function wrap(x, size) { return x % size; }`;

test('the remainder by a variable agrees with JavaScript', async () => {
  const sizes = [0, 1, 0.1, 3, 180, 5e-324, 2 ** -1022, MAX, Number.MAX_VALUE, Infinity].flatMap((y) => [y, -y]);
  const pairs = [...sizes, NaN].flatMap((y) =>
    [0, 5e-324, 0.1, 1.5, 5, 270, 2 ** 53, 1e308, Number.MAX_VALUE, Infinity]
      .flatMap((x) => [x, -x])
      .concat(NaN)
      .map((x) => [x, y] as const),
  );
  const code = pairs.map(([x, y], i) => {
    const r = x % y;
    const known = Number.isNaN(r) || Math.abs(x) < 2 * Math.abs(y);
    // A larger quotient leaves only the sign and the range.
    const [low, high] = x < 0 ? [`-Math.abs(y) < result`, 'result <= 0'] : ['0 <= result', 'result < Math.abs(y)'];
    expect(known || (Math.abs(r) < Math.abs(y) && (x < 0 ? r <= 0 : r >= 0))).toBe(true);
    return `/** @param {number} x
 * @param {number} y
 * @requires Object.is(x, ${literal(x)}) && Object.is(y, ${literal(y)})
 * @ensures ${known ? `Object.is(result, ${literal(r)})` : `${low} && ${high}`}
 */
export function f${i}(x, y) { return x % y; }`;
  });
  const report = await verify([source(code.join('\n'))]);
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toHaveLength(pairs.length);
}, 120_000);

test.each([
  ['0 <= result && result < size', '0 <= x && x <= 1e6 && 1 <= size && size <= 1e6'],
  ['0 <= result && result < size', '0 <= x && x < Infinity && size > 0'],
  ['Math.abs(result) < Math.abs(size)', 'Number.isFinite(x) && size < 0'],
  ['Object.is(result, x)', 'Number.isFinite(x) && Math.abs(size) === Infinity'],
  ['result === 0', 'x === size && 0 < x && x < Infinity'],
  ['Number.isNaN(result) === (!Number.isFinite(x) || Number.isNaN(size) || size === 0)'],
])('proves %s for a variable divisor where %s', async (ensures, requires?: string) => {
  for (const isolated of [false, true])
    expect(await verify([source(wrap(ensures, requires))], { isolated })).toEqual({
      verified: ['wrap'],
      diagnostics: [],
    });
});

test.each([
  ['result < size', '0 <= x && x <= 1e6 && 0 <= size && size <= 1e6'],
  ['result < size', '0 <= x && size === 3'],
  ['result >= 0', 'Number.isFinite(x) && size === 3'],
  ['result < size', '0 <= x && x <= 1 && size < 0 && size > -2'],
  ['result <= size / 2', '0 <= x && x < 2 * size && 1 <= size && size <= 100'],
  ['!Object.is(result, -0)', 'x === -5 && size === 5'],
])('rejects %s for a variable divisor where %s', async (ensures, requires) => {
  const report = await verify([source(wrap(ensures, requires))]);
  expect(report.verified).toEqual([]);
  const { message, counterexample } = report.diagnostics[0]!;
  expect(message).toBe('Postcondition failed');
  const run = (code: string, result?: unknown) =>
    new Function('x', 'size', 'result', `return ${code}`)(
      Number(counterexample!.x),
      Number(counterexample!.size),
      result,
    );
  expect(run(requires)).toBe(true);
  expect(run(ensures, run('x % size'))).toBe(false);
});

test('a local that starts at an integer keeps its integer remainder', async () => {
  const code = `/** @param {int} n
 * @requires 0 <= n && n < 1000
 * @returns {int}
 * @ensures 0 <= result && result < 7
 */
export function f(n) {
/** @type {number} */
let i = 0; if (n > 5) i = n; return (i + 1) % 7; }`;
  expect(await verify([source(code)])).toEqual({ verified: ['f'], diagnostics: [] });
});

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

test('evaluates a dividend and the base of a square once and keeps the integer remainder', async () => {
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
  /** @requires this.n >= 0 && this.n < 100
   * @modifies this.n
   * @ensures this.n === old(this.n) + 1
   * @returns {float64}
   */
  twice() { return this.next() % 180; }
  /** @requires this.n >= 0 && this.n < 100
   * @modifies this.n
   * @ensures this.n === old(this.n) + 1 && result >= 0
   * @returns {float64}
   */
  square() { return this.next() ** 2; }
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
  expect(report.verified.toSorted()).toEqual([
    'Counter.next',
    'Counter.once',
    'Counter.square',
    'Counter.twice',
    'big',
    'int',
  ]);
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

const squares = [...doubles, ...samples, 1e154, 1.4e154, 1e-170];
test('x ** 2 agrees with JavaScript where the specification fixes it', async () => {
  const code = squares.map((x, i) => {
    const value = x ** 2;
    expect(Number.isNaN(x) ? Number.isNaN(value) : value >= 0 && !Object.is(value, -0)).toBe(true);
    const fixed = x === 0 || !Number.isFinite(x);
    return `/** @param {float64} x
 * @requires Object.is(x, ${literal(x)})
 * @ensures ${fixed ? `Object.is(result, ${literal(value)})` : 'result >= 0 && Object.is(result, x ** 2)'}
 */
export function f${i}(x) { return x ** 2; }`;
  });
  const report = await verify([source(code.join('\n'))]);
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toHaveLength(code.length);
}, 60_000);

const distance = (ensures: string, requires: string) => `
/** @param {number} ax
 * @param {number} ay
 * @param {number} bx
 * @param {number} by
 * @requires ${requires}
 * @ensures ${ensures}
 */
export function f(ax, ay, bx, by) { return Math.sqrt((ax - bx) ** 2 + (ay - by) ** 2); }`;
const finite = ['ax', 'ay', 'bx', 'by'].map((name) => `Number.isFinite(${name})`).join(' && ');

test.each(['result >= 0', 'implies(ax === bx && ay === by, Object.is(result, 0))'])(
  'proves for a distance with squares: %s',
  async (ensures) => {
    expect(await verify([source(distance(ensures, finite))])).toEqual({ verified: ['f'], diagnostics: [] });
  },
  60_000,
);

test('does not prove that a distance with squares is finite', async () => {
  const { diagnostics } = await verify([source(distance('Number.isFinite(result)', finite))]);
  expect(diagnostics.map((d) => d.message)).toEqual(['Postcondition failed']);
}, 60_000);

test('gives a counterexample for a distance with squares that is 0', async () => {
  const { diagnostics } = await verify([source(distance('result > 0', finite))]);
  expect(diagnostics.map((d) => d.message)).toEqual(['Postcondition failed']);
  const { ax, ay, bx, by } = diagnostics[0]!.counterexample!;
  expect(Math.sqrt((Number(ax) - Number(bx)) ** 2 + (Number(ay) - Number(by)) ** 2)).toBe(0);
}, 60_000);

test('does not take a square for a product, and rejects other powers', async () => {
  const messages = async (returned: string, ensures = 'true') =>
    (await verify([source(remainder(returned, ensures))])).diagnostics.map((d) => d.message);
  expect(await messages('x ** 2', 'Number.isNaN(x) || result === x * x')).toEqual(['Postcondition failed']);
  expect(await messages('x ** 2', 'result >= 0')).toEqual(['Postcondition failed']);
  expect(await messages('(x) ** (2)', 'Number.isNaN(x) || result >= 0')).toEqual([]);
  for (const returned of ['x ** 3', 'x ** 0.5', 'x ** x', '10 ** x', 'x ** -2'])
    expect((await messages(returned))[0], returned).toContain('A power works only on integer constants');
});

test('checks the remainder of a scaled value', async () => {
  const messages = async (ensures: string) =>
    (await verify([source(remainder('(x * 10) % 3', `!(x >= 0 && x < 1) || ${ensures}`))])).diagnostics.map(
      (d) => d.message,
    );
  expect(await messages('result < 3')).toEqual([]);
  expect(await messages('result < 2')).toEqual(['Postcondition failed']);
});

const isLeap = 'year % 400 === 0 || (year % 4 === 0 && year % 100 !== 0)';
// The year of a date that a call returns has the sign of a float64, which takes many steps to find.
const leapYear = (body: string) => `import type { int } from '@verifyscript/core';
/**
 * @trusted
 * @fresh
 * @ensures implies(argument instanceof Date, Object.is(+result, +argument))
 */
function toDate(argument: Date | number | string): Date { return new Date(argument); }
/** @requires date instanceof Date && Number.isFinite(+date) */
export function isLeapYear(date: Date | number | string): boolean {
  const year: int = toDate(date).getFullYear();
  /** @assert (${body}) === (year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)) */
  return ${body};
}
/** @ensures Number.isNaN(result) || result === 365 || result === 366 */
export function getDaysInYear(date: Date | number | string): number {
  const copy = toDate(date);
  if (Number.isNaN(+copy)) return NaN;
  return isLeapYear(copy) ? 366 : 365;
}
`;

test('proves that two leap-year predicates agree on the year of a date', async () => {
  const file = source(leapYear(isLeap), 'ts');
  const steps: number[] = [];
  const report = await verify([file], {
    onQuery: ({ message, resources }) => message === 'Assertion failed' && steps.push(resources),
  });
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toEqual(expect.arrayContaining(['isLeapYear', 'getDaysInYear']));
  expect(steps).not.toEqual([]);
  expect(Math.max(...steps)).toBeLessThan(1_000_000);
}, 60000);

test('rejects a leap-year predicate that accepts every multiple of four', async () => {
  const wrong = await verify([source(leapYear('year % 4 === 0'), 'ts')]);
  expect(wrong.verified).not.toContain('isLeapYear');
  expect(wrong.diagnostics[0]).toMatchObject({ line: 11, message: expect.stringMatching(/^Assertion failed/) });

  const file = source(`
/** @param {int} year
 * @requires year === 1900
 * @ensures target: result === (${isLeap})
 */
export function leap(year) { return year % 4 === 0; }
`);
  const report = await verify([file]);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics).toMatchObject([{ line: 4, clause: 'target', counterexample: { year: '1900' } }]);
}, 60000);

test('a zero remainder does not depend on the sign, which the result keeps', async () => {
  const years = [0, -0, 4, -4, 100, -100, 400, -400, 1900, -1900, 2000, 2023, -2023];
  const file = source(
    years
      .map((year, i) => {
        const leap = year % 400 === 0 || (year % 4 === 0 && year % 100 !== 0);
        return `/** @param {int} year
 * @requires Object.is(year, ${literal(year)})
 * @ensures result === ${leap}
 * @ensures (year % 4 === 0) === ${year % 4 === 0} && (0 !== year % 100) === ${year % 100 !== 0}
 * @ensures Object.is(year % 4, ${literal(year % 4)}) && Object.is(year % 4, 0) === ${Object.is(year % 4, 0)}
 */
export function case${i}(year) { return ${isLeap}; }`;
      })
      .join('\n'),
  );
  const report = await verify([file]);
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toHaveLength(years.length);
}, 60000);

test('Recharts angles and point distances allow unrestricted float64 inputs', async () => {
  const file = source(
    `
/** @ensures implies(Number.isFinite(angle), result >= 0 && result < 180) */
export function normalizeAngle(angle: number) {
  return ((angle % 180) + 180) % 180;
}

type Coordinate = { x: number; y: number };
/** @ensures Number.isNaN(result) || result >= 0 */
export const distanceBetweenPoints = (point: Coordinate, anotherPoint: Coordinate) => {
  const { x: x1, y: y1 } = point;
  const { x: x2, y: y2 } = anotherPoint;
  return Math.sqrt((x1 - x2) ** 2 + (y1 - y2) ** 2);
};
`,
    'ts',
  );
  expect(await verify([file])).toEqual({ verified: ['normalizeAngle', 'distanceBetweenPoints'], diagnostics: [] });
}, 60_000);

test('a sum of squares can give a NaN distance', async () => {
  const report = await verify([source(distance('result >= 0', 'Number.isNaN(ax)'))]);
  expect(report.diagnostics).toMatchObject([{ message: 'Postcondition failed' }]);
}, 60_000);
