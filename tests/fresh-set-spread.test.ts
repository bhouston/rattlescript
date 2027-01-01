import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { compile, verify } from '../packages/core/src/verify.js';
import { expectProofPair } from './proof-pair.js';

test('deduplicate a list with a Set spread', async () => {
  await expectProofPair({
    source: `/** @ensures target: result.length <= values.length */
export function subject(values: readonly string[]): string[] { return [...new Set(values)]; }`,
    property: 'result.length <= values.length',
    replacement: 'values.length !== 0 || result.length > 0',
    witness: { values: '[]' },
  });
});

test('Array.from preserves the first occurrences and refuses numeric keys', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fresh-set-'));
  try {
    const file = join(dir, 'copy.ts');
    writeFileSync(
      file,
      `/** @ensures result.length <= values.length */
export function copy(values: readonly string[]): string[] { return Array.from(new Set(values)); }`,
    );
    const report = await compile([file], { checkedExports: true });
    expect(report.diagnostics).toEqual([]);
    expect(report.verified).toEqual(['copy']);
    const js = join(dir, 'copy.mjs');
    writeFileSync(js, report.outputs[0]!.javascript);
    const { copy } = await import(js);
    expect(copy(['b', 'a', 'b'])).toEqual(['b', 'a']);
    writeFileSync(
      file,
      `/** @ensures true */
export function copy(values: readonly number[]): number[] { return Array.from(new Set(values)); }`,
    );
    expect((await verify([file])).diagnostics[0]?.message).toMatch(/Array.from|array/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
