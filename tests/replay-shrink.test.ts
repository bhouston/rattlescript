import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { replayCounterexample } from '../packages/core/src/replay.js';
import { renderInputs } from '../packages/ir/src/replay-arrays.js';
import { expect, test } from 'vitest';
import { shrinkReplay } from '../packages/core/src/replay-shrink.js';
import type { ReplayInput, ReplayRecord } from '../packages/ir/src/replay-arrays.js';

const confirmed = { status: 'confirmed', actual: 'false' } as const;
const passed = { status: 'not-reproduced', actual: 'true' } as const;

test('the same price failure reduces deterministically to one item priced at 11', () => {
  const order = [3, 8, 72, 8, 1, 6].map((price) => ({ price }));
  const run = () =>
    shrinkReplay([order], ([items]) =>
      (items as { price: number }[]).some((item) => item.price > 10) ? confirmed : passed,
    );
  const first = run();
  expect(first?.inputs).toEqual([[{ price: 11 }]]);
  expect(run()).toEqual(first);
  expect(order.map((item) => item.price)).toEqual([3, 8, 72, 8, 1, 6]);
  expect(
    shrinkReplay([[{ price: 11 }]], ([items]) =>
      (items as { price: number }[]).some((item) => item.price > 10) ? confirmed : passed,
    ),
  ).toBeUndefined();
});

test('preserves fields and alias groups, including distinct rows with equal values', () => {
  const item = { price: -69n, name: 'sku', paid: true, extra: undefined, tax: -0 };
  const inputs = [[item, item, { ...item }], 3] satisfies ReplayInput[];
  const reduced = shrinkReplay(inputs, ([items, count]) => {
    const rows = items as ReplayRecord[];
    if (rows.length !== count) return { status: 'precondition-failed' };
    expect(rows[0]).toBe(rows[1]);
    expect(rows[0]).not.toBe(rows[2]);
    for (const row of rows) expect(Object.keys(row)).toEqual(Object.keys(item));
    return (rows[0].price as bigint) < -10n ? confirmed : passed;
  });
  const rows = reduced?.inputs[0] as ReplayRecord[];
  expect(rows[0]).toBe(rows[1]);
  expect(rows[0]).toEqual({ price: -11n, name: '', paid: false, extra: undefined, tax: -0 });
  expect(rows[2].price).toBe(0n);
  expect(item.price).toBe(-69n);
});

test('an exception, a precondition violation or a timeout cannot replace a failure', () => {
  const outcomes = [
    { status: 'threw', reason: 'boom' },
    { status: 'precondition-failed' },
    { status: 'timeout' },
  ] as const;
  let calls = 0;
  expect(shrinkReplay([[1, 2, 3]], () => outcomes[calls++])).toBeUndefined();
  expect(calls).toBe(3);
});

test('the candidate budget also bounds failed attempts', () => {
  let calls = 0;
  expect(
    shrinkReplay([Array<number>(1000).fill(1)], () => {
      calls++;
      return passed;
    }),
  ).toBeUndefined();
  expect(calls).toBe(48);
});

test('trusted replay shrinks the same clause and preserves the original return value', () => {
  const dir = mkdtempSync(join(tmpdir(), 'replay-shrink-'));
  try {
    const file = join(dir, 'price.mjs');
    writeFileSync(file, 'export function price(items) { return Math.max(...items.map(x => x.price)); }');
    const structured = [[{ price: 0 }, { price: 93 }, { price: 5 }]];
    const plan = {
      name: 'price',
      path: ['price'],
      structured,
      shrinkable: true,
      args: '...inputs',
      guard: 'inputs[0].length > 0',
      check: 'result <= 10',
    };
    const observed = replayCounterexample(file, plan, 10000);
    expect(observed).toMatchObject({
      status: 'confirmed',
      actual: '93',
      shrink: {
        original: 'price(' + renderInputs(structured).slice(1, -1) + ')',
        reduced: 'price(' + renderInputs([[{ price: 11 }]]).slice(1, -1) + ')',
        actual: '11',
      },
    });
    const original = { status: 'confirmed', actual: '93' };
    expect(replayCounterexample(file, { ...plan, shrinkable: false }, 10000)).toEqual(original);
    expect(
      replayCounterexample(
        file,
        { ...plan, guard: 'inputs[0].length === 3 && inputs[0][1].price === 93 && inputs[0][2].price === 5' },
        10000,
      ),
    ).toEqual(original);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 20000);
