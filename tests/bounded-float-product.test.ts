import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify, verifyWithEvidence } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-float-product-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let count = 0;
async function check(body: string, queryResourceLimit?: number) {
  const file = join(dir, `input${count++}.ts`);
  writeFileSync(
    file,
    `import { ensures, requires, invariant, type int, type float64 } from '@verifyscript/core';\n${body}`,
  );
  return verify([file], { numericMode: 'mixed', ...(queryResourceLimit && { queryResourceLimit }) });
}

test('floor of a normalized floating product stays in the integer range', async () => {
  const report = await check(`
    export function index(t: number, n: int): int {
      requires(0 <= t && t <= 1 && n >= 0 && n < 1000);
      ensures((r: int) => r >= 0 && r <= n);
      return Math.floor(t * n);
    }`);
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toEqual(['index']);
  const bad = await check(`export function wrong(t: number, n: int): float64 {
    requires(t === 1 && n === 10);
    ensures((r: float64) => r === 0);
    const index: int = Math.floor(t * n);
    const widened: float64 = index;
    return widened;
  }`);
  expect(bad.verified).toEqual([]);
  expect(bad.diagnostics.map((d) => d.message)).toContain('Postcondition failed');
}, 30_000);

test.each([
  ['2', '10', 'r <= 10'],
  ['-0.5', '10', 'r >= 0'],
  ['0.5', '-10', 'r >= 0'],
])(
  'does not extend the bound to t=%s, n=%s',
  async (t, n, claim) => {
    const report = await check(`export function invalid(n: int): int {
    requires(n === ${n}); ensures((r: int) => ${claim}); return Math.floor(${t} * n);
  }`);
    expect(report.verified).toEqual([]);
    expect(report.diagnostics.map((d) => d.message)).toContain('Postcondition failed');
  },
  30_000,
);

test.each(['NaN', 'Infinity', '-Infinity'])(
  'rejects narrowing the product of %s',
  async (value) => {
    const report = await check(
      `export function invalid(n: int): int { requires(n === 1); return Math.floor(${value} * n); }`,
    );
    expect(report.verified).toEqual([]);
    expect(report.diagnostics.map((d) => d.message)).toContain('Conversion to int requires a safe integer');
  },
  30_000,
);

test.each([
  ['-0', '1', '-0'],
  ['0', '1', '0'],
  ['0', '-0', '-0'],
  ['-0', '-0', '0'],
])(
  'preserves the zero sign for t=%s and n=%s',
  async (t, n, result) => {
    const report = await check(`export function signedZero(t: number, n: int): int {
    requires(Object.is(t, ${t}) && Object.is(n, ${n}));
    ensures((r: int) => Object.is(r, ${result})); return Math.floor(t * n);
  }`);
    expect(report.diagnostics).toEqual([]);
    expect(report.verified).toEqual(['signedZero']);
  },
  30_000,
);

test('does not prove stronger claims from the bounded abstraction', async () => {
  const report = await check(`export function invalid(t: number, n: int): int {
    requires(t === 1 && n === 10);
    ensures((r: int) => r === 0);
    return Math.floor(t * n);
  }`);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.map((d) => d.message)).toContain('Postcondition failed');
}, 30_000);

test('supports the complete nonnegative safe-integer interval and either factor order', async () => {
  const report = await check(`export function index(t: number, n: int): int {
    requires(0 <= t && t <= 1 && n >= 0);
    ensures((r: int) => 0 <= r && r <= n);
    return Math.floor(n * t);
  }`);
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toEqual(['index']);
}, 30_000);

test('the guarded bound handles positive subnormals and both zero signs', async () => {
  const report = await check(`export function index(n: int): int {
    requires(n >= 0); ensures((r: int) => r >= 0 && r <= n);
    return Math.floor(5e-324 * n);
  }`);
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toEqual(['index']);
}, 30_000);

test('an integer result can be promoted back to float without changing its bounds', async () => {
  const report = await check(`export function index(t: number, n: int): float64 {
    requires(0 <= t && t <= 1 && n >= 0);
    ensures((r: float64) => 0 <= r && r <= n);
    const index: int = Math.floor(t * n);
    const widened: float64 = index;
    return widened;
  }`);
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toEqual(['index']);
}, 30_000);

