import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'rattlescript-source-paths-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

test('rejects a misspelled JSDoc guarantee and checks it once corrected', async () => {
  const path = join(dir, 'contract.js');
  const source = `/**
 * @param {bigint} x
 * @returns {bigint}
 * @requires x >= 0n
 * @ensure result >= 0n
 */
export function negate(x) { return -x; }`;
  writeFileSync(path, source);
  const bad = await verify([path]);
  expect(bad.verified).toEqual([]);
  expect(bad.diagnostics).toContainEqual(
    expect.objectContaining({ message: 'Unknown contract tag @ensure. Did you mean @ensures?' }),
  );
  writeFileSync(path, source.replace('@ensure', '@ensures'));
  const corrected = await verify([path]);
  expect(corrected.verified).toEqual([]);
  expect(corrected.diagnostics).toContainEqual(expect.objectContaining({ message: 'Postcondition failed' }));
});

test('checks a native source using the host platform path', async () => {
  const path = join(dir, 'native.rts');
  writeFileSync(path, 'export function identity(x: bigint): bigint ensures result === x; { return x; }');
  const report = await verify([path]);
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toEqual(['identity']);
});

test('strict postcondition policy applies after resolving a native source path', async () => {
  const path = join(dir, 'strict.rts');
  writeFileSync(
    path,
    `export function missing(x: bigint): bigint { return x; }
     export function trivial(x: bigint): bigint ensures true; { return x; }
     export function specified(x: bigint): bigint ensures result === x; { return x; }`,
  );
  const report = await verify([path], { requirePostconditions: true });
  expect(report.verified).toEqual(['specified']);
  expect(report.diagnostics.map((d) => d.message)).toEqual([
    'Expected an explicit postcondition other than true for missing',
    'Expected an explicit postcondition other than true for trivial',
  ]);
  expect(report.diagnostics.every((d) => d.file === path)).toBe(true);
});

test('checks a root and its imported root only once', async () => {
  const dependency = join(dir, 'dependency.ts');
  const root = join(dir, 'root.ts');
  writeFileSync(dependency, 'export function identity(x: bigint): bigint { return x; }');
  writeFileSync(
    root,
    "import { identity } from './dependency.js'; export function use(x: bigint): bigint { return identity(x); }",
  );
  const report = await verify([root, dependency]);
  expect(report.diagnostics).toEqual([]);
  expect(report.verified.toSorted()).toEqual(['identity', 'use']);
});
