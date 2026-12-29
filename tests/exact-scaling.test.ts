import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const directory = mkdtempSync(join(tmpdir(), 'verifyscript-scaling-'));
afterAll(() => rmSync(directory, { force: true, recursive: true }));
let id = 0;
function check(source: string, extension = '.vts') {
  const file = join(directory, 'case' + ++id + extension);
  writeFileSync(file, source);
  return verify([file], { numericMode: 'mixed' });
}
// Unsafe integers need exponent notation in mixed mode.
const literal = (x: number) =>
  Object.is(x, -0) ? '-0' : Number.isFinite(x) && !Number.isSafeInteger(x) ? x.toExponential() : String(x);
// Powers of two at or above 2^53 need an exact hexadecimal literal in mixed mode.
const power = (k: number) => (k >= 53 ? '0x' + (2n ** BigInt(k)).toString(16) : literal(2 ** k));

test('verifies exact power-of-two scaling and float32 identities', async () => {
  const report = await check(`
    export function half(a: int): boolean ensures result; { return a / 2 * 2 === a; }
    export function quarter(a: int): boolean ensures result; { return Object.is(a / 4 * 2 * 2, a) && a * 0.5 * 2 === a && 2 * (a / 2) === a; }
    export function order(a: int): boolean requires a > 0; ensures result; { return a / 2 < a && Number.isInteger(a / 2) === (a % 2 === 0); }
    export function fround(a: float32): float32 ensures Object.is(result, a); { return Math.fround(a * 1); }
    export function frounds(a: float32): boolean ensures result; { return Object.is(Math.fround(Math.fround(a)), a); }
  `);
  expect(report.diagnostics).toEqual([]);
  expect(report.verified.toSorted()).toEqual(['fround', 'frounds', 'half', 'order', 'quarter']);
}, 60_000);

test('rejects inexact scaling and float32 sums', async () => {
  const report = await check(`
    export function float(a: float64): boolean requires Number.isFinite(a); ensures result; { return a / 2 * 2 === a; }
    export function wrong(a: int): boolean ensures result; { return a / 2 * 4 === a; }
    export function sign(): boolean ensures result; { return Object.is(-0 / 2 * 2, 0); }
    export function safe(a: int): boolean ensures result; { return Number.isSafeInteger(a / 2 * 4); }
    export function sum(a: float32, b: float32): boolean ensures result; { return Math.fround(a + b) === a + b; }
  `);
  expect(report.verified).toEqual([]);
  expect(Object.fromEntries(report.diagnostics.map((d) => [d.line, d.message]))).toEqual({
    2: 'Postcondition failed',
    3: 'Postcondition failed',
    4: 'Postcondition failed',
    5: 'Postcondition failed',
    6: 'Postcondition failed',
  });
  // Only halving a value below 2^-1021 can round.
  expect(Math.abs(Number(report.diagnostics[0]!.counterexample?.a))).toBeLessThan(2 ** -1021);
}, 60_000);

test('verifies a binary search over binary64 elements and rejects a NaN target', async () => {
  const source = readFileSync('examples/search.js', 'utf8')
    .replace(' * @numeric int\n', '')
    .replace(' * @ensures 0 <=', ' * @requires !Number.isNaN(target)\n * @ensures 0 <=');
  expect(await check(source, '.js')).toMatchObject({ diagnostics: [], verified: ['lowerBound'] });
  const report = await check(source.replace(' * @requires !Number.isNaN(target)\n', ''), '.js');
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.map((d) => d.message)).toEqual(['Loop invariant not preserved']);
}, 60_000);

// Compare scaled values with Node, including exponents past the exact range,
// overflow, subnormal underflow, both zeros, NaN and infinities.
test('matches Node on scaled values', async () => {
  const big = 2 ** 53 - 1;
  const bases = [0, -0, 1, -1, 3, -7, 2 ** 31, -(2 ** 31) - 1, 2 ** 52 + 1, big, -big];
  let seed = 172;
  const random = () => {
    seed = (seed * 1103515245 + 12345) % 2 ** 31;
    return seed;
  };
  for (let i = 0; i < 6; i++) bases.push(Math.round((random() / 2 ** 31 - 0.5) * 2 ** (random() % 54)));
  const exponents = [-1074, -1000, -65, -64, -53, -1, 0, 1, 2, 31, 53, 64, 65, 1000];
  const chain = (a: number) => {
    // The first step divides, so integer operands become binary64.
    const k1 = Math.max(exponents[random() % exponents.length]!, -1022);
    const k2 = Math.max(Math.min(exponents[random() % exponents.length]!, 1023), -1022);
    const multiply = random() % 2 === 0;
    const first = k1 >= 0 ? `/ ${power(Math.min(k1, 1023))}` : `* ${power(k1)}`;
    const value = k1 >= 0 ? a / 2 ** Math.min(k1, 1023) : a * 2 ** k1;
    return {
      code: `(${literal(a)}) ${first} ${multiply ? '*' : '/'} ${power(k2)}`,
      value: multiply ? value * 2 ** k2 : value / 2 ** k2,
    };
  };
  const lines: string[] = [];
  const truth = (code: string, value: boolean) => (value ? code : `!(${code})`);
  for (const [i, a] of bases.entries()) {
    const checks: string[] = [];
    for (let j = 0; j < 4; j++) {
      const u = chain(a);
      const v = chain(bases[random() % bases.length]!);
      checks.push(
        `Object.is(${u.code}, ${literal(u.value)})`,
        truth(`${u.code} === ${v.code}`, u.value === v.value),
        truth(`${u.code} < ${v.code}`, u.value < v.value),
        truth(`${u.code} <= ${v.code}`, u.value <= v.value),
        truth(`Object.is(${u.code}, ${v.code})`, Object.is(u.value, v.value)),
        truth(`Number.isInteger(${u.code})`, Number.isInteger(u.value)),
        truth(`Number.isSafeInteger(${u.code})`, Number.isSafeInteger(u.value)),
        truth(`${u.code} === ${literal(a)}`, u.value === a),
      );
    }
    lines.push(`export function p${i}(): boolean ensures result; { return ${checks.join(' && ')}; }`);
  }
  // Safe-integer boundaries after scaling up.
  const edges = [2 ** 52, 2 ** 52 - 1, 2 ** 51, 2 ** 51 - 1].flatMap((a) => [a, -a]);
  const safe = edges.flatMap((a) =>
    [4, 8].map((f) => truth(`Number.isSafeInteger((${a}) / 2 * ${f})`, Number.isSafeInteger((a / 2) * f))),
  );
  lines.push(`export function safe(): boolean ensures result; { return ${safe.join(' && ')}; }`);
  for (const [i, x] of ['NaN', 'Infinity', '-Infinity', '-0', '5e-324', '1.7976931348623157e+308'].entries()) {
    const value = Number(x);
    const same = (code: string) => (Number.isNaN(value) ? `Number.isNaN(${code})` : `Object.is(${code}, ${x})`);
    const scaled = literal((value * 2) / 2);
    lines.push(
      `export function u${i}(): boolean ensures result; { return ${same(`(${x}) * 1`)} && ${same(`1 * (${x})`)} && ${same(`(${x}) / 1`)} && ${Number.isNaN(value) ? `Number.isNaN((${x}) * 2 / 2)` : `Object.is((${x}) * 2 / 2, ${scaled})`}; }`,
    );
  }
  const report = await check(lines.join('\n'));
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toHaveLength(lines.length);
}, 120_000);