test('a repeated bounded product preserves a loop invariant', async () => {
  const report = await check(`export function index(t: number, n: int): int {
    requires(0 <= t && t <= 1 && n >= 0);
    ensures((r: int) => 0 <= r && r <= n);
    let result: int = 0;
    for (let i: int = 0; i < 2; i++) {
      invariant(i >= 0 && i <= 2 && result >= 0 && result <= n);
      result = Math.floor(t * n);
    }
    return result;
  }`);
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toEqual(['index']);
}, 30_000);

test('quantified callbacks do not prove a false bound outside the guarded domain', async () => {
  const report = await check(`export function invalid(xs: readonly number[], n: int): boolean {
    requires(xs.length > 0 && xs[0] === 2 && n === 1);
    ensures((r: boolean) => r);
    return xs.every(x => { const k: int = Math.floor(x * n); return k <= 1; });
  }`);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.map((d) => d.message)).toEqual([
    expect.stringMatching(
      /^((Inconclusive solver result for )?Conversion to int requires a safe integer(\. The solver gave up.*)?|Postcondition failed)$/,
    ),
  ]);
}, 30_000);

test('a product with a conditional of literals is one of two constants', async () => {
  const names = async (claim: string) =>
    (
      await check(`/** @ensures ${claim} */
export function limit(value: number): number {
  const sign = value < 0 ? -1 : value > 0 ? 1 : 0;
  return sign * 1.7976931348623157e308;
}`)
    ).verified;
  expect(await names('Number.isFinite(result)')).toEqual(['limit']);
  expect(await names('Object.is(result, 0) || Math.abs(result) === Number.MAX_VALUE')).toEqual(['limit']);
  expect(await names('result > 0')).toEqual([]);
  // NaN gives 0, never -0.
  expect(await names('Object.is(result, -0) || result !== 0')).toEqual([]);
}, 60_000);

test('a conditional of safe integers is compared and converted as an integer', async () => {
  const names = async (claim: string, tested = 'Number.isSafeInteger') =>
    (
      await check(`/** @trusted
 * @ensures implies(${tested}(value), ${tested}(result) && result === value) */
function toInteger(value: number): number { return value; }
/** @ensures ${claim} */
export function count(n?: int): int {
  const m = n === undefined ? 1 : toInteger(n);
  return m < 0 ? 0 : m;
}`)
    ).verified;
  expect(await names('result === (n === undefined ? 1 : Math.max(0, n))')).toEqual(['count']);
  expect(await names('result === (n === undefined ? 0 : Math.max(0, n))')).toEqual([]);
  // A finite number can have a fraction or be too large, so it is no int.
  expect(await names('result >= 0', 'Number.isNaN')).toEqual([]);
}, 60_000);

test('a chain of nested conditions stays fast', async () => {
  const steps = Array.from({ length: 18 }, (_, i) => `if (xs[${i}]! > 1) { if (y > 0) level = 1; }`).join('\n');
  const code = (claim: string) => `/** @requires xs.length === 18
 * @ensures ${claim} */
export function chain(xs: readonly int[], y: int): number {
  let level = 0;
  ${steps}
  return level * 0.5;
}`;
  expect((await check(code('result <= 1'))).verified).toEqual(['chain']);
  expect((await check(code('result <= 0'))).verified).toEqual([]);
}, 60_000);

test('the floor of a factor below 1 and a length is an index', async () => {
  const item = (index: string, requires = 'xs.length > 0') => `/** @requires ${requires}
 * @ensures true */
export function item(xs: readonly number[], t: number): number { return xs[${index}]; }`;
  const good = [
    item('Math.floor(Math.random() * xs.length)'),
    item('Math.floor(xs.length * Math.random())'),
    item('Math.floor(Math.random() * xs.length)', 'xs.length === 1'),
    item('Math.floor(t * xs.length)', 'xs.length > 0 && t >= 0 && t < 1'),
  ];
  for (const source of good) {
    const { verified, diagnostics } = await check(source);
    expect(diagnostics).toEqual([]);
    expect(verified).toEqual(['item']);
  }
  for (const [index, requires] of [
    ['Math.floor(t * xs.length)', 'xs.length === 0 && t === 0.5'],
    ['Math.floor(t * xs.length)', 'xs.length === 3 && t === 1'],
    ['Math.floor(t * xs.length)', 'xs.length === 3 && t === -0.5'],
    ['Math.floor(t * xs.length) + 1', 'xs.length === 4 && t === 0.75'],
    ['Math.floor(t * (xs.length + 1))', 'xs.length === 3 && t === 0.75'],
    ['Math.ceil(t * xs.length)', 'xs.length === 4 && t === 0.875'],
  ] as const) {
    const { verified, diagnostics } = await check(item(index, requires));
    expect(verified).toEqual([]);
    expect(diagnostics.map((d) => d.message).join()).toContain('Array index out of bounds');
  }
}, 120_000);

