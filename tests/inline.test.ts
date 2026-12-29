import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { compile, verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-inline-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const file = join(dir, 'inline.vts');
const options = { inlineCalls: true };
const helper = `
  function next(n: bigint): bigint
    requires n >= 0n;
    ensures result > n;
  {
    if (n === 0n) return 1n;
    let value = n;
    value = value + 1n;
    return value;
  }
`;

test('expands direct calls with separate locals, including arguments and multiple exits', async () => {
  writeFileSync(
    file,
    helper +
      `
    export function twice(value: bigint): bigint
      requires value >= 0n;
      ensures result === value + 2n;
    { return next(next(value)); }`,
  );
  expect((await verify([file])).diagnostics[0]).toMatchObject({ message: 'Postcondition failed', abstract: true });
  const { outputs, diagnostics } = await compile([file], options);
  expect(diagnostics).toEqual([]);
  const module = await import(/* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(outputs[0]!.javascript));
  expect(module.twice(0n)).toBe(2n);
  expect(module.twice(3n)).toBe(5n);
  const result = execFileSync(
    process.execPath,
    ['--import', 'tsx', 'packages/cli/src/cli.ts', 'check', '--inline-calls', '--json', file],
    { encoding: 'utf8' },
  );
  expect(JSON.parse(result).diagnostics).toEqual([]);
});

test('keeps preconditions and reports concrete failures from inlined results', async () => {
  writeFileSync(
    file,
    helper +
      `
    function bad(): bigint { return next(-1n); }
    function wrong(): bigint
      ensures result === 3n;
    { return false ? next(-1n) : next(1n); }`,
  );
  const report = await compile([file], options);
  expect(report.outputs).toEqual([]);
  expect(report.diagnostics).toMatchObject([
    { message: 'Precondition failed calling next' },
    { message: 'Postcondition failed', counterexample: { $result: '2' } },
  ]);
  expect(report.diagnostics[1]?.abstract).toBeUndefined();
});

test('keeps summaries for nested and recursive calls', async () => {
  writeFileSync(
    file,
    helper +
      `
    function wrapper(): bigint
      ensures result > 0n;
    { return next(0n); }
    function nested(): bigint
      ensures result === 1n;
    { return wrapper(); }
    function count(n: bigint): bigint
      requires n >= 0n;
      ensures result >= 0n;
      decreases n;
    { return n === 0n ? 0n : count(n - 1n) + 1n; }
    function recursive(): bigint
      ensures result === 0n;
    { return count(0n); }`,
  );
  const report = await verify([file], options);
  expect(report.verified).toEqual(['next', 'wrapper', 'count']);
  expect(report.diagnostics).toMatchObject(
    Array.from({ length: 2 }, () => ({ message: 'Postcondition failed', abstract: true })),
  );
});

test('rejects unsupported recursion before expanding a caller', async () => {
  writeFileSync(
    file,
    `
    function recurse(): bigint
      ensures result === 1n;
    { return recurse(); }
    function caller(): bigint { return recurse(); }`,
  );
  const report = await verify([file], options);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics).toMatchObject([
    { message: 'Recursive call to recurse requires decreases' },
    { message: 'Unverified callee recurse' },
  ]);
});

test('retains guarantees proved with the callee’s own inlining budget', async () => {
  writeFileSync(
    file,
    helper +
      `
    function wrapper(): bigint
      ensures result === 1n;
    { return next(0n); }
    function outer(): bigint
      ensures result === 1n;
    { return wrapper(); }`,
  );
  expect((await verify([file], options)).diagnostics).toEqual([]);
});
