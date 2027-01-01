import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

test('a tag guards the bounds for a clamped quotient and the call result', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vs-segment-'));
  try {
    const file = join(dir, 'cap.js');
    const check = (property: string) => {
      writeFileSync(
        file,
        `/**
 * @param {number} deg
 * @returns {number}
 * @requires Number.isFinite(deg)
 * @ensures 0 <= result && result < 360
 */
function norm360(deg) {
  return ((deg % 360) + 360) % 360;
}

/**
 * @typedef {{ kind: 'lerp', course: number, slope: number, t0: number, t1: number }
 *   | { kind: 'hold', course: number }} Segment
 */

/**
 * @param {Segment} segment
 * @param {number} t
 * @returns {number}
 * @requires Number.isFinite(segment.course) && Math.abs(t) <= 1000000
 * @requires segment.kind !== 'lerp' || (Math.abs(segment.slope) <= 360 && 0 <= segment.t0 && segment.t0 < segment.t1 && segment.t1 <= 1000000)
 * @ensures target: ${property}
 */
export function courseAt(segment, t) {
  switch (segment.kind) {
    case 'lerp': {
      const fraction = Math.min(1, Math.max(0, (t - segment.t0) / (segment.t1 - segment.t0)));
      return norm360(segment.course) + segment.slope * fraction;
    }
    default:
      return norm360(segment.course);
  }
}
`,
      );
      return verify([file], { isolated: true });
    };
    expect((await check('Number.isFinite(result)')).diagnostics).toEqual([]);
    expect((await check("segment.kind !== 'hold' || result < 0")).diagnostics).toMatchObject([
      { line: 22, clause: 'target', message: 'Postcondition failed', counterexample: { $result: expect.any(String) } },
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