test('the bound below n holds at the ends of the range', async () => {
  const below = (t: string, claim: string) =>
    check(`/** @requires n >= 1 && ${t}
 * @ensures ${claim} */
export function below(t: number, n: int): int { return Math.floor(t * n); }`);
  expect((await below('t >= 0 && t < 1', 'result >= 0 && result < n')).verified).toEqual(['below']);
  expect((await below('t === 1 && n === 10', 'result < n')).verified).toEqual([]);
  expect((await below('t === 0.75 && n === 4', 'result < n - 1')).verified).toEqual([]);
  const largest = 1 - 2 ** -53;
  for (let k = 0; k <= 53; k++)
    for (const n of [2 ** k - 1, 2 ** k, 2 ** k + 1])
      if (n >= 1 && Number.isSafeInteger(n)) expect(Math.floor(largest * n)).toBeLessThan(n);
}, 120_000);

test('a call that returns its integer argument gives that integer', async () => {
  const verified = async (claim: string, given = 'Number.isInteger(x)') =>
    (
      await check(`/** @trusted
 * @ensures implies(${given}, result === x) */
function whole(x: number): number { return x || -0; }
/** @ensures ${claim} */
export function count(n: int, all: boolean): number {
  const kept = all ? 1 : whole(n);
  return kept > 0 ? kept : whole(0);
}`)
    ).verified;
  expect(await verified('result === (all ? 1 : Math.max(0, n))')).toEqual(['count']);
  expect(await verified('Number.isSafeInteger(result) && result >= 0')).toEqual(['count']);
  expect(await verified('result === (all ? 0 : Math.max(0, n))')).toEqual([]);
  // The contract leaves the sign of a zero open.
  expect(await verified('!Object.is(result, -0)')).toEqual([]);
  expect(await verified('Object.is(result, all ? 1 : Math.max(0, n))')).toEqual([]);
  // It says nothing about an integer here.
  expect(await verified('result === (all ? 1 : Math.max(0, n))', 'Number.isNaN(x)')).toEqual([]);
}, 60_000);

test('an index from such a call reads the same element', async () => {
  const report = (requires: string, value: string) =>
    check(
      `/** @trusted
 * @ensures Number.isInteger(result)
 * @ensures implies(Number.isSafeInteger(x), Number.isSafeInteger(result) && result === x) */
function toInteger(x: number): number { return Math.trunc(x); }
/** ${requires}
 * @ensures result.length === Math.min(xs.length, n === undefined ? 1 : Math.max(0, n))
 * @ensures forall(0, result.length, (i) => Object.is(result[i], xs[Math.max(0, xs.length - (n === undefined ? 1 : Math.max(0, n))) + i])) */
export function takeRight(xs: readonly number[], n?: int): readonly number[] {
  ${value}
  return xs.slice(from < 0 ? 0 : from);
}`,
      300_000,
    );
  const small = '@requires n === undefined || n >= xs.length - 9007199254740991';
  for (const value of [
    'const from: int = xs.length - (n === undefined ? 1 : toInteger(n));',
    'const from = n === undefined ? xs.length - 1 : xs.length - toInteger(n);',
  ]) {
    const { verified, diagnostics } = await report(small, value);
    expect(diagnostics).toEqual([]);
    expect(verified).toEqual(['takeRight']);
    // The difference can pass 2^53, and then it is rounded.
    expect((await report('', value)).verified).toEqual([]);
    const boundary = await report(small.replace('991', '992'), value);
    expect(boundary.verified).toEqual([]);
    expect(boundary.diagnostics[0]?.message).toBe('Conversion to int requires a safe integer');
    expect(boundary.diagnostics[0]?.counterexample).toBeDefined();
  }
}, 60_000);

