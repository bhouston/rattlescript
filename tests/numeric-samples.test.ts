import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
import { numericSample } from '../packages/core/src/numeric-samples.js';
import type { Expr, Fn } from '../packages/core/src/ir.js';

const directory = mkdtempSync(join(tmpdir(), 'numeric-samples-'));
afterAll(() => rmSync(directory, { force: true, recursive: true }));

test('checks a nonfinite endpoint against the original lerp obligation', async () => {
  const path = join(directory, 'lerp.ts');
  writeFileSync(
    path,
    `/**
 * @requires 0 <= a && a <= b && 0 <= t && t <= 1
 * @ensures a <= result && result <= b
 */
export function lerp(a:number,b:number,t:number):number{return a+(b-a)*t;}`,
  );
  const { diagnostics } = await verify([path]);
  expect(diagnostics[0]?.counterexample).toEqual({ a: '0', b: 'Infinity', t: '0', $result: 'NaN' });
});

test('tries equal inputs and respects the denominator guard', async () => {
  const path = join(directory, 'percent.ts');
  writeFileSync(
    path,
    `/**
 * @requires 0 <= part && part <= whole && whole > 0
 * @ensures result >= 0 && result <= 100
 */
export function percent(part:number,whole:number):number{return part/whole*100;}`,
  );
  const { diagnostics } = await verify([path]);
  expect(diagnostics[0]?.counterexample).toEqual({ part: 'Infinity', whole: 'Infinity', $result: 'NaN' });
});

test('seeded samples reach an open interval and skip unsupported expressions', () => {
  const loc = { file: 'probe', line: 1, column: 1 };
  const x: Expr = { kind: 'var', name: 'x', loc };
  const literal = (value: number): Expr => ({ kind: 'literal', value, loc });
  const bin = (op: string, left: Expr, right: Expr): Expr => ({ kind: 'binary', op, left, right, loc });
  const fn: Fn = {
    name: 'probe',
    loc,
    lemma: false,
    spec: false,
    params: [{ name: 'x', sort: 'float64' }],
    sort: 'float64',
    requires: [bin('&&', bin('>', x, literal(0.1)), bin('<', x, literal(0.9)))],
    body: [{ kind: 'return', expr: bin('-', x, literal(1)), loc }],
    ensures: [{ result: 'r', expr: bin('>=', { kind: 'var', name: 'r', loc }, literal(0)) }],
  };
  expect(numericSample(fn, false)).toBeUndefined();
  const sample = numericSample(fn, true);
  expect(sample?.[0]).toBeGreaterThan(0.1);
  expect(sample?.[0]).toBeLessThan(0.9);
  expect(numericSample(fn, true)).toEqual(sample);
  fn.requires = [bin('%', x, x)];
  expect(numericSample(fn, true)).toBeUndefined();
});
