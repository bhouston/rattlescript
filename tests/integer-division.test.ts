import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const directory = mkdtempSync(join(tmpdir(), 'verifyscript-division-'));
afterAll(() => rmSync(directory, { force: true, recursive: true }));
let id = 0;
function check(source: string, numericMode: 'mixed' | 'safe-integer' = 'safe-integer') {
  const file = join(directory, 'case' + ++id + '.vts');
  writeFileSync(file, source);
  return verify([file], { numericMode });
}
const literal = (x: number) => (Object.is(x, -0) ? '-0' : String(x));
// Object.is goes through binary64, so use it only to check the sign of zero.
const same = (code: string, value: number) =>
  value === 0 ? `Object.is(${code}, ${literal(value)})` : `${code} === ${value}`;

test('verifies the binary search example and rejects an unbounded shift midpoint', async () => {
  expect(await verify(['examples/search.js'])).toMatchObject({ diagnostics: [], verified: ['lowerBound'] });
  const source = readFileSync('examples/search.js', 'utf8');
  const variants: [string, string][] = [
    ['Math.ceil((lo + hi) / 2)', 'Array index out of bounds'],
    // Lengths up to 2^32 - 1 make lo + hi overflow 32 bits.
    ['(lo + hi) >>> 1', 'Loop measure did not strictly decrease'],
    ['lo + ((hi - lo) >> 1)', 'Array index out of bounds'],
  ];
  for (const [mid, message] of variants) {
    const file = join(directory, 'search' + ++id + '.js');
    writeFileSync(file, source.replace('Math.floor((lo + hi) / 2)', mid));
    const report = await verify([file]);
    expect(report.verified, mid).toEqual([]);
    expect(report.diagnostics.map((d) => d.message)).toContain(message);
  }
  const bounded = join(directory, 'search' + ++id + '.js');
  writeFileSync(
    bounded,
    source
      .replace('Math.floor((lo + hi) / 2)', '(lo + hi) >>> 1')
      .replace(' * @ensures 0 <=', ' * @requires values.length < 2147483648\n * @ensures 0 <='),
  );
  expect(await verify([bounded])).toMatchObject({ diagnostics: [], verified: ['lowerBound'] });
}, 60_000);

test('rounds integer quotients toward the right direction in safe-integer mode', async () => {
  const report = await check(`
    export function floor(): number ensures result === -4; { return Math.floor(-7 / 2); }
    export function trunc(): number ensures result === -3; { return Math.trunc(-7 / 2); }
    export function ceil(): number ensures result === -3; { return Math.ceil(-7 / 2); }
    export function round(): number ensures result === -3; { return Math.round(-7 / 2); }
    export function badFloor(): number ensures result === -3; { return Math.floor(-7 / 2); }
    export function badTrunc(): number ensures result === -4; { return Math.trunc(-7 / 2); }
    export function badRound(): number ensures result === -4; { return Math.round(-7 / 2); }
    export function half(a: number): number requires 0 <= a && a <= 510; ensures 0 <= result && result <= 255; { return Math.floor(a / 2); }
    export function badHalf(a: number): number requires 0 <= a && a <= 512; ensures 0 <= result && result <= 255; { return Math.floor(a / 2); }
    export function quotient(a: number): number requires -1000 <= a && a <= 1000; ensures result * 3 <= a && a < result * 3 + 3; { return Math.floor(a / 3); }
    export function zero(a: number, b: number): number { return Math.trunc(a / b); }
    export function shifts(): boolean ensures result; { return (-1 >> 1) === -1 && (-1 >>> 1) === 2147483647 && (-7 >> 1) === -4 && (4294967296 >> 0) === 0 && (2147483648 >> 0) === -2147483648 && (5 >>> 33) === 2; }
    export function badShift(): boolean ensures result; { return (-1 >>> 1) === -1; }
  `);
  expect(report.verified.toSorted()).toEqual(['ceil', 'floor', 'half', 'quotient', 'round', 'shifts', 'trunc']);
  expect(report.diagnostics.map((d) => d.message).toSorted()).toEqual([
    'Division by zero',
    'Postcondition failed',
    'Postcondition failed',
    'Postcondition failed',
    'Postcondition failed',
    'Postcondition failed',
  ]);
}, 30_000);

test('rejects a quotient of integers that is not rounded', async () => {
  const report = await check('export function f(a: number, b: number): number { return a / 2; }');
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.length).toBeGreaterThan(0);
});

