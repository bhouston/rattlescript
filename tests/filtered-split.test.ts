import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

// Keep the preceding string queries from the study. Solver term allocation in
// the same context can affect how many steps the final proof takes.
const samples = String.raw`
/**
 * @ensures extensions.length !== 0 || result
 * @ensures !result || extensions.every(ext => ext.startsWith('.'))
 * @ensures result || extensions.some(ext => !ext.startsWith('.'))
 */
function validExtensions(extensions: readonly string[]): boolean {
  return extensions.every((ext) => ext.startsWith('.'));
}
/**
 * @ensures name !== '$default' || result === '$0'
 * @ensures name === '$default' || result === name
 */
function commandNameFromFile(name: string): string {
  return name === '$default' ? '$0' : name;
}
/**
 * @ensures result === name.startsWith('.')
 * @ensures !result || name.length > 0
 */
function isHiddenEntry(name: string): boolean {
  return name.startsWith('.');
}
const leading = /^[/\\\\]+/;
const separator = /[/\\\\]/;
/** @ensures result.every(s => s.length > 0 && s !== 'command' && !s.includes('.')) */
export const segmentPath = (fullPath: string, baseDir: string): string[] => {
  const relativePath = fullPath.replace(baseDir, '').replace(leading, '');
  const allSegments = relativePath.split(separator);
  return allSegments.flatMap(segment => segment.split('.')).filter(segment => segment !== '' && segment !== 'command');
};`;

test('filtering after two splits keeps the flatMap separator out of every segment', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vs-filtered-split-'));
  try {
    const file = join(dir, 'paths.ts');
    writeFileSync(file, samples);
    // The final string proof takes about 7.6 million steps and can need more
    // than ten seconds on CI. Keep the default step limit under test.
    const report = await verify([file], { queryTimeoutMs: 60_000 });
    expect(report.diagnostics).toEqual([]);
    expect(report.verified).toContain('segmentPath');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
