import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import type { QueryTiming } from '../packages/core/src/index.js';
import { verify } from '../packages/core/src/verify.js';

const directory = mkdtempSync(join(tmpdir(), 'verifyscript-rounded-'));
afterAll(() => rmSync(directory, { force: true, recursive: true }));

const cross = '(p.x - v[k - 1].x) * (v[k].y - v[k - 1].y) + (p.y - v[k - 1].y) * (v[k - 1].x - v[k].x)';

// Each proof follows from the order of the operands and the results, without the bits of the rounded operations. The
// second claim is false for an input that rounding, an underflow or an infinity makes easy to miss.
const cases: [name: string, source: string, wrong: [from: string, to: string], message?: string][] = [
  [
    'a quotient with a default is no NaN',
    `/**
 * @ensures !Number.isNaN(result)
 */
export function ratio(a: number, b: number): number {
  return a / b || 0;
}`,
    ['!Number.isNaN(result)', 'Number.isFinite(result)'],
  ],
  [
    'a number divided by itself is 1',
    `/**
 * @requires 1 <= now && now <= 1000
 * @ensures implies(last === 0, result === 1)
 */
export function frames(last: number, now: number): number {
  return now / (last || now);
}`,
    ['1 <= now', '0 <= now'],
  ],
  [
    'a part of a whole is at most 1',
    `/**
 * @requires 0 <= part && part <= whole && 1 <= whole && whole <= 1000000
 * @ensures 0 <= result && result <= 1
 */
export function share(part: number, whole: number): number {
  return part / whole;
}`,
    ['result <= 1', 'result < 1'],
  ],
  [
    'a quotient of integers is at most 1',
    `import type { int } from '@verifyscript/core';
/**
 * @requires 0 <= part && part <= whole && 1 <= whole && whole <= 1000000
 * @ensures 0 <= result && result <= 1
 */
export function share(part: int, whole: int): number {
  return part / whole;
}`,
    ['result <= 1', 'result < 1'],
  ],
  [
    'a weighted average keeps the sign',
    `/**
 * @requires 0 <= a && a <= 1000 && 0 <= b && b <= 1000 && 0 <= t && t <= 1
 * @ensures result >= 0
 */
export function mix(a: number, b: number, t: number): number {
  return t * Math.min(a, b) + (1 - t) * Math.max(a, b);
}`,
    ['result >= 0', 'result > 0'],
  ],
  [
    'a fraction of a length is at most the length',
    `/**
 * @requires 0 <= last && last <= 1000 && 0 <= p && p <= 1
 * @ensures 0 <= result && result <= last
 */
export function position(last: number, p: number): number {
  return last * p;
}`,
    ['result <= last', '(result > 0 || last * p === 0 && (last === 0 || p === 0))'],
  ],
  [
    'a side is at most the diagonal',
    `/**
 * @requires 1e-150 <= x && x <= 1000 && 0 <= y && y <= 1000
 * @ensures 0 <= result && result <= 1
 */
export function part(x: number, y: number): number {
  return x / Math.sqrt(x * x + y * y);
}`,
    // The square of a smaller number underflows.
    ['1e-150 <= x', '0 < x'],
  ],
  [
    'a component of a unit vector is from -1 to 1',
    `/**
 * @requires Math.abs(x) >= 1 && Math.abs(x) <= 1000 && Math.abs(y) <= 1000 && Math.abs(z) <= 1000
 * @ensures -1 <= result && result <= 1
 */
export function component(x: number, y: number, z: number): number {
  return x / Math.sqrt(y * y + x * x + z * z);
}`,
    ['Math.abs(x) >= 1', 'Math.abs(x) >= 0'],
  ],
  [
    'a quotient keeps the sign',
    `/**
 * @requires 0 <= distance && 0 < time && time <= 1
 * @ensures result >= 0
 */
export function speed(distance: number, time: number): number {
  return distance / time;
}`,
    ['0 < time', '0 <= time'],
  ],
  [
    'the operands of a polynomial give its range',
    `/**
 * @requires 0 <= t && t <= 1
 * @ensures result > 0
 */
export function density(t: number): number {
  return Math.exp(((0.17 * t - 0.82) * t + 1.48) * t - 1.13);
}`,
    ['result > 0', 'result > 1'],
  ],
];
test.each(cases)('%s', async (name, source, [from, to]) => {
  const file = join(directory, `${cases.findIndex(([known]) => known === name)}.ts`);
  writeFileSync(file, source);
  expect(await verify([file])).toMatchObject({ verified: [expect.any(String)], diagnostics: [] });
  expect(source).toContain(from);
  writeFileSync(file, source.replace(from, to));
  const { verified, diagnostics } = await verify([file]);
  expect(verified).toEqual([]);
  expect(diagnostics).toMatchObject([{ message: 'Postcondition failed', counterexample: expect.any(Object) }]);
});