test('Math.round of a quotient of integers is exact for a dividend up to 2 ** 52', async () => {
  const worlds = (ensures: string, requires: string) => `/** @numeric int
 * @param {number} x
 * @param {number} width
 * @returns {number}
 * @requires ${requires}
 * @ensures ${ensures} */
export function worlds(x, width) { return Math.round(x / width); }`;
  const file = join(directory, 'worlds.js');
  const run = async (ensures: string, requires: string, isolated = false) => {
    writeFileSync(file, worlds(ensures, requires));
    return verify([file], { isolated });
  };
  const usual = '0 <= x && x <= 1000000 && 1 <= width && width <= 1000000';
  for (const isolated of [false, true])
    for (const ensures of ['2 * (x - width * result) <= width', '-width <= 2 * (x - width * result)'])
      expect(await run(ensures, usual, isolated)).toEqual({ verified: ['worlds'], diagnostics: [] });
  // A tie rounds up.
  const tie = await run('-width < 2 * (x - width * result)', usual);
  const { counterexample } = tie.diagnostics[0]!;
  const [x, width] = [Number(counterexample!.x), Number(counterexample!.width)];
  expect(-width < 2 * (x - width * Math.round(x / width))).toBe(false);
  // This quotient is a third above a whole number and rounds to a half above it.
  const [large, down] = [9007199254740970, 3002399751580323];
  expect(Math.round(large / 3)).toBe(down + 1);
  expect((await run(`result === ${down}`, `x === ${large} && width === 3`)).verified).toEqual([]);
  expect((await run(`result >= ${down - 1}`, `x === ${large} && width === 3`)).verified).toEqual(['worlds']);
});

test('Math.round of a quotient by a literal is exact for every dividend', async () => {
  // All but the last quotient reach a half integer from below, so they round up from there.
  for (const [x, divisor] of [
    [9007199254740970, 3],
    [-9007199254740970, -3],
    [-9007199254740971, 3],
    [9007199254740971, -3],
    [9006548569292648, 4294967297],
    [9007199254740986, 12],
  ] as const) {
    const value = Math.round(x / divisor);
    const source = (claim: number) => `/** @numeric int
 * @param {number} x
 * @returns {number}
 * @requires x === ${x}
 * @ensures result === ${claim} */
export function literal(x) { return Math.round(x / ${divisor}); }`;
    const file = join(directory, 'literal.js');
    for (const claim of [value, value - 1, value + 1]) {
      writeFileSync(file, source(claim));
      expect((await verify([file])).verified, `${x} / ${divisor} is ${claim}`).toEqual(
        claim === value ? ['literal'] : [],
      );
    }
  }
});

test('resolves the mixed-mode quotient cases quickly', async () => {
  const report = await check(
    `
    export function half(a: int): int requires 0 <= a && a <= 510; ensures 0 <= result && result <= 255; { return Math.floor(a / 2); }
    export function trunc(a: int, b: int): int requires b !== 0; { return Math.trunc(a / b); }
    export function each(a: int): boolean requires -100 <= a && a <= 100; ensures result; {
      return Math.floor(a / 2) * 2 <= a && Math.ceil(a / 2) * 2 >= a && Math.abs(Math.trunc(a / 2) * 2) <= Math.abs(a) && Math.abs(Math.round(a / 2) * 2 - a) <= 1;
    }
    export function signs(): boolean ensures result; {
      return Object.is(Math.trunc(-1 / 2), -0) && Object.is(Math.ceil(-1 / 2), -0) && Object.is(Math.round(-1 / 2), -0) && Object.is(Math.floor(0 / -3), -0) && Object.is(Math.floor(1 / 2), 0);
    }
    export function float(a: float64): float64 { return Math.floor(a / 2); }
  `,
    'mixed',
  );
  expect(report.diagnostics).toEqual([]);
  expect(report.verified.toSorted()).toEqual(['each', 'float', 'half', 'signs', 'trunc']);
}, 30_000);

