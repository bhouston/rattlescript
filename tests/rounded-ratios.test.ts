import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
test.each([
  [
    `/**
 * @param {number} lon
 * @returns {number}
 * @requires -540 <= lon && lon <= 540
 * @ensures target: Number.isInteger(result)
 */
export function lonCell(lon) {
  return ((Math.floor((lon + 180) / 0.1) % 3600) + 3600) % 3600;
}
`,
    'Number.isInteger(result)',
  ],

  [
    `/**
 * @param {number} value
 * @param {number} target
 * @returns {number}
 * @requires Math.abs(value) <= 360 && Math.abs(target) <= 90
 * @ensures target: target - 45.001 <= result && result <= target + 45.001
 */
export function nearestAlias(value, target) {
  return value + 90 * Math.round((target - value) / 90);
}
`,
    'target - 45.001 <= result && result <= target + 45.001',
  ],
  [
    `/**
 * @param {int} value
 * @returns {number}
 * @requires 0 <= value && value <= 1000000
 * @ensures target: (result >= 0) === (value % 2 === 0)
 */
export function unzigzag(value) {
  return value % 2 === 0 ? value / 2 : -(value + 1) / 2;
}
`,
    '(result >= 0) === (value % 2 === 0)',
  ],
])('bounds a rounded or signed quotient %s', async (source, property) => {
  const dir = mkdtempSync(join(tmpdir(), 'vs-ratio-'));
  try {
    const file = join(dir, 'ratio.js');
    const check = (text: string) => {
      writeFileSync(file, text);
      return verify([file], { isolated: true });
    };
    expect((await check(source)).diagnostics).toEqual([]);
    expect((await check(source.replace(property, '!(' + property + ')'))).diagnostics).toMatchObject([
      {
        line: source.split('@ensures')[0]!.split('\n').length,
        clause: 'target',
        message: 'Postcondition failed',
        counterexample: { $result: expect.any(String) },
      },
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