const bounded: [name: string, source: string, wrong: [from: string, to: string], counterexampleMs?: number][] = [
  [
    'a number divided by an equal one is 1',
    `/**
 * @param {number} x
 * @param {number} y
 * @returns {number}
 * @requires 0 <= x && x <= 1e6 && 1e-6 <= y && y <= 1e6
 * @ensures implies(x === y, result === 1)
 */
export function ratio(x, y) {
  return x / y;
}`,
    ['1e-6 <= y', '0 <= y'],
  ],
  [
    'half a sum is the midpoint',
    `/**
 * @param {number} min
 * @param {number} max
 * @returns {number}
 * @requires -1e9 <= min && min <= max && max <= 1e9
 * @ensures withinMidpoint(result, min, max, 1e-6)
 */
export function middle(min, max) {
  return (min + max) / 2;
}`,
    ['/ 2', '/ 3'],
  ],
  [
    'an interpolation reaches its end up to rounding',
    `/**
 * @param {number} value
 * @param {number} limit
 * @param {number} part
 * @returns {number}
 * @requires Math.abs(value) <= 1e6 && Math.abs(limit) <= 1e6
 * @ensures implies(part === 1, Math.abs(result - limit) <= 0.000001)
 */
export function pullBack(value, limit, part) {
  return value - (value - limit) * part;
}`,
    ['part === 1', 'part <= 1'],
  ],
  [
    'a length is at least that of one coordinate',
    `/**
 * @param {number} x
 * @param {number} y
 * @returns {number}
 * @requires Math.abs(x) <= 1e6 && Math.abs(y) <= 1e6
 * @ensures implies(Math.abs(x) >= 1, result >= 1)
 */
export function length(x, y) {
  return Math.sqrt(x * x + y * y);
}`,
    ['result >= 1', 'result > 1'],
  ],
  [
    'a weighted average is at most the largest value, up to rounding',
    `/**
 * @param {number} a
 * @param {number} b
 * @param {number} t
 * @returns {number}
 * @requires 0 <= a && a <= 1000 && 0 <= b && b <= 1000 && 0 <= t && t <= 1
 * @ensures result <= 1000.0000000000005
 */
export function mix(a, b, t) {
  return t * a + (1 - t) * b;
}`,
    ['result <= 1000.0000000000005', 'result <= 0.5'],
  ],
  [
    'a difference of rounded quotients is a whole number',
    `/**
 * @param {number} min
 * @param {number} max
 * @param {number} size
 * @returns {number}
 * @requires 1 <= size && size <= 100 && 0 <= min && min <= max && max <= 1000
 * @ensures Number.isInteger(result)
 */
export function steps(min, max, size) {
  return Math.ceil(max / size) - Math.floor(min / size);
}`,
    ['1 <= size', '0 <= size'],
  ],
  [
    'a difference of halves keeps the order',
    `/**
 * @param {number} a
 * @param {number} b
 * @returns {number}
 * @requires 0 <= b && b <= a && a <= 1000
 * @ensures result >= 0
 */
export function halfDifference(a, b) {
  return a / 2 - b / 2;
}`,
    ['result >= 0', 'result > 0'],
  ],
  [
    'a random whole number stays in its range',
    `/**
 * @param {number} random
 * @param {number} min
 * @param {number} max
 * @returns {number}
 * @requires random >= 0 && random <= 0.9999999998
 * @requires Number.isInteger(min) && Number.isInteger(max) && min >= 0 && min <= max && max <= 59
 * @ensures min <= result && result <= max
 */
export function pick(random, min, max) {
  return Math.floor(random * (max - min + 1)) + min;
}`,
    ['random <= 0.9999999998', 'random <= 1'],
  ],
  [
    'Math.random gives a whole number in a range',
    `/**
 * @param {number} min
 * @param {number} max
 * @returns {number}
 * @requires Number.isInteger(min) && Number.isInteger(max) && min >= -1000 && min <= max && max <= 1000
 * @ensures min <= result && result <= max
 */
export function pickRandom(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}`,
    ['result <= max', 'result < max'],
  ],
  [
    'a sum of rounded values is whole and finite',
    `/**
 * @param {number} a
 * @param {number} b
 * @returns {number}
 * @requires Math.abs(a) <= 1e6 && Math.abs(b) <= 1e6
 * @ensures Number.isSafeInteger(result)
 */
export function total(a, b) {
  return Math.floor(a / 3) + Math.trunc(b / 7) - Math.ceil(a);
}`,
    ['Math.trunc(b / 7)', 'b / 7'],
  ],
  [
    'a cosine has its limits for a finite angle',
    `/**
 * @param {number} t
 * @returns {number}
 * @requires 0 <= t && t <= 1
 * @ensures 0 <= result && result <= 2
 */
export function easeInSine(t) {
  return 1 - Math.cos(t * (Math.PI / 2));
}`,
    ['result <= 2', 'result <= 0.5'],
    // Finding a floating-point witness can exceed the default CPU budget on CI.
    60_000,
  ],
  [
    'a power of 2 has a lower limit',
    `/**
 * @param {number} t
 * @returns {number}
 * @requires 0 <= t && t <= 1
 * @ensures result >= -0.001
 */
export function easeInExpo(t) {
  return (Math.pow(2, 10 * t) - 1) / 1023;
}`,
    ['result >= -0.001', 'result <= 0.5'],
  ],
];
test.each(bounded)('%s, with and without --isolated', async (_, source, [from, to], counterexampleMs) => {
  const file = join(directory, 'bounded.js');
  expect(source).toContain(from);
  for (const isolated of [false, true]) {
    writeFileSync(file, source);
    expect(await verify([file], { isolated })).toMatchObject({ verified: [expect.any(String)], diagnostics: [] });
    writeFileSync(file, source.replace(from, to));
    const { verified, diagnostics } = await verify([file], {
      isolated,
      ...(counterexampleMs && { queryTimeoutMs: counterexampleMs }),
    });
    expect(verified).toEqual([]);
    expect(diagnostics).toMatchObject([{ message: 'Postcondition failed', counterexample: expect.any(Object) }]);
  }
});

