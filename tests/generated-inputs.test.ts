import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test, vi } from 'vitest';
import { findCounterexample, verify, verifyWithReplay } from '../packages/core/src/index.js';
import type { Expr, Fn } from '../packages/ir/src/ir.js';
import { sharedContext } from '../packages/ir/tests/shared-context.js';
import { recordSample } from '../packages/ir/src/record-samples.js';

const dir = mkdtempSync(join(tmpdir(), 'generated-inputs-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
async function check(source: string) {
  const path = join(dir, ++id + '.ts');
  writeFileSync(path, source);
  return (await verify([path])).diagnostics;
}

const cart = `import type { int } from '@verifyscript/core';
type Item = { price: number };
/**
 * @requires 1 <= items.length && items.length <= 8
 * @requires items.every(item => 1 <= item.price && item.price <= 500)
 * @requires 0 <= selected && selected < items.length
 * @ensures result === items[selected].price
 */
export function bill(items: Item[], selected: int): number {
  return items[0].price;
}`;

test('an order uses the same selected index for generation and solver confirmation', async () => {
  expect(await check(cart)).toMatchObject([
    {
      message: 'Postcondition failed',
      counterexample: { items: '[{ price: 1 }, { price: 500 }]', selected: '1', $result: '1' },
      hint: 'Found by record sampling with seed 114',
    },
  ]);
  expect(await check(cart.replace('return items[0]', 'return items[selected]'))).toEqual([]);
  expect(await check(cart.replace('items.length <= 8', 'items.length <= 1'))).toEqual([]);
});

test('a generated cart replays on the actual export with its dependent index', async () => {
  const path = join(dir, 'bill.ts');
  writeFileSync(path, cart);
  const { replays } = await verifyWithReplay([path]);
  expect(replays).toMatchObject([{ status: 'confirmed', actual: '1' }]);
});

test('a record containing the array and the index can constrain price endpoints and length', async () => {
  const order = cart
    .replace(/\b(items|selected)\b/g, 'order.$1')
    .replace('order.items: Item[], order.selected: int', 'order: {items: Item[], selected: int}')
    .replace('1 <= order.items.length', '3 <= order.items.length')
    .replace('1 <= item.price && item.price <= 500', 'item.price > 10 && 22 > item.price');
  expect(await check(order)).toMatchObject([
    {
      counterexample: {
        'order.items': '[{ price: 11 }, { price: 11 }, { price: 21 }]',
        'order.selected': '2',
        $result: '11',
      },
      hint: 'Found by record sampling with seed 114',
    },
  ]);
});

test('empty, singleton, repeated values, first and last indices and unsupported inputs', () => {
  const loc = { file: 'probe', line: 1, column: 1 };
  const name = 'items[].price';
  const literal = (value: number): Expr => ({ kind: 'literal', value, loc });
  const length: Expr = { kind: 'length', name, loc };
  const selected: Expr = { kind: 'var', name: 'selected', loc };
  const eq = (left: Expr, right: Expr): Expr => ({ kind: 'binary', op: '===', left, right, loc });
  const fn: Fn = {
    name: 'probe',
    loc,
    lemma: false,
    spec: false,
    sort: 'number',
    params: [
      { name, sort: 'float64[]' },
      { name: 'selected', sort: 'number' },
    ],
    requires: [],
    body: [{ kind: 'return', expr: literal(0), loc }],
    ensures: [{ result: 'r', expr: eq(literal(0), literal(1)) }],
  };
  for (const n of [0, 1, 2, 8]) {
    for (const i of [0, Math.max(0, n - 1)]) {
      fn.requires = [eq(length, literal(n)), eq(selected, literal(i))];
      const candidate = recordSample(fn, false);
      expect(candidate?.arrays.get(name)).toEqual(Array<number>(n).fill(-1));
      expect(candidate?.scalars.get('selected')).toBe(i);
    }
  }
  fn.requires = [eq(length, literal(9))];
  expect(recordSample(fn, false)).toBeUndefined();
  expect(recordSample(fn, true)).toBeUndefined();
  fn.requires = [eq(selected, literal(3)), eq(length, literal(6))];
  expect(recordSample(fn, true)?.scalars.get('selected')).toBe(3);
  fn.params[0]!.sort = 'string[]';
  expect(recordSample(fn, true)).toBeUndefined();
});

test('trusted tests generate dependent inputs and reproduce the first failing trial', () => {
  const run = () =>
    findCounterexample(
      (integer) => {
        const items = Array.from({ length: integer(1, 8) }, () => ({ price: integer(1, 500) }));
        return { items, selected: integer(0, items.length - 1) };
      },
      ({ items, selected }) => items[0]!.price === items[selected]!.price,
    );
  const failure = run()!;
  expect(failure.seed).toBe(114);
  expect(failure.input.items[0]!.price).not.toBe(failure.input.items[failure.input.selected]!.price);
  expect(run()).toEqual(failure);
  let calls = 0;
  expect(
    findCounterexample(
      () => ++calls,
      (x) => x === 2,
      { numRuns: 3, accepts: (x) => x === 2 },
    ),
  ).toBeUndefined();
  expect(calls).toBe(3);
  expect(() =>
    findCounterexample(
      () => 1,
      () => true,
      { seed: -1 },
    ),
  ).toThrow(/seed/);
  expect(() =>
    findCounterexample(
      () => 1,
      () => true,
      { numRuns: 0 },
    ),
  ).toThrow(/limit/);
  expect(() =>
    findCounterexample(
      (integer) => integer(1, 0),
      () => true,
    ),
  ).toThrow(/bounds/);
});

test('when even the concrete solver query gives up, samples never become evidence', async () => {
  const path = join(dir, 'unknown.ts');
  writeFileSync(path, cart);
  const ctx = await sharedContext();
  using checkSolver = vi.spyOn(ctx.Solver.prototype, 'check');
  const report = await verify([path], {
    onQuery(query) {
      if (query.goal === 6) checkSolver.mockResolvedValue('unknown');
    },
  });
  expect(report.verified).toEqual([]);
  expect(report.diagnostics).toMatchObject([
    { message: 'Inconclusive solver result for unproved postcondition. The solver gave up. Tighter bounds may help' },
  ]);
  expect(report.diagnostics[0]?.counterexample).toBeUndefined();
});