test('a call that returns a length gives that integer', async () => {
  const verified = async (type: string, length: string, claim: string, value = 'len(v)') =>
    (
      await check(
        `/** @ensures result === ${length} */
function len(v: ${type}): number { return ${length}; }
/** @ensures ${claim} */
export function count(v: ${type}, w: ${type}): number { return ${value}; }`,
        50_000,
      )
    ).verified;
  for (const [type, length] of [
    ['string', 'v.length'],
    ['readonly number[]', 'v.length'],
    ['ReadonlySet<string>', 'v.size'],
  ] as const) {
    expect(await verified(type, length, `result >= 0 && result === ${length}`)).toEqual(['len', 'count']);
    expect(await verified(type, length, 'result > 0')).toEqual(['len']);
    expect(await verified(type, length, `result === ${length.replace('v', 'w')}`)).toEqual(['len']);
    // The contract leaves the sign of a zero open.
    expect(await verified(type, length, '!Object.is(result, -0)')).toEqual(['len']);
  }
  const sum = 'len(v) + len(w)';
  for (const type of ['string', 'readonly number[]']) {
    expect(await verified(type, 'v.length', 'result === v.length + w.length', sum)).toEqual(['len', 'count']);
    expect(await verified(type, 'v.length', 'result === v.length', sum)).toEqual(['len']);
  }
}, 60_000);

test('a test for a safe integer answers for the exact sum', async () => {
  const code = (body: string, params = 'a: int, b: int') => `/** @ensures result <= 9007199254740991 */
export function f(${params}): number { const A: float64 = a; ${body} }`;
  const array = 'xs: readonly number[], a: int';
  for (const source of [
    code('const r = xs.length + A; if (!Number.isSafeInteger(r)) return 0; const k: int = r; return k;', array),
    code('const r = xs.length - A; const k: int = Number.isSafeInteger(r) ? r : 0; return k;', array),
    code('const r = A + b; if (Number.isSafeInteger(r) && r > 0) { const k: int = r; return k; } return 0;'),
    code('const r = A + b; if (!Number.isSafeInteger(r)) return 0; const k: int = r; return k;'),
    code('const r = A - b; if (!Number.isSafeInteger(r)) return 0; const k: int = r; return k;'),
  ]) {
    const { verified, diagnostics } = await check(source);
    expect(diagnostics).toEqual([]);
    expect(verified).toEqual(['f']);
  }
  const max = 9007199254740991;
  const edge = async (a: number, b: number, claim: string) =>
    (
      await check(`/** @requires a === ${a} && b === ${b}
 * @ensures ${claim} */
export function edge(a: int, b: int): boolean { const A: float64 = a; return Number.isSafeInteger(A + b); }`)
    ).verified;
  for (const sign of [1, -1])
    for (const extra of [0, 1, 2]) {
      const safe = Number.isSafeInteger(sign * max + sign * extra);
      expect(safe).toBe(extra === 0);
      expect(await edge(sign * max, sign * extra, `result === ${safe}`)).toEqual(['edge']);
      expect(await edge(sign * max, sign * extra, `result === ${!safe}`)).toEqual([]);
    }
  const whole = await check(`/** @ensures result */
export function whole(a: int, b: int): boolean {
  const A: float64 = a;
  const r = A + b;
  return Number.isInteger(r) && Number.isFinite(r) && !Number.isNaN(r);
}`);
  expect(whole.verified).toEqual(['whole']);
}, 60_000);

test('evidence names the callee whose contract gives the integer', async () => {
  const file = join(dir, `input${count++}.ts`);
  writeFileSync(
    file,
    `import type { int } from '@verifyscript/core';
/** @trusted
 * @ensures result === x */
function whole(x: number): number { return x; }
/** @ensures result === n */
export function same(n: int): number { return whole(n); }`,
  );
  const report = await verifyWithEvidence([file]);
  expect(report.verified).toEqual(['same']);
  const goals = report.evidence.find(({ name }) => name === 'same')!.goals;
  expect(JSON.stringify(goals.map(({ support }) => support))).toContain('"whole"');
}, 60_000);

