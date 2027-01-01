import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verify } from '../packages/core/src/verify.js';
import { expect, test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test.each([
  ['string', 'result === orders[0].tags[0]'],
  ['bigint', 'result === orders[0].tags[0]'],
  ['boolean', 'result === orders[0].tags[0]'],
  ['number', 'Object.is(result, orders[0].tags[0])'],
])('read the %s cell of a nested list', async (type, property) => {
  await expectProofPair({
    source: `interface Order {readonly tags: readonly ${type}[]; readonly labels: readonly ${type}[]}
 /** @requires orders.length > 0 && orders[0].tags.length > 1 && orders[0].labels.length > 0
 * @ensures target: ${property} */
 export function subject(orders: readonly Order[]):${type} { return orders[0].tags[0]; }`,
    property,
    replacement: property.replace('tags[0]', 'labels[0]'),
    witness: {},
  });
});

test('a repeated record shares its list, but distinct positions need not agree', async () => {
  const property = 'result === orders[1].tags[0]';
  await expectProofPair({
    source: `interface Order {readonly tags:readonly string[]}
 /** @requires orders.length > 1 && orders[0] === orders[1] && orders[0].tags.length > 1
 * @ensures target: ${property} */
 export function subject(orders:readonly Order[]):string { return orders[0].tags[0]; }`,
    property,
    replacement: 'result === orders[1].tags[1]',
    witness: {},
  });
});

test.each([
  ['orders[0].tags[1]', 'Array index out of bounds'],
  ['orders[1].tags[0]', 'Array index out of bounds'],
  ['orders[0].items[0].name', 'only the length can be read'],
])('check the two bounds and the cell type of %s', async (expression, reason) => {
  const dir = mkdtempSync(join(tmpdir(), 'vts-nested-read-'));
  try {
    const path = join(dir, 'read.ts');
    writeFileSync(
      path,
      `interface Order { tags: string[]; items: {name:string}[] }
 /** @requires orders.length === 1 && orders[0].tags.length === 1 && orders[0].items.length === 1
 * @ensures result === result */
 export function read(orders: Order[]): string {return ${expression};}`,
    );
    const report = await verify([path]);
    expect(report.verified).toEqual([]);
    expect(report.diagnostics.map((d) => d.message).join()).toContain(reason);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
