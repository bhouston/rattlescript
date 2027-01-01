import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
import { expectProofPair } from './proof-pair.js';

const delays = `const DELAYS: readonly number[] = [2, 5, 15];
const MAX_ATTEMPTS = DELAYS.length + 1;
/** @ensures target: result === (attempt < 4) */
export function subject(attempt: number): boolean {
  return attempt < MAX_ATTEMPTS;
}`;

const mark = `const MARK = String.fromCharCode(0xfeff);
/** @ensures target: implies(text === '', result === '') */
export function subject(text: string): string {
  return text.replaceAll(MARK, '');
}`;

const limit = `/** @ensures result === n + 1 */
function next(n: 1 | 2): number { return n + 1; }
const LIMIT = next(1);
/** @ensures target: result === (n < 2) */
export function subject(n: number): boolean {
  return n < LIMIT;
}`;

test('the length of a private constant array', () =>
  expectProofPair({
    source: delays,
    property: 'result === (attempt < 4)',
    replacement: 'implies(attempt === 3, !result)',
    witness: { attempt: '3' },
  }));

test('the built-in String.fromCharCode with a literal code unit', () =>
  expectProofPair({
    source: mark,
    property: "implies(text === '', result === '')",
    replacement: "implies(text === '', result !== '')",
    witness: { text: '""' },
  }));

test('a local arithmetic call with a literal argument', () =>
  expectProofPair({
    source: limit,
    property: 'result === (n < 2)',
    replacement: 'implies(n === 1, !result)',
    witness: { n: '1' },
  }));

test.each([
  'export ' + delays,
  delays.replace('readonly ', '') + '\nDELAYS.push(9);',
  "const String = { fromCharCode(_n: number) { return 'x'; } };\n" + mark,
  limit.replace('return n + 1;', 'n = 2; return n + 1;'),
  limit.replace('next(1)', 'next(Math.random() < 0.5 ? 1 : 2)'),
])('refuse a constant with an unstable value: %s', async (source) => {
  const root = mkdtempSync(join(tmpdir(), 'derived-constants-'));
  try {
    const file = join(root, 'subject.ts');
    writeFileSync(file, source);
    const report = await verify([file]);
    expect(report.verified).not.toContain('subject');
    expect(report.diagnostics.map((d) => d.message).join()).toMatch(/module constant whose value is unknown/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
