import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const directory = mkdtempSync(join(tmpdir(), 'verifyscript-restated-'));
afterAll(() => rmSync(directory, { force: true, recursive: true }));

// Z3 can take millions of steps for the bits of these. Each needs an easier form of the query, or simple values.
const cases: [name: string, source: string, wrong: [from: string, to: string]][] = [
  [
    'the sign of a difference',
    `export function width(low: float64, high: float64): float64
  requires low <= high && Number.isFinite(low) && Number.isFinite(high);
  ensures result >= 0;
{ return high - low; }`,
    ['result >= 0', 'result > 0'],
  ],
  [
    'the sign of a square root of integers',
    `export function length(x: int, y: int): float64
  requires -1000 <= x && x <= 1000 && -1000 <= y && y <= 1000;
  ensures result >= 0;
{ return Math.sqrt(x * x + y * y); }`,
    ['result >= 0', 'result > 0'],
  ],
  [
    'the order of the arguments',
    `export function clamp(x: float64, low: float64, high: float64): float64
  requires low <= high && !Number.isNaN(x);
  ensures low <= result && result <= high;
{ return Math.min(high, Math.max(low, x)); }`,
    ['low <= result &&', 'low < result &&'],
  ],
  [
    'a query about bits alone',
    `export function add(x: float64): float64
  ensures result === (x | 0) + 0.5;
{ return (x | 0) + 0.5; }`,
    ['+ 0.5;\n', '+ 0.25;\n'],
  ],
  [
    'an input for a precondition with a sum',
    `export function next(x: float64): int
  requires x + 1 === 2;
  ensures result === 0;
{ return 0; }`,
    ['result === 0', 'result === 1'],
  ],
  [
    'a claim for one value of an argument',
    `export function rest(xs: readonly float64[], a: float64): readonly float64[]
  ensures implies(xs.length === 3 && a === -1.5, result.length === 1);
{ return xs.slice(a); }`,
    ['result.length === 1', 'result.length === 2'],
  ],
  [
    'an integer that is not a fraction',
    `export function fraction(x: int | null): int
  requires x === null || !(x <= 0.25 && x >= 0.25);
  ensures result === 0;
{ return 0; }`,
    ['result === 0', 'result === 1'],
  ],
];

test.each(cases)(
  'few steps decide %s',
  async (_, source, [from, to]) => {
    expect(source).toContain(from);
    for (const [name, text] of [
      ['right.vts', source],
      ['wrong.vts', source.replace(from, to)],
    ] as const) {
      const file = join(directory, name);
      writeFileSync(file, text);
      let steps = 0;
      const { verified, diagnostics } = await verify([file], {
        onQuery(query) {
          // The search for a simpler counterexample has a limit of its own.
          if (query.strategy !== 'simplify') steps += query.resources;
        },
      });
      expect(diagnostics.map((d) => [d.message, !!d.counterexample])).toEqual(
        name === 'right.vts' ? [] : [['Postcondition failed', true]],
      );
      expect(verified).toHaveLength(name === 'right.vts' ? 1 : 0);
      expect(steps, name).toBeLessThan(600_000);
    }
  },
  60_000,
);

// The limit is 8 million steps, and with a quotient in bits the numbering of the terms decided whether that was enough.
test('a test for -0 by its reciprocal takes few steps', async () => {
  const source = `const INFINITY = 1 / 0;
/** @ensures implies(Number.isSafeInteger(value) && !Object.is(value, -0), result === String(value))
 * @ensures implies(Object.is(value, -0), result === '-0') */
export function toKey(value: any): any {
  if (typeof value === 'string' || typeof value === 'symbol') return value;
  const result = value + '';
  return result == '0' && 1 / +value == -INFINITY ? '-0' : result;
}`;
  const file = join(directory, 'key.ts');
  for (const [text, verified] of [
    [source, ['toKey']],
    [source.replace("result === '-0'", "result === '0'"), []],
    [source.replace('== -INFINITY', '== INFINITY'), []],
  ] as const) {
    writeFileSync(file, text);
    let steps = 0;
    const report = await verify([file], {
      onQuery(query) {
        if (query.strategy !== 'simplify') steps += query.resources;
      },
    });
    expect(report.verified).toEqual(verified);
    expect(report.diagnostics.map((d) => d.message)).toEqual(
      verified.length ? [] : [expect.stringContaining('Postcondition failed')],
    );
    expect(steps).toBeLessThan(1_500_000);
  }
}, 60_000);

