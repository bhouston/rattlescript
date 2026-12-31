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

const shared = `
interface Item { size: number }
const VALUE: Item = Object.freeze({ size: 1 });
/** @ensures result.size === 1 */
export function get(): Item { return VALUE; }
`;

test.each([
  ['an object that escapes', answer.replace('Object.freeze', ''), /can change it/],
  [
    'a shadowed Object.freeze',
    'const Object = {freeze(_x: Item) { return { size: 2 }; }};' + shared,
    /VALUE is a module constant whose value is unknown/,
  ],
  [
    'a caller writing through a mutable type',
    shared +
      `
/** @ensures result === 2 */
export function mutate(): number { const obj = get(); obj.size = 2; return obj.size; }`,
    /obj.size is changed here/,
  ],
  [
    'a caller assuming distinct results',
    shared +
      `
/** @ensures result */
export function distinct(): boolean { const a = get(); const b = get(); return a !== b; }`,
    /^Postcondition failed/,
  ],
] as const)('rejects %s', async (_, source, reason) => {
  const dir = mkdtempSync(join(tmpdir(), 'vts-frozen-'));
  try {
    const file = join(dir, 'subject.ts');
    writeFileSync(file, source);
    const report = await verify([file]);
    expect(report.verified).toEqual(source.startsWith(shared) ? ['get'] : []);
    expect(report.diagnostics).toMatchObject([{ message: expect.stringMatching(reason) }]);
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
