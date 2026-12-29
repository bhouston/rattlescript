import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-modular-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function check(source: string) {
  const file = join(dir, 'calls.ts');
  writeFileSync(file, "import { requires, ensures, assert } from '@verifyscript/core';\n" + source);
  return verify([file]);
}

test('a caller cannot rely on implementation details beyond the contract', async () => {
  const report = await check(`
    function caller(): bigint {
      ensures((r: bigint) => r === 1n);
      return positive();
    }
    function positive(): bigint {
      ensures((r: bigint) => r > 0n);
      return 1n;
    }`);
  expect(report.verified).toEqual(['positive']);
  expect(report.diagnostics[0]).toMatchObject({ message: 'Postcondition failed', abstract: true });
}, 30_000);

test('applies all guarantees and checks the precondition first', async () => {
  const report = await check(`
    function identity(x: bigint): bigint {
      requires(x > 0n);
      ensures((r: bigint) => r >= x);
      ensures((r: bigint) => r <= x);
      return x;
    }
    function good(x: bigint): bigint {
      ensures((r: bigint) => r === x);
      return x > 0n ? identity(x) : x;
    }
    function bad(): bigint { return identity(0n); }`);
  expect(report.verified).toEqual(['identity', 'good']);
  expect(report.diagnostics.map((d) => d.message)).toEqual(['Precondition failed calling identity']);
});

test('keeps inlining functions without postconditions', async () => {
  const report = await check(`
    function plus(x: bigint): bigint { return x + 1n; }
    function caller(n: bigint): bigint {
      assert(plus(n) > n);
      return n;
    }`);
  expect(report.diagnostics).toEqual([]);
});

test('an unreachable call cannot constrain reachable results', async () => {
  const report = await check(`
    function positive(x: bigint): bigint {
      requires(x > 0n);
      ensures((r: bigint) => r > 0n && r === x);
      return x;
    }
    function caller(): bigint {
      ensures((r: bigint) => r > 0n);
      return false ? positive(-1n) : 0n;
    }`);
  expect(report.diagnostics[0]?.message).toBe('Postcondition failed');
});

test('verifies a branching call graph within the expression budget', async () => {
  // Expanding both calls at every level would visit over a million leaves.
  const source = Array.from(
    { length: 21 },
    (_, i) => `
    function f${i}(x: boolean): boolean {
      ensures((r: boolean) => r === x);
      return ${i === 0 ? 'x' : 'f' + (i - 1) + '(x) && f' + (i - 1) + '(x)'};
    }`,
  ).join('\n');
  const report = await check(source);
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toHaveLength(21);
});
