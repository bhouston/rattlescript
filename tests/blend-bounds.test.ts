import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

test('a bounded blend stays above its starting point with a small upper rounding error', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vs-blend-'));
  try {
    const file = join(dir, 'cap.js');
    const check = (property: string) => {
      writeFileSync(
        file,
        `/** @param {number} min
 * @param {number} max
 * @param {number} t
 * @returns {number}
 * @requires 0 <= min && min <= max && max <= 360 && 0 <= t && t <= 1
 * @ensures target: ${property} */
export function cap(min,max,t) {return min+(max-min)*t;}`,
      );
      return verify([file], { isolated: true });
    };
    expect((await check('min <= result && result <= max + 0.000001')).diagnostics).toEqual([]);
    expect((await check('min < result && result <= max + 0.000001')).diagnostics).toMatchObject([
      { line: 6, clause: 'target', message: 'Postcondition failed', counterexample: { $result: expect.any(String) } },
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