test('rounds an integer quotient held in a constant like the inline quotient', async () => {
  const report = await check(
    `
    export function toHours(ms: int): int requires ms >= 0; ensures result * 3600000 <= ms; { const hours = ms / 3600000; return Math.trunc(hours); }
    export function badHours(ms: int): int requires ms >= 0 && ms <= 10000000; ensures result * 3600000 < ms; { const hours = ms / 3600000; return Math.trunc(hours); }
    export function twice(ms: int, d: int): int requires ms >= 0 && d > 0; ensures 0 <= result && result <= 1; { const q = (ms / d); return Math.ceil(q) - Math.floor((q)); }
    export function remainder(ms: int): int requires ms >= 0; ensures 0 <= result && result < 60; { const minutes = ms / 60000; return Math.floor(minutes) % 60; }
    export function round(a: int): int requires a <= 1000 && a >= -1000; ensures -1 <= result * 2 - a && result * 2 - a <= 1; { const half = a / 2; return Math.round(half); }
    export function before(a: int): int requires a >= 0 && a <= 100; ensures result === 5; { let n = 10; const q = n / 2; n = a; return Math.floor(q); }
    export function badBefore(a: int): int requires a >= 0 && a <= 100; ensures result * 2 <= a; { let n = 10; const q = n / 2; n = a; return Math.floor(q); }
    export function shadowed(a: int): int requires a >= 0; ensures result * 7 <= a; { const q = a / 2; if (a > 5) { const q = a / 7; return Math.floor(q); } return Math.floor(q) >= 0 ? 0 : 1; }
    export function badShadowed(a: int): int requires a >= 0 && a <= 100; ensures result * 7 <= a; { const q = a / 2; if (a > 50) { const q = a / 7; return Math.floor(q); } return Math.floor(q); }
    export function guarded(a: int, b: int): int { const q = a / b; return b === 0 ? 0 : Math.trunc(q); }
    export function zero(a: int, b: int): int { const q = a / b; return Math.trunc(q); }
    export function halves(values: readonly int[]): readonly int[] ensures result.length === values.length; ensures forall(0, result.length, (i) => result[i] === Math.floor(values[i] / 2)); { return values.map((x) => { const half = x / 2; return Math.floor(half); }); }
  `,
    'mixed',
  );
  expect(report.verified.toSorted()).toEqual(
    ['toHours', 'twice', 'remainder', 'round', 'before', 'shadowed', 'guarded', 'halves'].toSorted(),
  );
  expect(report.diagnostics.map((d) => d.message).toSorted()).toEqual([
    'Division by zero',
    'Postcondition failed',
    'Postcondition failed',
    'Postcondition failed',
  ]);
}, 30_000);

// Compare the encoding's value with Node on literal operands.
test('matches Node on boundary and random quotients and shifts', async () => {
  const big = 2 ** 53 - 1;
  const edges = [0, -0, 1, -1, 2, -2, 3, -7, 7, 2 ** 31 - 1, -(2 ** 31), 2 ** 31, 2 ** 32 - 1, 2 ** 32, 2 ** 52 + 1];
  edges.push(big, -big, big - 1, -(big - 1));
  let seed = 172;
  const random = () => {
    seed = (seed * 1103515245 + 12345) % 2 ** 31;
    const magnitude = 2 ** Math.floor((seed / 2 ** 31) * 54);
    seed = (seed * 1103515245 + 12345) % 2 ** 31;
    return Math.max(-big, Math.min(big, Math.round((seed / 2 ** 31 - 0.5) * 2 * magnitude)));
  };
  const pairs: [number, number][] = [];
  for (const a of edges) for (const b of [1, -1, 2, -3, 7, big - 1, -big, 2 ** 31]) pairs.push([a, b]);
  for (let i = 0; i < 40; i++) pairs.push([random(), random() || 1]);
  const lines: string[] = [];
  for (const [i, [a, b]] of pairs.entries()) {
    const x = `(${literal(a)})`;
    const checks = (['floor', 'ceil', 'trunc'] as const).map((m) => same(`Math.${m}(${x} / ${b})`, Math[m](a / b)));
    for (const k of [0, 1, 5, 31]) {
      checks.push(`(${x} >> ${k}) === ${a >> k}`, `(${x} >>> ${k}) === ${a >>> k}`);
      checks.push(same(`Math.round(${x} / ${2 ** k})`, Math.round(a / 2 ** k)));
    }
    if (Math.abs(a) <= 2 ** 52 || Math.abs(b) === 1) checks.push(same(`Math.round(${x} / ${b})`, Math.round(a / b)));
    const held = (['floor', 'ceil', 'trunc'] as const).map((m) => same(`Math.${m}(q)`, Math[m](a / b)));
    held.push(same('Math.round(h)', Math.round(a / 32)));
    lines.push(`export function p${i}(): boolean ensures result; {
      const q = ${x} / ${b};
      const h = ${x} / 32;
      return ${[...checks, ...held].join(' && ')};
    }`);
  }
  const report = await check(lines.join('\n'), 'mixed');
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toHaveLength(pairs.length);
}, 120_000);

