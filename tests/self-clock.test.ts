import { node } from './platforms.js';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { verify } from '@rattlescript/core';
import { queryDuration, sampleClock, supportDeadline } from '../packages/core/src/verified-clock.js';

test('the real Node clock satisfies the sample contract and keeps its receiver', () => {
  const start = sampleClock(performance);
  expect(Number.isFinite(start)).toBe(true);
  expect(start).toBeGreaterThanOrEqual(0);
  expect(supportDeadline(performance)).toBeGreaterThanOrEqual(start + 60000);
  expect(queryDuration(performance, start)).toBeGreaterThanOrEqual(0);
});

test('the budget and elapsed calculation each take a single sample', () => {
  const samples = [0, 0.125, Number.MAX_VALUE];
  const clock = { now: () => samples.shift()! };
  expect(supportDeadline(clock)).toBe(60000);
  expect(queryDuration(clock, 1)).toBe(-0.875);
  expect(supportDeadline(clock)).toBe(Number.MAX_VALUE);
  expect(samples).toEqual([]);
});

test('the Node pack grants neither equality nor ordering across reads', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'self-clock-'));
  try {
    const file = join(dir, 'probe.js');
    for (const op of ['===', '>=']) {
      writeFileSync(
        file,
        `/**
 * @param {NodePerformance} clock
 * @returns {boolean}
 * @ensures ordered: result
 */
export function probe(clock) {
  const before = clock.now();
  const after = clock.now();
  return after ${op} before;
}`,
      );
      const r = await verify([file], { numericMode: 'mixed', compilerOptions: node, approvedContracts: ['node'] });
      expect(r.diagnostics).toMatchObject([{ clause: 'ordered', message: 'Postcondition failed' }]);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
