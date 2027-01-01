import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
import { expectProofPair } from './proof-pair.js';

test('the integer argument keeps the bounds on the input of Math.round', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'round-call-'));
  try {
    const file = join(dir, 'caller.ts');
    const source = `import type { int } from '@verifyscript/core'
/** @requires n <= 1000000 */
function use(n: int): int { return n }
/** @requires -1000000 <= x && x <= 1000000 */
export function caller(x: number): number {
  return use(Math.round(x))
}`;
    writeFileSync(file, source);
    const report = await verify([file]);
    expect(report.diagnostics).toEqual([]);
    expect(report.verified).toContain('caller');
    writeFileSync(file, source.replace('n <= 1000000', 'n <= 0'));
    const failure = await verify([file]);
    expect(failure.diagnostics).toMatchObject([
      { file, line: 6, message: 'Precondition failed calling use', counterexample: { x: expect.any(String) } },
    ]);
    expect(Math.round(Number(failure.diagnostics[0]!.counterexample!.x))).toBeGreaterThan(0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a positive ratio overflows to positive infinity or rounds to a nonnegative value', async () => {
  const property = 'implies(a > 0 && Number.isFinite(a) && b > 0 && Number.isFinite(b), result >= 0)';
  await expectProofPair({
    source: `/** @ensures target: ${property} */
export function subject(a: number, b = 3) { return a > 0 ? Math.round(a / b) : 0 }`,
    property,
    replacement: 'implies(a === 1 && b === 3, result > 0)',
    witness: { a: '1', b: '3' },
  });
});

test('a clamped percentage and its complement both stay in range', async () => {
  const property = 'result >= 0 && result <= 100';
  await expectProofPair({
    source: `/** @ensures target: ${property} */
export function subject(x: number, mode: 'used' | 'remaining'): number {
  if (!Number.isFinite(x)) return 0;
  const bounded = Math.min(100, Math.max(0, x));
  const rounded = Math.round(bounded);
  return mode === 'used' ? rounded : 100 - rounded;
}`,
    property,
    replacement: "implies(x === 0.5 && mode === 'used', result === 0)",
    witness: { x: '0.5' },
  });
});
