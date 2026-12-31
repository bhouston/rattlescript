import { expect, test } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verify } from '../packages/core/src/verify.js';
import { expectProofPair } from './proof-pair.js';

test('a number assertion preserves a checked typed array read', async () => {
  await expectProofPair({
    source: `/** @requires bytes.length > 0
 * @ensures target: result === (bytes[0] >= 128) */
export function subject(bytes: Uint8Array): boolean {
  return ((bytes[0] as number) & 0x80) !== 0;
}`,
    property: 'result === (bytes[0] >= 128)',
    replacement: 'result !== (bytes[0] >= 128)',
    witness: {},
  });
});

test('a number assertion cannot prove that an array has a first byte', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vts-byte-'));
  try {
    const file = join(dir, 'byte.ts');
    writeFileSync(
      file,
      `/** @ensures true */
export function first(bytes: Uint8Array): number { return bytes[0] as number; }`,
    );
    const result = await verify([file]);
    expect(result.verified).toEqual([]);
    expect(result.diagnostics[0]?.message).toMatch(/bounds|index|length/i);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