const inLoops: typeof cases = [
  [
    'the elements of arrays compare like two numbers',
    `/**
 * @param {readonly number[]} a
 * @param {readonly number[]} b
 * @returns {number}
 * @requires a.length === 2 && b.length === 2
 * @ensures (result < 0) === (a[0] < b[0])
 */
export function compareFirst(a, b) {
  return a[0] - b[0];
}`,
    // Infinity - Infinity is NaN.
    ['(result < 0) === (a[0] < b[0])', '(result <= 0) === (a[0] <= b[0])'],
    'Postcondition failed',
  ],
  [
    'a product of the elements of an array keeps its sign',
    `/**
 * @param {readonly number[]} xs
 * @returns {number}
 * @requires xs.every((v) => v > 0 && Number.isFinite(v))
 * @ensures result >= 0
 */
export function product(xs) {
  let total = 1;
  /**
   * @invariant 0 <= i && i <= xs.length
   * @invariant total >= 0
   * @decreases xs.length - i
   */
  for (let i = 0; i < xs.length; i++) {
    total = total * xs[i];
  }
  return total;
}`,
    // The product can underflow.
    ['total >= 0', 'total > 0'],
    'Loop invariant not preserved',
  ],
  [
    'a loop over the edges of a polygon keeps what it tests',
    `/**
 * @param {readonly {x: number, y: number}[]} v
 * @param {{x: number, y: number}} p
 * @returns {boolean}
 * @ensures implies(result, forall(1, v.length, (k) => !(${cross} > 0)))
 */
export function insideAll(v, p) {
  /**
   * @invariant 1 <= i
   * @invariant forall(1, i, (k) => implies(k < v.length, !(${cross} > 0)))
   */
  for (let i = 1; i < v.length; i++) {
    if (${cross.replaceAll('k', 'i')} > 0) return false;
  }
  return true;
}`,
    ['return false', 'return true'],
  ],
];
test.each(inLoops)('%s', async (_, source, [from, to], message) => {
  const file = join(directory, 'loop.js');
  writeFileSync(file, source);
  expect(await verify([file], { isolated: true })).toMatchObject({ verified: [expect.any(String)], diagnostics: [] });
  expect(source).toContain(from);
  writeFileSync(file, source.replace(from, to));
  const { verified, diagnostics } = await verify([file], { isolated: true });
  expect(verified).toEqual([]);
  expect(diagnostics[0]!.message).toMatch(message ?? /./);
});

