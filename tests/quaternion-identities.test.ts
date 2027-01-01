import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

test.each(['multiply', 'translate'])('%s preserves all components at the identity', async (method) => {
  const multiply = method === 'multiply';
  const length = multiply ? 4 : 8;
  const finite = Array.from({ length }, (_, i) => `Number.isFinite(a[${i}])`).join(' && ');
  const dir = mkdtempSync(join(tmpdir(), 'vs-quaternion-'));
  try {
    const file = join(dir, 'subject.js');
    writeFileSync(
      file,
      `/**
 * @param {number[]} out
 * @param {readonly number[]} a
 * @param {readonly number[]} b
 * @returns {number[]}
 * @requires out.length === ${length}
 * @requires a.length === ${length}
 * @requires b.length === ${multiply ? 4 : 3}
 * @requires ${finite}
 * @ensures result === out
${Array.from({ length }, (_, i) => ` * @ensures implies(old(b[0]) === 0 && old(b[1]) === 0 && old(b[2]) === 0${multiply ? ' && old(b[3]) === 1' : ''}, out[${i}] === old(a[${i}]))`).join('\n')}
 */
export function subject(out, a, b) {
  const x = a[0], y = a[1], z = a[2], w = a[3];
  ${
    multiply
      ? `
  const i = b[0], j = b[1], k = b[2], r = b[3];
  out[0] = x*r + w*i + y*k - z*j;
  out[1] = y*r + w*j + z*i - x*k;
  out[2] = z*r + w*k + x*j - y*i;
  out[3] = w*r - x*i - y*j - z*k;`
      : `
  const i = b[0]*0.5, j = b[1]*0.5, k = b[2]*0.5;
  const p = a[4], q = a[5], r = a[6], s = a[7];
  out[0] = x;
  out[1] = y;
  out[2] = z;
  out[3] = w;
  out[4] = w*i + y*k - z*j + p;
  out[5] = w*j + z*i - x*k + q;
  out[6] = w*k + x*j - y*i + r;
  out[7] = -x*i - y*j - z*k + s;`
  }
  return out;
}`,
    );
    const result = await verify([file]);
    expect(result.diagnostics).toEqual([]);
    expect(result.verified).toContain('subject');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
