import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
import { expectProofPair } from './proof-pair.js';

const source = `type Kind = 'word' | 'number'
const WORDS: readonly string[] = ['a', 'b']
const DIGITS: readonly string[] = ['0']
const ALLOWED: Record<Kind, readonly string[]> = { word: WORDS, number: DIGITS }

/** @ensures target: result.length >= 1 */
export function allowed(kind: Kind): readonly string[] {
  return ALLOWED[kind].slice()
}`;

test('copies a private array out of a table', () =>
  expectProofPair({
    source,
    name: 'allowed',
    property: 'result.length >= 1',
    replacement: 'result.length >= 2',
    witness: { kind: '"number"' },
  }));

test('the key selects the actual contents', () =>
  expectProofPair({
    source: source.replace('result.length >= 1', "implies(kind === 'word', result[0] === 'a')"),
    name: 'allowed',
    property: "implies(kind === 'word', result[0] === 'a')",
    replacement: "implies(kind === 'word', result[0] === '0')",
    witness: { kind: '"word"' },
  }));

test.each([
  [source.replace('.slice()', ''), /A caller can change a shared array/],
  [source + '\nexport { WORDS };', /contents are unknown/],
  [source + '\nconst other = DIGITS;', /contents are unknown/],
  [source + '\nexport { ALLOWED };', /contents are unknown/],
  [source.replace("type Kind = 'word' | 'number'", 'type Kind = string'), /no row for this key/],
  [source + '\nArray.prototype.slice = function () { return []; };', /replace|change|slice/],
] as const)('refuse an unsafe copy %#', async (code, message) => {
  const root = mkdtempSync(join(tmpdir(), 'table-copies-'));
  try {
    const file = join(root, 'subject.ts');
    writeFileSync(file, code);
    const report = await verify([file]);
    expect(report.verified).not.toContain('allowed');
    expect(report.diagnostics.map((d) => d.message).join()).toMatch(message);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