test('Recharts unit conversion preserves NaN for each nonzero finite rate', async () => {
  const file = join(directory, 'units.ts');
  const source = `import type {float64} from '@verifyscript/core';
type Unit = 'cm' | 'mm' | 'pt' | 'pc' | 'in' | 'Q' | 'px';
const rates:Record<Unit,number> = {
  cm:96/2.54, mm:96/25.4, pt:96/72, pc:96/6, in:96, Q:96/(2.54*40), px:1
};
/** @ensures Number.isNaN(value) === Number.isNaN(result) */
export function convertToPx(value:float64,unit:Unit):float64 {
  return value * rates[unit];
}`;
  writeFileSync(file, source);
  expect(await verify([file])).toMatchObject({ verified: ['convertToPx'], diagnostics: [] });
  writeFileSync(file, source.replace('px:1', 'px:0'));
  expect((await verify([file])).diagnostics[0]?.message).toBe('Postcondition failed');
});

test('IES interpolation retains its endpoint proofs without classifying the product', async () => {
  const file = join(directory, 'profile.ts');
  writeFileSync(
    file,
    `/**
 * @ensures t !== 0 || !Number.isFinite(b - a) || result === a
 * @ensures a !== b || !Number.isFinite(a) || !Number.isFinite(t) || result === a
 */
function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}`,
  );
  expect(await verify([file])).toMatchObject({ verified: ['lerp'], diagnostics: [] });
});

test('a weighted match preserves the unit interval and a zero running score', async () => {
  const file = join(directory, 'score.ts');
  writeFileSync(
    file,
    `/**
 * @requires 0 <= total && total <= 1 && 0 <= score && score <= 1
 * @requires (weight === null || (0 <= weight && weight <= 1)) && 0 <= norm && norm <= 1
 * @ensures 0 <= result && result <= 1
 * @ensures total !== 0 || result === 0
 */
export function combine(total: number, score: number, weight: number | null, norm: number) {
  const base = score === 0 && weight ? Number.EPSILON : score;
  const factor = Math.pow(base, (weight || 1) * norm);
  /** @assert 0 <= factor && factor <= 1 */
  return total * factor;
}`,
  );
  expect(await verify([file])).toMatchObject({ verified: ['combine'], diagnostics: [] });
});

test('an upper bound on each factor alone allows two negatives to exceed one', async () => {
  const file = join(directory, 'negative.ts');
  writeFileSync(
    file,
    `/**
 * @requires x === -2 && y === -2
 * @ensures 1 >= result
 */
export function multiply(x: number, y: number) { return x * y; }`,
  );
  expect((await verify([file])).diagnostics[0]?.message).toBe('Postcondition failed');
});

// The circuits of the square roots took all the memory of Z3, because the arguments of an unknown function need them.
test('an angle between two square roots needs little memory', async () => {
  const file = join(directory, 'angle.js');
  const source = `/**
 * @param {number} a
 * @returns {number}
 * @requires 0 <= a && a <= 1
 * @ensures !Number.isNaN(result)
 */
export function centralAngle(a) {
  const halfAngle = Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  /** @assert -4 < halfAngle && halfAngle < 4 */
  return 2 * halfAngle;
}`;
  writeFileSync(file, source);
  expect(await verify([file], { isolated: true })).toMatchObject({ verified: ['centralAngle'], diagnostics: [] });
  writeFileSync(file, source.replace('-4 < halfAngle', '4 < halfAngle'));
  const { verified, diagnostics } = await verify([file], { isolated: true });
  expect(verified).toEqual([]);
  expect(diagnostics).toMatchObject([{ message: 'Assertion failed', counterexample: { a: '1' } }]);
}, 60_000);

test('rounding each scaled component of a zero vector preserves zero', async () => {
  const file = join(directory, 'vector.js');
  const source = `/**
 * @param {Array<number>} color
 * @return {number}
 * @requires color.length >= 4
 * @ensures implies(color[0] === 0 && color[1] === 0 && color[2] === 0 && color[3] === 0, result === 0)
 */
export function colorDecodeId(color) {
  let id = 0;
  const radix = 256;
  const mult = radix - 1;
  id += Math.round(color[0] * radix * radix * radix * mult);
  id += Math.round(color[1] * radix * radix * mult);
  id += Math.round(color[2] * radix * mult);
  id += Math.round(color[3] * mult);
  return id;
}`;
  writeFileSync(file, source);
  let steps = 0;
  const report = await verify([file], {
    isolated: true,
    onQuery(query) {
      steps += query.resources;
    },
  });
  expect(steps).toBeLessThan(1_000_000);
  expect(report).toMatchObject({ verified: ['colorDecodeId'], diagnostics: [] });
  // A single product can give -0. The bounds must include both signs.
  writeFileSync(
    file,
    `/**
 * @param {number} x
 * @returns {number}
 * @requires x === 0
 * @ensures Object.is(result, 0)
 */
export function roundOne(x) { return Math.round(x * 255); }`,
  );
  const wrong = await verify([file], { isolated: true });
  expect(wrong.diagnostics).toMatchObject([{ message: 'Postcondition failed', counterexample: expect.any(Object) }]);
}, 60_000);
