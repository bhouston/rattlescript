import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'rattlescript-advanced-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function check(code: string) {
  const file = join(dir, 'case.ts');
  writeFileSync(file, "import { requires, ensures, invariant, decreases, assert } from '@rattlescript/core';\n" + code);
  return verify([file], { numericMode: 'safe-integer' });
}

test('proves an array scan, a conservation law and signed division', async () => {
  const report = await verify(['examples/scan.ts', 'examples/transfer.ts', 'examples/division.ts']);
  expect(report.diagnostics).toEqual([]);
  expect(report.verified.toSorted()).toEqual(['findNonzero', 'transfer', 'wholeSeconds']);
}, 30_000);

test.each([
  ['i > 0n', 'n - i', 'i + 1n', 'Loop invariant failed on entry'],
  ['i <= n', 'n - i', 'i + 2n', 'Loop invariant not preserved'],
  ['i <= n', 'i - n', 'i + 1n', 'Loop measure may be negative'],
  ['i <= n', 'n - i', 'i', 'Loop measure did not strictly decrease'],
])('checks invariant %s, measure %s and update %s', async (predicate, measure, update, error) => {
  const report = await check(`
    function count(n: bigint): bigint {
      requires(n >= 0n);
      let i = 0n;
      while (i < n) {
        invariant(${predicate});
        decreases(${measure});
        i = ${update};
      }
      return i;
    }`);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.map((d) => d.message)).toContain(error);
});

test('checks preservation beyond the first iteration', async () => {
  const report = await check(`
    function count(n: bigint): bigint {
      let i = 0n;
      while (i < n) {
        invariant(i <= 1n);
        decreases(n - i);
        i = i + 1n;
      }
      return i;
    }`);
  expect(report.diagnostics[0]?.message).toBe('Loop invariant not preserved');
});

test('reports the empty array counterexample to an unchecked first element', async () => {
  const report = await check('function first(items: readonly number[]): number { return items[0]; }');
  expect(report.diagnostics[0]).toMatchObject({
    message: 'Array index out of bounds',
    counterexample: { 'items.length': '0' },
  });
});

test('rejects a negative index even on a nonempty array', async () => {
  const report = await check(`
    function before(items: readonly bigint[], i: number): bigint {
      requires(items.length > 0 && i < items.length);
      return items[i];
    }`);
  expect(report.diagnostics[0]?.message).toBe('Array index out of bounds');
  expect(Number(report.diagnostics[0]?.counterexample?.i)).toBeLessThan(0);
});

test.each(['/', '%'])('guards %s against zero divisors', async (op) => {
  const report = await check(`function unsafe(d: bigint): bigint { return 7n ${op} d; }`);
  expect(report.diagnostics[0]).toMatchObject({
    message: 'Division by zero',
    counterexample: { d: '0' },
  });
});

test('matches JavaScript truncation with negative divisors and dividends', async () => {
  const report = await check(`
    function signs(x: bigint): bigint {
      requires(x === -7n);
      assert(x / 3n === -2n && x % 3n === -1n);
      assert(x / -3n === 2n && x % -3n === -1n);
      assert(-x / -3n === -2n && -x % -3n === 1n);
      return x;
    }`);
  expect(report).toEqual({ verified: ['signs'], diagnostics: [] });
});

test('merges assigned locals across branches inside a loop', async () => {
  const report = await check(`
    function drain(n: bigint): bigint {
      requires(n >= 0n);
      ensures((r: bigint) => r === 0n);
      let i = n;
      while (i > 0n) {
        invariant(i >= 0n);
        decreases(i);
        if (i >= 2n) i = i - 2n;
        else i = i - 1n;
      }
      return i;
    }`);
  expect(report).toEqual({ verified: ['drain'], diagnostics: [] });
});

test('forgets entry values of variables modified only inside a branch', async () => {
  const report = await check(`
    function flag(n: bigint): boolean {
      ensures((r: boolean) => !r);
      let changed = false;
      let i = 0n;
      while (i < n) {
        invariant(i >= 0n);
        decreases(n - i);
        if (i === 1n) changed = true;
        i = i + 1n;
      }
      return changed;
    }`);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]?.message).toBe('Postcondition failed');
});

const inclusive = (annotation: string) => `
      function count(n: bigint): bigint {
        let i = 0n;
        while (i <= n) {
          ${annotation}
          i = i + 1n;
        }
        return i;
      }`;
test('requires loop annotations in order', async () => {
  const report = await check(inclusive('decreases(n - i); invariant(i >= 0n);'));
  expect(report.diagnostics[0]?.message).toMatch(/Unsupported loop/);
});
test.each(['invariant(i >= 0n);', 'decreases(n - i);'])(
  'infers the other loop annotation beside %s',
  async (annotation) => {
    expect(await check(inclusive(annotation))).toMatchObject({ verified: ['count'], diagnostics: [] });
  },
);

test('labels abstract loop states instead of promising a reproducible input', async () => {
  const result = await check(`
    function one(): bigint {
      ensures((r:bigint)=>r===1n);
      let i=0n;
      let j=0n;
      while(i<1n){
        invariant(i>=0n && i<=1n);
        decreases(1n-i);
        i=i+1n;
        j=j+1n;
      }
      return j;
    }`);
  expect(result.diagnostics[0]).toMatchObject({ message: 'Postcondition failed', abstract: true });
});