test('sums, differences and products of integers are finite whole numbers', async () => {
  const verified = async (value: string, claim: string) =>
    (
      await check(
        `/** @ensures ${claim} */
export function f(a: int, b: int, x: number, c: boolean): number { const A: number = a; return ${value}; }`,
        100_000,
      )
    ).verified;
  const whole = 'Number.isInteger(result) && Number.isFinite(result) && !Number.isNaN(result)';
  for (const value of ['A + b + a', 'A + b - b', '(A + b) + (A - b)', '-(A + b)', 'A * b - 3', '(c ? A + b - a : -0)'])
    expect(await verified(value, whole)).toEqual(['f']);
  for (const value of ['A + b + 0.5', 'A + b + x', '(A + b) / 2', '(c ? A + b - a : x)'])
    expect(await verified(value, 'Number.isInteger(result)')).toEqual([]);
  // A partial sum can be rounded, so neither its value nor its size is known.
  expect(await verified('A + b - b', 'result === a')).toEqual([]);
  expect(await verified('A + b + a', 'Number.isSafeInteger(result)')).toEqual([]);
  const max = 9007199254740991;
  expect(max + 2 - 2).not.toBe(max);
  // A product of many integers can be infinite.
  const power = (n: number) => Array(n).fill('A').join(' * ');
  expect(await verified(power(18), whole)).toEqual(['f']);
  expect(await verified(power(20), 'Number.isFinite(result)')).toEqual([]);
  expect((-max) ** 20).toBe(Infinity);
}, 120_000);

test.each([
  ['array: readonly number[]', 'array.length'],
  ['n: uint32', 'n'],
])(
  'an integer size bounded by %s can be subtracted exactly',
  async (arg, length) => {
    const run = (claim: string) =>
      check(`import type { uint32 } from '@verifyscript/core';
/** @requires Number.isInteger(size) && 0 <= size && size <= ${length}
 * @ensures ${claim} */
export function rest(${arg}, size: number): number { return ${length} - size; }`);
    const result = await run(`result <= ${length} && 0 <= result && Number.isInteger(result)`);
    expect(result.diagnostics).toEqual([]);
    expect(result.verified).toEqual(['rest']);
    const bad = await run(`result < ${length}`);
    expect(bad.diagnostics[0]).toMatchObject({ message: 'Postcondition failed', counterexample: { size: '0' } });
  },
  60_000,
);

test.each([
  ['0 < size && size < 1 && size <= array.length', 'Number.isInteger(result)'],
  ['Number.isInteger(size) && 0 <= size', '0 <= result'],
  ['Number.isInteger(size) && size <= array.length', 'result <= array.length'],
])(
  'a difference can violate its bound with only %s',
  async (requires, claim) => {
    const bad = await check(`/** @requires ${requires}
 * @ensures ${claim} */
export function rest(array: readonly number[], size: number): number { return array.length - size; }`);
    expect(bad.verified).toEqual([]);
    expect(bad.diagnostics[0]?.message).toBe('Postcondition failed');
  },
  60_000,
);

test('the endpoints at 2^53 are exact summands but unsafe comparison bounds', async () => {
  const report = await check(
    `/** @requires n >= 1
 * @ensures result <= 0 */
export function negative(n:int):int { return n + -9007199254740992; }
/** @requires n >= 1
 * @ensures result >= 0 */
export function positive(n:int):int { return 9007199254740992 - n; }
/** @requires n === 1
 * @ensures result > 9007199254740992 */
export function wrong(n:int):number { return n + 9007199254740992; }
/** @requires n === 1
 * @ensures result < -9007199254740992 */
export function wrongNegative(n:int):number { return -9007199254740992 - n; }`,
    300_000,
  );
  expect(report.verified).toEqual(['negative', 'positive']);
  expect(report.diagnostics.map((d) => d.message)).toEqual(['Postcondition failed', 'Postcondition failed']);
});

test('nonnegative integer sums can eventually overflow binary64', async () => {
  const file = join(dir, 'overflow.ts');
  // Start at 2^53. The 971st doubling reaches 2^1024, which rounds to Infinity.
  const additions = Array.from({ length: 971 }, (_, i) => `const x${i + 1} = x${i} + x${i};`).join('\n');
  const run = (negate: string) => {
    writeFileSync(
      file,
      `/** @ensures ${negate}Number.isFinite(result) && ${negate}Number.isInteger(result) */
export function double(): number {
  const x0 = 4503599627370496 + 4503599627370496;
  ${additions}
  return x971;
}`,
    );
    return verify([file], { numericMode: 'float64', queryResourceLimit: 100_000 });
  };
  expect((await run('!')).verified).toEqual(['double']);
  expect((await run('')).diagnostics.map((d) => d.message)).toEqual(['Postcondition failed']);
});
