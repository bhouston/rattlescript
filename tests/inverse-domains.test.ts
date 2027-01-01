import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
import { expectProofPair } from './proof-pair.js';

test.each([
  ['-1.51 <= x && x <= 1.51', 'Math.cos(x)', 'result >= 0.06', 'x !== 0 || result < 1'],
  ['0 <= x && x <= Math.PI / 2', 'Math.sin(x)', 'result >= 0', 'x !== 0 || result > 0'],
])('the domain %s bounds %s', async (pre, expr, property, replacement) => {
  await expectProofPair({
    source: `/** @requires ${pre}
 * @ensures target: ${property} */
export function subject(x:number):number {return ${expr};}`,
    property,
    replacement,
    witness: { x: '0' },
  });
});

test('scaled trigonometric arguments stay in the domain of acos', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vts-angles-'));
  try {
    const file = join(dir, 'angles.ts');
    writeFileSync(
      file,
      `/** @requires 0 <= latitude && latitude <= 86
 * @ensures result >= 0 */
export function width(latitude:number): number {
 const d = Math.cos((latitude * Math.PI) / 180);
 return Math.acos(1 - 0.0055 / (d * d));
}
/** @requires 0 <= eta && eta <= Math.PI / 2 && 0 <= altitude && altitude <= 1000000
 * @ensures result >= 0 */
export function angle(eta:number, altitude:number): number {
 const q = Math.sin(eta) / (6371 / (6371 + altitude));
 return q <= 1 ? Math.acos(q) : 0;
}`,
    );
    const report = await verify([file]);
    expect(report.diagnostics).toEqual([]);
    expect(report.verified).toEqual(['width', 'angle']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the host respects the trusted ranges at the endpoints', () => {
  for (const x of [-0, 0, Math.PI / 2]) expect(Math.sin(x)).toBeGreaterThanOrEqual(0);
  for (const x of [-1.51, 1.51]) expect(Math.cos(x)).toBeGreaterThanOrEqual(0.06);
});
