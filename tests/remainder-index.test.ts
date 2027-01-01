import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
import { expectProofPair } from './proof-pair.js';

test('wrap the next point at the end of an even number of coordinates', async () => {
  await expectProofPair({
    source: `/**
 * @requires points.length % 2 === 0 && points.length <= 1000
 * @ensures target: implies(points.length === 0, result)
 */
export function subject(points: number[]): boolean {
  const n = points.length / 2;
  let sign = 0;
  for (let i = 0; i < n; i++) {
    const i1 = ((i + 1) % n) * 2;
    const cross = points[i1] - points[i * 2];
    if (sign === 0) sign = Math.sign(cross);
    else if (sign !== Math.sign(cross)) return false;
  }
  return true;
}`,
    property: 'implies(points.length === 0, result)',
    replacement: 'implies(points.length === 0, !result)',
    witness: { 'points.length': '0' },
  });
});

test('a fractional divisor still requires checking the conversion', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fractional-index-'));
  try {
    const file = join(dir, 'index.ts');
    writeFileSync(
      file,
      `import type { int } from '@verifyscript/core';
/** @requires n === 5 && i === 3 */
export function index(n: int, i: int): int {
  return i % (n / 2);
}`,
    );
    expect((await verify([file])).diagnostics).toMatchObject([
      { file, line: 4, message: 'Conversion to int requires a safe integer', counterexample: { n: '5', i: '3' } },
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
