import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verifyWithAssumptions } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'rattle-jsdoc-domains-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
function check(text: string, ext = 'js') {
  const file = join(dir, 'domains.' + ext);
  writeFileSync(file, text);
  return verifyWithAssumptions([file]);
}

test('checks integer domains at entry, return and verified calls', async () => {
  const report = await check(`
    /**
     * @param {uint8} x
     * @returns {uint32}
     * @ensures result >= 1 && result <= 256
     */
    function next(x) { return x + 1; }
    /** @returns {NonNegativeInteger} */
    function ok() { return next(255); }
    function bad() { return next(256); }
    /** @returns {uint32} */
    function overflow() { return 4294967296; }
    /** @returns {NonNegativeInteger} */
    function negative() { return -1; }
  `);
  expect(report.verified).toEqual(['next', 'ok']);
  expect(report.assumptions[0].parameters[0]).toMatchObject({ sort: 'number', refinement: 'uint8' });
  expect(report.diagnostics.map((d) => d.message)).toEqual([
    'Precondition failed calling next',
    'Return type invariant failed: uint32',
    'Return type invariant failed: NonNegativeInteger',
  ]);
});

test('checks both the initial value and subsequent writes to a typed local', async () => {
  const report = await check(`
    function bad() {
      /** @type {uint8} */
      let x = 255;
      x += 1;
      return x;
    }
    function invalid() {
      /** @type {NormalizedFloat} */
      const x = -0.25;
      return x;
    }
  `);
  expect(report.diagnostics.map((d) => d.message)).toEqual([
    'Type invariant failed: uint8',
    'Type invariant failed: NormalizedFloat',
  ]);
});

test('normalized floats admit endpoints and exclude nonfinite values', async () => {
  const report = await check(`
    /**
     * @param {NormalizedFloat} value
     * @returns {FiniteNumber}
     */
    function unit(value) { return value; }
    /** @returns {float64} */
    function zero() { return unit(-0); }
    /** @returns {float64} */
    function one() { return unit(1); }
    /** @returns {float64} */
    function tooLarge() { return unit(1.0001); }
    /** @returns {float64} */
    function nan() { return unit(NaN); }
    /** @returns {import('@rattlescript/core').FiniteNumber} */
    function infinity() { return Infinity; }
  `);
  expect(report.verified).toEqual(['unit', 'zero', 'one']);
  expect(report.diagnostics.map((d) => d.message)).toEqual([
    'Precondition failed calling unit',
    'Precondition failed calling unit',
    'Return type invariant failed: FiniteNumber',
  ]);
});

test('checks refined readonly elements, including at calls from wider arrays', async () => {
  const report = await check(`
    /**
     * @param {readonly uint8[]} values
     * @returns {uint8}
     */
    function first(values) { return values.length > 0 ? values[0] : 0; }
    /** @param {readonly int[]} data */
    function bad(data) { return first(data); }
  `);
  expect(report.verified).toEqual(['first']);
  expect(report.assumptions[0].parameters[0].refinement).toBe('uint8[]');
  expect(report.diagnostics.map((d) => d.message)).toEqual(['Precondition failed calling first']);
});

test('honors renamed numeric imports in TypeScript', async () => {
  const report = await check(
    `
    import type { uint8 as Byte } from '@rattlescript/core';
    function overflow(x: Byte): Byte {return x + 1;}
  `,
    'ts',
  );
  expect(report.diagnostics[0].message).toBe('Return type invariant failed: uint8');
  expect(report.diagnostics[0].counterexample).toEqual({ x: '255', $result: '256' });
});

test('reports unenforced local array and record ranges before lowering their initializers', async () => {
  const report = await check(
    `
import type { int, uint8 } from '@rattlescript/core';
type Color = { readonly v: uint8 };
export function alias(x: readonly int[]): boolean { const y: readonly uint8[] = x; return y.length > 0; }
export function literal(): boolean { const y: readonly uint8[] = [300]; return y.length > 0; }
export function push(x: int): boolean { const y: uint8[] = []; y.push(x); return y.length > 0; }
export function write(x: int): boolean { const y: uint8[] = [1]; y[0] = x; return y.length > 0; }
export function mapped(x: readonly int[]): boolean { const y: readonly uint8[] = x.map(v => v); return y.length > 0; }
export function object(x: { readonly v: int }): boolean { const y: { readonly v: uint8 } = x; return y.v > 0; }
export function optional(x: Color | null): boolean { const y: Color | null = x; return y !== null; }
export function maybe(x: int[] | null): boolean { const y: uint8[] | null = x; return y !== null; }
export function wide(x: readonly int[]): boolean { const y: readonly int[] = x; return y.length > 0; }
export function scalar(): uint8 { const y: uint8 = 42; return y; }
`,
    'ts',
  );
  expect(report.diagnostics.map((d) => d.message)).toEqual(
    Array(8).fill(expect.stringContaining('cannot enforce the range of uint8')),
  );
  expect(report.verified).toEqual(['wide', 'scalar']);
});
