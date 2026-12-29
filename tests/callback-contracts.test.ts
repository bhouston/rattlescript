import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import {
  compile,
  createVerificationSession,
  verify,
  verifyWithClauseCoverage,
  verifyWithAssumptions,
} from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'vts-callback-contracts-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const file = join(dir, 'twice.ts');
function save(code: string) {
  writeFileSync(file, code);
  return [file];
}

const example = `/**
 * @requires x >= 0n
 * @ensures growth: result >= x + 2n
 */
type Step = (x: bigint) => bigint;
/** @requires n >= 0n
 * @ensures result >= n + 4n */
function twice(step: Step, n: bigint): bigint { return step(step(n)); }
function addTwo(k: bigint): bigint { return k + 2n; }
function addTen(n: bigint): bigint { return n + 10n; }
function identity(x: bigint): bigint { return x; }
export function demo(): bigint { return twice(addTwo, 0n) + twice(addTen, 1n); }`;

test('the same symbolic contract works for distinct implementations with renamed parameters and no runtime wrapper', async () => {
  const report = await verifyWithAssumptions(save(example));
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toEqual(['twice', 'addTwo', 'addTen', 'identity', 'demo']);
  expect(report.assumptions[0].parameters[0]).toEqual({ name: 'step', sort: 'Step' });
  const { outputs, diagnostics } = await compile([file], { checkedExports: true });
  expect(diagnostics).toEqual([]);
  expect(outputs[0].javascript).toContain('return step(step(n))');
  expect(outputs[0].javascript).not.toContain('requires(');
  const { demo } = await import(/* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(outputs[0].javascript));
  expect(demo()).toBe(25n);
});

test.each([false, true])(
  'the receiver uses precisely the declared relation and checks both arguments with inlineCalls=%s',
  async (inlineCalls) => {
    const check = (code: string) => verify(save(code), { inlineCalls });
    expect((await check(example.replace('result >= n', 'result === n'))).diagnostics[0]).toMatchObject({
      message: 'Postcondition failed',
      abstract: true,
    });
    for (const argument of ['step(n - 1n)', 'step(n) - 3n']) {
      const bad = await check(example.replace('step(step(n))', 'step(' + argument + ')'));
      expect(bad.diagnostics[0]).toMatchObject({ line: 8, message: 'Precondition failed calling Step' });
    }
  },
);

test('enforces domain inclusion independently of caller arguments and in contracts-only mode', async () => {
  const check = (condition: string) =>
    verify(
      save(
        example
          .replace('function addTwo', '/** @requires ' + condition + ' */\nfunction addTwo')
          .replace('addTwo, 0n', 'addTwo, 9n'),
      ),
      { contractsOnly: true },
    );
  expect((await check('k >= 0n')).diagnostics).toEqual([]);
  expect((await check('k >= -1n')).diagnostics).toEqual([]);
  expect((await check('k > 0n')).diagnostics[0]).toMatchObject({
    line: 13,
    message: 'Callback obligation failed: addTwo requires more than Step',
    counterexample: { k: '0' },
  });
  const report = await verify(save(example.replace('twice(addTwo,', 'twice(identity,')), { contractsOnly: true });
  expect(report.diagnostics[0]).toMatchObject({
    line: 12,
    message: 'Callback obligation failed: identity must satisfy Step',
  });
  expect(report.verified).not.toContain('demo');
});

test('edits to the alias invalidate the receiver and each candidate', async () => {
  const session = createVerificationSession();
  expect((await session.verify(save(example))).diagnostics).toEqual([]);
  const changed = await session.verify(save(example.replace('x + 2n', 'x + 3n')));
  expect(changed.diagnostics[0].message).toContain('addTwo must satisfy Step');
  expect(changed.verified).not.toContain('demo');
});

test('one concrete function can owe two different contracts', async () => {
  const code =
    example +
    `
/** @ensures result > m + 5n */
type Far = (m: bigint) => bigint;
function more(f: Far, n: bigint): bigint { return f(n); }
export function other(): bigint { return more(addTwo, 2n); }`;
  expect((await verify(save(code))).diagnostics[0].message).toContain('addTwo must satisfy Far');
  expect((await verify(save(code.replace('more(addTwo', 'more(addTen')))).diagnostics).toEqual([]);
});

test.each([
  ['return k + 2n;', 'throw 1n;', 'Unsupported callback body'],
  ['return k + 2n;', 'k += 2n; return k;', 'Unsupported callback body'],
  ['return k + 2n;', 'return identity(k);', 'Unsupported callback body'],
  ['function addTwo', '/** @trusted @ensures result > k */\nfunction addTwo', 'Expected a unary bigint callback'],
  ['function twice', 'export function twice', 'private function'],
  ['result >= x + 2n', 'result >= k + 2n', 'Use only the callback input'],
  ['result >= x + 2n', 'result > x / 2n', 'cannot divide'],
  ['result >= x + 2n', 'x + 2n', 'boolean callback condition'],
  ['result >= x + 2n', 'false', 'No result can satisfy the contract of Step'],
  ['@ensures growth: result >= x + 2n', '', 'needs an @ensures'],
])('rejects an unsupported or unsound use of %s as %s', async (before, after, message) => {
  const report = await verify(save(example.replace(before, after)));
  expect(report.diagnostics.map((d) => d.message)).toContainEqual(expect.stringContaining(message));
});

test('rejects a captured value and indirect exports of the receiver', async () => {
  const captured = 'const delta = 2n;\n' + example.replace('return k + 2n;', 'return k + delta;');
  expect((await verify(save(captured))).diagnostics[0].message).toContain('Unsupported callback body');
  const escapes = await verify(save(example + '\nexport { twice };'));
  expect(escapes.diagnostics[0].message).toContain('Call a callback receiver directly');
});

test('a contract can permit a decrease and use more than one postcondition', async () => {
  const code = `/** @requires x <= 0n
 * @ensures result < x
 * @ensures result >= x - 3n */
type Drop = (x: bigint) => bigint;
/** @requires n <= 0n
 * @ensures result < n && result >= n - 6n */
function down(change: Drop, n: bigint): bigint { return change(change(n)); }
function sub(k: bigint): bigint { return k - 2n; }
export function demo(): bigint { return down(sub, 0n); }`;
  expect((await verify(save(code))).diagnostics).toEqual([]);
  for (const replacement of ['k + 1n', 'k - 4n']) {
    const failed = await verify(save(code.replace('k - 2n', replacement)));
    expect(failed.diagnostics[0].message).toContain('sub must satisfy Drop');
  }
});

test('clause coverage checks the callback guarantee for both implementations', async () => {
  const ok = await verifyWithClauseCoverage(save(example));
  expect(ok.clauses.find((c) => c.name === 'Step' && c.clause === 'growth')).toMatchObject({
    status: 'proved',
    branches: ['proved', 'proved'],
  });
  const bad = await verifyWithClauseCoverage(save(example.replace('twice(addTwo,', 'twice(identity,')));
  expect(bad.clauses.find((c) => c.name === 'Step' && c.clause === 'growth')?.status).toBe('refuted');
});