test('integer conversion and double complement of a ratio use exact integer arithmetic', async () => {
  const file = join(directory, 'integer-ratios.js');
  const source = `/**
 * @param {int} value
 * @returns {boolean}
 * @requires 0 <= value && value <= 1000000
 * @ensures teen: result === (value % 100 >= 10 && value % 100 < 20)
 */
export function isTeen(value) {
    return ~~((value % 100) / 10) === 1;
}
/**
 * @param {int} value
 * @returns {int}
 * @requires 0 <= value && value <= 9999
 * @ensures quotient: result === Math.floor(value / 100)
 */
export function hundreds(value) {
    const rest = value % 100;
    return (value - rest) / 100;
}`;
  writeFileSync(file, source);
  for (const isolated of [true, false]) {
    const report = await verify([file], { isolated });
    expect(report.diagnostics).toEqual([]);
    expect(report.verified.toSorted()).toEqual(['hundreds', 'isTeen']);
  }
  writeFileSync(file, source.replace('=== 1;', '=== 2;').replace('value - rest', 'value'));
  expect((await verify([file])).verified).toEqual([]);
});

test('double complement wraps, truncates toward zero and maps nonfinite ratios to zero', async () => {
  const file = join(directory, 'wrapped.js');
  writeFileSync(
    file,
    `/**
 * @param {int} x
 * @param {int} y
 * @returns {int}
 * @ensures implies(x === 4294967297 && y === 2, result === -2147483648)
 * @ensures implies(x === -7 && y === 2, result === -3)
 * @ensures implies(y === 0, result === 0)
 */
export function wrap(x,y) { return ~~(x / y); }`,
  );
  expect(await verify([file])).toMatchObject({ verified: ['wrap'], diagnostics: [] });
});

// A file with ordinary annotations, where a quotient is a float64 until an operator cuts off its fraction.
function checkInts(requires: string, ensures: string, body: string) {
  const file = join(directory, 'ints' + ++id + '.ts');
  writeFileSync(
    file,
    `/** @numeric int
 * @requires ${requires}
 * @ensures ${ensures} */
export function f(x: number): number { return ${body}; }`,
  );
  return verify([file]);
}

// Each row: the result, a claim that holds and one that does not.
test.each([
  ['(x / 8) | 0', 'implies(x >= 0, result * 8 <= x && x - result * 8 < 8)', 'result * 8 <= x'],
  ['(x / 8) >> 0', 'implies(x <= 0, x <= result * 8)', 'x - result * 8 < 7'],
  ['(x / 8) >>> 0', 'implies(x >= 0, result * 8 <= x)', 'result <= 125000'],
  ['(x / 0) | 0', 'result === 0', 'result === x'],
  ['Math.floor(x / 1e3)', 'result * 1000 <= x && x - result * 1000 < 1000', 'result <= 999'],
])('%s cuts off the fraction like JavaScript', async (body, right, wrong) => {
  const range = '-1000000 <= x && x <= 1000000';
  expect(await checkInts(range, right, body)).toMatchObject({ verified: ['f'], diagnostics: [] });
  const { verified, diagnostics } = await checkInts(range, wrong, body);
  expect(verified).toEqual([]);
  expect(diagnostics).toMatchObject([{ message: 'Postcondition failed' }]);
  // oxlint-disable-next-line no-new-func
  const run = new Function('x', `const result = ${body}; return ${wrong};`);
  expect(run(Number(diagnostics[0]!.counterexample!['x']))).toBe(false);
});

test('a quotient beyond 32 bits wraps in an operator', async () => {
  const wraps = (claim: string) => checkInts('x === 34359738376', claim, '(x / 8) | 0');
  expect(await wraps('result === 1')).toMatchObject({ verified: ['f'], diagnostics: [] });
  expect((await wraps('result === 4294967297')).verified).toEqual([]);
});

test('a limit such as 1e7 is a whole number in a float64 function', async () => {
  const file = join(directory, 'carry.js');
  const source = (most: number) => `const BASE = 1e7;
/** @param {int} t
 * @returns {int}
 * @requires 0 <= t && t <= 9000000000000000
 * @ensures 0 <= result && result <= ${most} */
export function carryOf(t) { return Math.floor(t / BASE); }`;
  writeFileSync(file, source(900_000_000));
  expect(await verify([file])).toMatchObject({ verified: ['carryOf'], diagnostics: [] });
  writeFileSync(file, source(899_999_999));
  expect(await verify([file])).toMatchObject({ verified: [], diagnostics: [{ message: 'Postcondition failed' }] });
});
