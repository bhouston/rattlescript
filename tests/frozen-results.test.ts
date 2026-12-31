import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
import { expectProofPair } from './proof-pair.js';

const answer = `
interface Answer { readonly kind: 'absent' | 'found' }
const ABSENT: Answer = Object.freeze({ kind: 'absent' });
/** @ensures target: implies(text === '', result.kind === 'absent') */
export function answer(text: string): Answer {
  if (text === '') return ABSENT;
  return { kind: 'found' };
}`;

test('a frozen module object supplies its actual fields on the branch that returns it', async () => {
  await expectProofPair({
    source: answer,
    name: 'answer',
    property: "implies(text === '', result.kind === 'absent')",
    replacement: "implies(text === '', result.kind === 'found')",
    witness: { text: '""' },
  });
});

test('a type annotation alone cannot protect an object that escapes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vts-frozen-'));
  try {
    const file = join(dir, 'subject.ts');
    writeFileSync(file, answer.replace('Object.freeze', ''));
    const report = await verify([file]);
    expect(report.verified).toEqual([]);
    expect(report.diagnostics[0]?.message).toMatch(/can change it/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a parameter cannot capture a scalar in the module initializer', async () => {
  await expectProofPair({
    source: `
const code = 7;
interface Status { readonly code: number }
const SUCCESS: Status = Object.freeze({ code: code });
/**
 * @requires code === 1
 * @ensures target: result.code === 7
 */
export function subject(code: number): Status { return SUCCESS; }`,
    property: 'result.code === 7',
    replacement: 'result.code === code',
    witness: { code: '1' },
  });
});
