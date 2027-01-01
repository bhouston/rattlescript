import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verify } from '../packages/core/src/verify.js';
import { test, expect } from 'vitest';
test('fill every record column before return', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vts-record-fill-'));
  try {
    const path = join(dir, 'case.js');
    const source = `/**
 * @param {readonly string[]} keys
 * @returns {{ key: string, size: number }[]}
 * @ensures result.length === keys.length
 */
export function pairs(keys) {
  const length = keys.length;
  /** @type {{ key: string, size: number }[]} */
  const pairs = Array(length);
  for (let i = 0; i < length; i++) {
    pairs[i] = { key: keys[i], size: keys[i].length };
  }
  return pairs;
}`;
    const check = async (body: string) => {
      writeFileSync(path, body);
      return verify([path]);
    };
    expect((await check(source)).diagnostics).toEqual([]);
    expect((await check(source.replace('===', '!=='))).diagnostics[0]?.message).toContain('Postcondition failed');
    expect((await check(source.replace('i < length', 'i + 1 < length'))).verified).not.toContain('pairs');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
