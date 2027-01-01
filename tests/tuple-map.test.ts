import { expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('map proves the shape of a numeric tuple cast and checks each transformed position', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vts-pair-map-'));
  try {
    const file = join(dir, 'map.js');
    const check = (claim: string, cast = '[number, number]') => {
      writeFileSync(
        file,
        `/**
 * @param {[number, number]} v
 * @returns {[number, number]}
 * @requires v[0] >= 0
 * @ensures ${claim}
 */
export function double(v) {
  return /** @type {${cast}} */ (v.map((c) => c * 2));
}`,
      );
      return verify([file]);
    };
    expect(await check('result[0] >= 0')).toMatchObject({ verified: ['double'], diagnostics: [] });
    expect(await check('result[1] >= 0')).toMatchObject({
      verified: [],
      diagnostics: [{ message: 'Postcondition failed' }],
    });
    expect((await check('true', '[number,number,number]')).verified).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
