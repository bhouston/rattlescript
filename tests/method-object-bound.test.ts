import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
import { expectProofPair } from './proof-pair.js';

test('a method preserves the identity of its object parameter', async () => {
  await expectProofPair({
    source: `export class Settings {
      strict: boolean = false
      /** @ensures target: Object.is(result, base) */
      same<T extends object>(base: T): T { return base; }
    }`,
    property: 'Object.is(result, base)',
    replacement: '!Object.is(result, base)',
    name: 'Settings.same',
    witness: {},
  });
});

test('two arguments of the same object type need not have the same identity', async () => {
  await expectProofPair({
    source: `export class Settings {
      /** @ensures target: Object.is(result, left) */
      first<T extends object>(left: T, right: T): T { return left; }
    }`,
    property: 'Object.is(result, left)',
    replacement: 'Object.is(result, right)',
    name: 'Settings.first',
    witness: {},
  });
});

test('a type parameter that includes numbers does not qualify for identity comparison', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'method-bound-'));
  try {
    const path = join(dir, 'case.ts');
    writeFileSync(
      path,
      `export class Settings {
      /** @ensures result === base */
      same<T extends object | number>(base: T): T { return base; }
    }`,
    );
    const { verified, diagnostics } = await verify([path]);
    expect(verified).toEqual([]);
    expect(diagnostics[0]?.message).toMatch(/Cannot compare/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
