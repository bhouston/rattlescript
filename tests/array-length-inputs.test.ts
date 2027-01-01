import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
import { expectProofPair } from './proof-pair.js';

test.each([
  'string | (string | string[])[]',
  'readonly (string | number)[]',
  'ReadonlyArray<{ value: unknown }>',
  'number[] | { x:number; y:number }[]',
])('read only the length of %s', async (type) => {
  await expectProofPair({
    source: `/** @ensures target: result === (xs.length === 0) */
      export function subject(xs:${type}):boolean { return xs.length === 0; }`,
    property: 'result === (xs.length === 0)',
    replacement: 'result !== (xs.length === 0)',
    witness: {},
  });
});

test.each(['number[] | { a: number }[]', 'string | (string | string[])[]'])('return the length of %s', async (type) => {
  await expectProofPair({
    source: `/** @ensures target: result === rows.length */
export function subject(rows: ${type}): number { return rows.length; }`,
    property: 'result === rows.length',
    replacement: 'result > 0',
    witness: {},
  });
});

test('an unread string or symbol key needs no element representation', async () => {
  await expectProofPair({
    source: `type Saved = { target: object; key: string | symbol };
/** @ensures target: Object.is(result, saved.length) */
export const subject = (saved: Saved[]): number => saved.length;`,
    property: 'Object.is(result, saved.length)',
    replacement: 'result > 0',
    witness: {},
  });
});

test('a read of a string or symbol key still needs element information', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'symbol-key-'));
  try {
    const file = join(dir, 'read.ts');
    writeFileSync(
      file,
      `type Saved = { target: object; key: string | symbol };
/** @ensures true */
export const read = (saved: Saved[]): boolean => saved.length > 0 && saved[0].key === 'x';`,
    );
    const report = await verify([file]);
    expect(report.verified).toEqual([]);
    expect(report.diagnostics[0]?.message).toContain('A field with different scalar types');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
