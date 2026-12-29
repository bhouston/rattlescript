import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const directory = mkdtempSync(join(tmpdir(), 'float-ranges-'));
afterAll(() => rmSync(directory, { force: true, recursive: true }));
let id = 0;
async function check(source: string) {
  const file = join(directory, ++id + '.ts');
  writeFileSync(file, source);
  return (await verify([file])).diagnostics;
}

const group = `type Order = { customer: string; amount: number };
/** @ensures result.size <= orders.length */
export function groupBy(orders: Order[]): Map<string, Order[]> {
  const groups = new Map<string, Order[]>();
  for (const order of orders) {
    const bucket = groups.get(order.customer);
    if (bucket === undefined) groups.set(order.customer, [order]);
    else bucket.push(order);
  }
  return groups;
}`;
test('a grouping pass adds at most one bucket per element', async () => {
  expect(await check(group)).toEqual([]);
  expect(
    await check(group.replace('result.size <= orders.length', 'orders.length !== 0 || result.size === 0')),
  ).toEqual([]);
  expect(
    (await check(group.replace('for (const order', 'groups.set("extra", []); for (const order')))[0]?.message,
  ).toContain('Postcondition failed');
});
test('rejects a stale alias, an extra write and direct observation of a bucket', async () => {
  expect((await check(group.replace('if (bucket', 'groups.clear(); if (bucket')))[0]?.message).toContain('bucket');
  expect(
    (await check(group.replace('bucket.push(order);', '{ bucket.push(order); bucket.push(order); }')))[0]?.message,
  ).toContain('bucket');
  expect(
    (await check(group.replace('result.size <= orders.length', 'result.get("x") !== undefined')))[0]?.message,
  ).toContain('size or has');
});
