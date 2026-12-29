import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { compile, createVerificationSession, verify, verifyWithAssumptions } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-callbacks-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
function save(source: string, name = 'example.vts') {
  const file = join(dir, name);
  writeFileSync(file, source);
  return file;
}
const twice = `function twice(f: IncreasingBigInt, n: bigint): bigint
  ensures result > n + 1n;
{ return f(f(n)); }`;
const users = `
function increment(n: bigint): bigint { return n + 1n; }
function addTen(n: bigint): bigint { return n + 10n; }
export function small(n: bigint): bigint ensures result > n + 1n; { return twice(increment, n); }
export function large(n: bigint): bigint ensures result > n + 1n; { return twice(addTen, n); }`;

test('one abstract proof serves both concrete implementations and leaves runtime dispatch intact', async () => {
  const file = save(twice + users);
  const report = await compile([file], { checkedExports: true });
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toEqual(['twice', 'increment', 'addTen', 'small', 'large']);
  const { small, large } = await import(
    /* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(report.outputs[0].javascript)
  );
  expect(small(-5n)).toBe(-3n);
  expect(large(-5n)).toBe(15n);
  expect(report.outputs[0].declarations).not.toContain('IncreasingBigInt');
});

test('TypeScript aliases resolve by binding and assumption reports expose the callback', async () => {
  const file = save(
    `import { type IncreasingBigInt as Step, ensures } from "@verifyscript/core";
  function twice(f: Step, n: bigint): bigint { ensures((r: bigint) => r > n + 1n); return f(f(n)); }
  function increment(n: bigint): bigint { return n + 1n; }
  export function run(n: bigint): bigint { return twice(increment, n); }`,
    'example.ts',
  );
  const report = await verifyWithAssumptions([file]);
  expect(report.diagnostics).toEqual([]);
  expect(report.assumptions[0].parameters[0]).toEqual({ name: 'f', sort: 'IncreasingBigInt' });
  expect(report.assumptions[2].callees).toEqual(['increment', 'twice']);
});

test('inlining the receiver preserves the callback abstraction at the caller', async () => {
  const file = save(twice + users.replace('> n + 1n', '=== n + 2n'));
  const report = await compile([file], { inlineCalls: true });
  expect(report.verified).toEqual(['twice', 'increment', 'addTen', 'large']);
  expect(report.diagnostics[0]).toMatchObject({ message: 'Postcondition failed', abstract: true });
  expect(report.outputs).toEqual([]);
});

test('the contract permits unequal jumps even with inlining enabled', async () => {
  const file = save(twice.replace('> n + 1n', '=== n + 2n') + users);
  const report = await compile([file], { inlineCalls: true });
  expect(report.diagnostics[0]).toMatchObject({ message: 'Postcondition failed', abstract: true });
  expect(report.outputs).toEqual([]);
});

test('changing a candidate invalidates only dependent proofs and reports the argument location', async () => {
  const session = createVerificationSession();
  const file = save(twice + users);
  expect((await session.verify([file])).diagnostics).toEqual([]);
  save(twice + users.replace('return n + 1n;', 'return n;'));
  const report = await session.verify([file]);
  expect(report.verified).toEqual(['twice', 'addTen', 'large']);
  expect(report.reused).toBe(3);
  expect(report.diagnostics[0]).toMatchObject({
    line: 6,
    message: expect.stringContaining('Callback obligation failed: increment'),
  });
  const model = report.diagnostics[0].counterexample!;
  expect(model.n).toBe(model.$result);
});

test.each([
  ['requires n >= 0n; { return n + 1n; }', 'Callback obligation failed'],
  ['{ throw 1n; }', 'Unsupported callback body'],
  ['{ captured = n; return n + 1n; }', 'Unsupported callback body'],
  ['{ return captured + n; }', 'Unsupported callback body'],
  ['{ return candidate(n); }', 'Unsupported callback body'],
  ['{ return n / n; }', 'Unsupported callback body'],
])('rejects unsupported candidates %s', async (body, message) => {
  const file = save(`${twice}
  ${body.includes('captured') ? 'let captured = 1n;' : ''}
  function candidate(n: bigint): bigint ${body}
  function run(n: bigint): bigint { return twice(candidate,n); }`);
  const report = await compile([file]);
  expect(report.diagnostics.some((d) => d.message.startsWith(message))).toBe(true);
  expect(report.outputs).toEqual([]);
});

test('the callback must work for negative inputs even when the caller excludes them', async () => {
  const file = save(`${twice}
    function step(n: bigint): bigint ensures result === n * 2n + 1n; { return n * 2n + 1n; }
    function run(n: bigint): bigint requires n >= 0n; { return twice(step,n); }`);
  const report = await compile([file]);
  expect(report.diagnostics[0].message).toContain('Callback obligation failed');
  expect(BigInt(report.diagnostics[0].counterexample!.n)).toBeLessThan(0n);
});

test('unchecked external callers cannot supply arbitrary callbacks', async () => {
  const report = await compile([save('export ' + twice)]);
  expect(report.diagnostics[0].message).toContain('private');
  expect(report.outputs).toEqual([]);
});

test('a structurally identical function type cannot provide the growth assumption', async () => {
  const report = await verify([save(twice.replace('IncreasingBigInt', '(n: bigint) => bigint'))]);
  expect(report.diagnostics.length).toBeGreaterThan(0);
});

test('a function imported from another module cannot discharge the callback obligation', async () => {
  const other = save('export function step(n: bigint): bigint { return n + 1n; }', 'step.ts');
  const file = save(
    `import type { IncreasingBigInt } from '@verifyscript/core';
    import { step } from './step.js';
    function twice(f: IncreasingBigInt, n: bigint): bigint { return f(f(n)); }
    export function run(n: bigint): bigint { return twice(step,n); }`,
    'run.ts',
  );
  const report = await verify([file, other]);
  expect(report.diagnostics[0].message).toContain('declared in this module');
});
