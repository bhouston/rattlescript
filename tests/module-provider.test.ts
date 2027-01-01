import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { verifyWithAssumptions } from '../packages/core/src/verify.js';

const clock = `let source: () => number = () => 0;
/** @ensures target: typeof result === 'number' */
export const now = (): number => {
  return source();
};
export function setSource(next: () => number): void {
  source = next;
}`;

async function check(code: string) {
  const dir = mkdtempSync(join(tmpdir(), 'vs-provider-'));
  try {
    const path = join(dir, 'clock.ts');
    writeFileSync(path, code);
    return await verifyWithAssumptions([path], { proofLevels: true });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('a replaceable provider has an arbitrary result and can throw', async () => {
  const report = await check(clock);
  expect(report.proofLevels).toMatchObject([{ name: 'now', level: 'conditional' }]);
  expect(report.assumptions[0]?.trusted).toContainEqual(
    expect.objectContaining({ name: 'source', declaration: expect.stringContaining('callback') }),
  );
  expect(report).toMatchObject({ verified: ['now'], diagnostics: [], mayThrow: ['now'] });
});

test('a replacement need not return the initial value', async () => {
  const report = await check(clock.replace("typeof result === 'number'", 'result === 0'));
  expect(report.diagnostics).toMatchObject([
    { clause: 'target', line: 2, message: 'Postcondition failed', counterexample: { $result: expect.any(String) } },
  ]);
});

test('an untyped replacement blocks the check', async () => {
  const report = await check(clock.replace('next: () => number', 'next: any'));
  expect(report.diagnostics.map((d) => d.message).join(' ')).toContain('is assigned again');
});

test('a caller cannot assume the provider has no effects', async () => {
  const report = await check(
    clock +
      `
/** @ensures typeof result === 'number' */
export function outer(): number { return now(); }`,
  );
  expect(report.diagnostics.map((d) => d.message).join(' ')).toContain('change shared state');
});

test('a wrapper cannot observe state after a call', async () => {
  const report = await check(clock.replace('return source();', 'source(); return 0;'));
  expect(report.diagnostics.map((d) => d.message).join(' ')).toContain('is assigned again');
});

test('the postcondition cannot rely on shared state', async () => {
  const report = await check('const shared = 0;\n' + clock.replace("typeof result === 'number'", 'result === shared'));
  expect(report.diagnostics.map((d) => d.message).join(' ')).toContain('is assigned again');
});
