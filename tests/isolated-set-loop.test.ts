import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

test('a loop over a ReadonlySet in isolated JavaScript', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'isolated-set-'));
  try {
    const file = join(dir, 'equal.js');
    const check = (claim: string) => {
      writeFileSync(
        file,
        `/**
 * @param {ReadonlySet<number>} a
 * @param {ReadonlySet<number>} b
 * @returns {boolean}
 * @ensures sizes: implies(a.size !== b.size, ${claim})
 */
export function setEqual(a, b) {
  if (a.size !== b.size) return false;
  for (const item of a) if (!b.has(item)) return false;
  return true;
}`,
      );
      return verify([file], { isolated: true });
    };
    const positive = await check('!result');
    expect(positive.diagnostics).toEqual([]);
    expect(positive.verified).toEqual(['setEqual']);
    const negative = await check('result');
    expect(negative.diagnostics).toMatchObject([
      {
        clause: 'sizes',
        line: 5,
        message: 'Postcondition failed',
        counterexample: { a: expect.any(String), b: expect.any(String) },
      },
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
