import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verifyWithReplay } from '../packages/core/src/index.js';
import { boundedSamples } from '../packages/ir/src/numeric-samples.js';
import type { Expr, Fn, Stmt } from '../packages/ir/src/ir.js';

const directory = mkdtempSync(join(tmpdir(), 'mixed-samples-'));
afterAll(() => rmSync(directory, { recursive: true, force: true }));

test('confirms a rounded interpolation on mixed inputs in Z3 and Node', async () => {
  const path = join(directory, 'lerp.ts');
  writeFileSync(
    path,
    `/**
   * @requires 0 <= a && a <= b && b <= 1000 && 0 <= t && t <= 1
   * @ensures result <= b */
export function lerp(a:number,b:number,t:number,back:boolean,label:string,xs:readonly number[]):number{
  return a+(b-a)*t;
}`,
  );
  const { diagnostics, replays } = await verifyWithReplay([path], { queryResourceLimit: 100_000 });
  expect(diagnostics).toMatchObject([
    { message: 'Postcondition failed', hint: 'Found by numeric sampling with seed 114', counterexample: { t: '1' } },
  ]);
  expect(replays).toMatchObject([{ status: 'confirmed' }]);
});

const loc = { file: 'sample', line: 1, column: 1 };
const lit = (value: string | number | boolean): Expr => ({ kind: 'literal', value, loc });
const variable = (name: string): Expr => ({ kind: 'var', name, loc });
const binary = (op: string, left: Expr, right: Expr): Expr => ({ kind: 'binary', op, left, right, loc });
const ret = (expr: Expr): Stmt => ({ kind: 'return', expr, loc });
const helper: Fn = {
  name: 'increment',
  loc,
  spec: false,
  lemma: false,
  sort: 'float64',
  params: [{ name: 'x', sort: 'float64' }],
  requires: [binary('>=', variable('x'), lit(0))],
  ensures: [],
  body: [ret(binary('+', variable('x'), lit(1)))],
};
const call: Expr = { kind: 'call', name: 'increment', args: [variable('x')], loc };
const index = variable('i');
const update: Stmt = { kind: 'assign', name: 'i', expr: binary('+', index, lit(1)), loc };
const loop: Stmt = {
  kind: 'while',
  loc,
  inferred: {},
  invariants: [],
  decreases: binary('-', lit(3), index),
  test: binary('<', index, lit(3)),
  update: [update],
  body: [
    { kind: 'if', test: binary('===', index, lit(1)), yes: [{ kind: 'continue', loc }], else: [], loc },
    {
      kind: 'switch',
      loc,
      body: [{ kind: 'assign', name: 'x', expr: call, loc }, { kind: 'break', loc }, ret(lit(-1))],
    },
    update,
  ],
};
const fn: Fn = {
  name: 'probe',
  loc,
  spec: false,
  lemma: false,
  sort: 'float64',
  params: [
    { name: 'p.label', sort: 'string' },
    { name: 'p.active', sort: 'boolean' },
    { name: 'xs', sort: 'float64[]' },
  ],
  requires: [
    binary('===', variable('p.label'), lit('probe')),
    variable('p.active'),
    binary('>', { kind: 'length', name: 'xs', loc }, lit(0)),
  ],
  ensures: [{ result: 'r', expr: binary('<', variable('r'), lit(2)) }],
  body: [
    { kind: 'let', name: 'x', expr: { kind: 'index', name: 'xs', index: lit(0), loc }, loc },
    { kind: 'let', name: 'i', expr: lit(0), loc },
    loop,
    ret(variable('x')),
  ],
};

test('interprets a helper inside a loop and switch with flattened record fields and arrays', () => {
  const samples = boundedSamples(fn, loc, [helper]);
  expect(samples).toHaveLength(1);
  const { row, result } = samples[0]!;
  expect(row).toEqual(['probe', true, expect.any(Array)]);
  const first = (row[2] as number[])[0]!;
  expect(first).toBeGreaterThanOrEqual(0);
  expect(result).toBe(first + 2);
  expect(
    boundedSamples({ ...fn, ensures: [{ result: 'r', expr: binary('>=', variable('r'), lit(2)) }] }, loc, [helper]),
  ).toEqual([]);
});

test('skips unavailable calls, unbounded loops and recursion', () => {
  expect(boundedSamples(fn, loc)).toEqual([]);
  expect(boundedSamples(fn, loc, [{ ...helper, body: [ret(call)] }])).toEqual([]);
  expect(
    boundedSamples(
      { ...fn, body: [{ ...(loop as Extract<Stmt, { kind: 'while' }>), test: lit(true), body: [] }, ret(lit(3))] },
      loc,
    ),
  ).toEqual([]);
});
