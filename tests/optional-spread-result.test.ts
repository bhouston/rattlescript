import { expect, test } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verify, compile } from '../packages/core/src/verify.js';
import { expectProofPair } from './proof-pair.js';

test('a returned spread copies an optional suffix', async () => {
  await expectProofPair({
    source: `/** @ensures target: result.suffix === options.suffix */
export function subject(name: string, options: { suffix?: string }): { name: string; suffix?: string } {
  return { name, ...options };
}`,
    property: 'result.suffix === options.suffix',
    replacement: 'result.suffix !== options.suffix',
    witness: {},
  });
});

test('a hidden name, an optional overwrite and getters are not assumed away', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'spread-'));
  try {
    const file = join(dir, 'spread.ts');
    const code = `/** @ensures result.suffix === options.suffix */
export function describe(name: string, options: { suffix?: string }): { name: string; suffix?: string } {
  return { name, ...options };
}`;
    writeFileSync(file, code);
    expect((await compile([file], { checkedExports: true })).diagnostics[0]?.message).toContain('enumerable spread');
    writeFileSync(file, code.replace('result.suffix === options.suffix', 'result.name === name'));
    expect((await verify([file])).verified).toEqual([]);
    writeFileSync(file, code.replace('{ name, ...options }', "{ name, suffix: 'default', ...options }"));
    expect((await verify([file])).diagnostics[0]?.message).toContain('earlier value');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