test.each([true, false])(
  'an element stays the same when a calculated one is added behind it, isolated: %s',
  async (isolated) => {
    const file = join(directory, 'breaks.js');
    const source = `/**
 * @param {number} min
 * @param {number} max
 * @param {int} count
 * @returns {readonly number[]}
 * @requires Number.isFinite(min) && Number.isFinite(max) && 1 <= count && count <= 1000000
 * @ensures result.length === count && result[0] === min
 */
export function breaks(min, max, count) {
  const all = [min];
  const size = (max - min) / count;
  /**
   * @invariant 1 <= i && i <= count && all.length === i
   * @invariant all[0] === min
   * @decreases count - i
   */
  for (let i = 1; i < count; i++) {
    all.push(all[0] + size * i);
  }
  return all;
}`;
    let steps = 0;
    const onQuery = ({ message, resources }: QueryTiming) => {
      if (message.startsWith('Loop invariant not preserved')) steps += resources;
    };
    writeFileSync(file, source);
    expect(await verify([file], { isolated, onQuery })).toEqual({ verified: ['breaks'], diagnostics: [] });
    expect(steps).toBeLessThan(5_000_000);
    writeFileSync(file, source.replace('all[0] === min', 'all[i - 1] === min'));
    const { verified, diagnostics } = await verify([file], { isolated });
    expect(verified).toEqual([]);
    expect(diagnostics[0]!.message).toMatch('Loop invariant not preserved');
  },
  120_000,
);

// Each claim is false for one of the values at the edge of a rule: NaN, an infinity, -0, or an exponent whose power
// underflows or overflows.
test.each([
  ['the power of -1075 is 0', '!Number.isNaN(t)', 't <= 0', 'Math.pow(2, t)', 'result > 0'],
  ['the power of 1024 is infinite', 't >= 0', 't <= 1024', 'Math.pow(2, t)', 'Number.isFinite(result)'],
  ['the power of NaN is NaN', '!(t < 0)', '!(t > 1)', 'Math.pow(2, t)', 'result > 0.5'],
  ['the power of -0 is 1', 't >= 0', 't <= 1', 'Math.pow(2, t)', 'result > 1'],
  ['the cosine of an infinite angle is NaN', '0 <= t', 't <= 1.5e308', '1 - Math.cos(t * 2)', 'result <= 2'],
  ['the cosine of NaN is NaN', '!(t < 0)', '!(t > 1)', '1 - Math.cos(t * 2)', 'result <= 2'],
  ['the condition is false for NaN', '!(t > 1)', 'implies(t <= 1, 1 <= u && u <= 2)', 'u / 3 + t * 0', 'result <= 1'],
  ['the square underflows', 't === 7.916116223513856e-155', 'u === 0', 't / Math.sqrt(t * t + u * u)', 'result <= 1'],
  [
    'the factor can be 1',
    '0 <= t && t <= 1',
    'Number.isInteger(u) && 1 <= u && u <= 59',
    'Math.floor(t * u)',
    'result < u',
  ],
  ['2 ** 53 + 1 rounds down', 'Number.isInteger(t) && 1 <= t', 't <= 9007199254740992', 't + 1', 'result > t'],
  ['the condition is open', '0 <= t && t <= 1', 'implies(t < 1, 1 <= u && u <= 2)', 'u / 3 + t * 0', 'result <= 1'],
  ['no case is excluded', '0 <= t && t <= 1', '(t > 0 || 1 <= u && u <= 2)', 'u / 3 + t * 0', 'result <= 1'],
])('a claim at the edge of a rule stays refused: %s', async (_, first, second, value, claim) => {
  const file = join(directory, 'edge.js');
  for (const isolated of [false, true]) {
    writeFileSync(
      file,
      `/**
 * @param {number} t
 * @param {number} u
 * @returns {number}
 * @requires ${first}
 * @requires ${second}
 * @ensures ${claim}
 */
export function edge(t, u) {
  return ${value};
}`,
    );
    const { verified, diagnostics } = await verify([file], { isolated });
    expect(verified).toEqual([]);
    // The solver judged it, so it is not refused for its form.
    expect(diagnostics[0]!.message).toMatch(/^(Postcondition|Precondition|Inconclusive)/);
  }
});
