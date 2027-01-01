import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

test('products of equal coordinates cancel even with the factors reversed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vs-products-'));
  try {
    const file = join(dir, 'cross.js');
    const check = (property: string, extra = '') => {
      writeFileSync(
        file,
        `/** @param {{readonly y:number, readonly z:number}} a
 * @param {{readonly y:number, readonly z:number}} b
 * @returns {number}
 * @requires Math.abs(a.y) <= 1000 && Math.abs(a.z) <= 1000 && a.y === b.y && a.z === b.z${extra}
 * @ensures target: ${property} */
export function cross(a,b) {return a.y*b.z-a.z*b.y;}`,
      );
      return verify([file], { isolated: true });
    };
    expect((await check('result === 0')).diagnostics).toEqual([]);
    expect((await check('result !== 0')).diagnostics).toMatchObject([
      { line: 5, clause: 'target', message: 'Postcondition failed', counterexample: { $result: expect.any(String) } },
    ]);
    // (-0 * 1) - (1 * +0) is -0.
    expect(
      (await check('Object.is(result, 0)', ' && Object.is(a.y, -0) && Object.is(b.y, 0) && a.z === 1')).diagnostics,
    ).toMatchObject([
      { line: 5, clause: 'target', message: 'Postcondition failed', counterexample: { $result: '-0' } },
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
