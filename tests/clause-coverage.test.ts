import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { ClauseInventory } from '../packages/core/src/clause-coverage.js';
import { verifyWithClauseCoverage, verifyWithEvidence } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'rts-clauses-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
function fixture(name: string, code: string) {
  const file = join(dir, name);
  writeFileSync(file, code);
  return file;
}

const quotient = `/**
 * @requires d > 0n
 * @ensures sign: result >= 0n
 * @ensures exact: result * d === 5n
 */
export function quotient(d: bigint): bigint { return 5n / d; }`;
const broken = fixture('quotient.ts', quotient);
const good = fixture('bound.ts', quotient.replace('===', '<='));

test('records successful clauses before a failed clause without publishing failed evidence', async () => {
  const report = await verifyWithClauseCoverage([broken]);
  expect(report.clauses).toMatchObject([
    { name: 'quotient', kind: 'requires', status: 'assumed' },
    { line: 3, column: 4, clause: 'sign', status: 'proved' },
    { line: 4, column: 4, clause: 'exact', status: 'refuted', reason: 'Postcondition failed' },
  ]);
  expect(report.diagnostics[0]).not.toHaveProperty('kind');
  expect((await verifyWithEvidence([broken])).evidence).toEqual([]);
  const valid = await verifyWithClauseCoverage([good]);
  expect(valid.verified).toEqual(['quotient']);
  expect(valid.clauses.map((item) => item.status)).toEqual(['assumed', 'proved', 'proved']);
});

test('a dropped goal is still inventoried, even with division safety and another clause proved', async () => {
  const inventory = new ClauseInventory();
  inventory.read(good);
  const evidence = (await verifyWithEvidence([good])).evidence[0].goals;
  expect(evidence.some((goal) => goal.violation === 'Division by zero')).toBe(true);
  for (const goal of evidence)
    if (goal.clause === 'sign') inventory.goals.push({ ...goal, kind: 'ensures', expected: 1, status: 'proved' });
  expect(inventory.report([], []).map((c) => c.status)).toEqual(['assumed', 'proved', 'unchecked']);
});

test('distinguishes unreachable returns, partial checks, and unvisited clauses', async () => {
  const file = fixture(
    'paths.ts',
    `/**
 * @requires n >= 0
 * @ensures first: result >= 0
 * @ensures split: result === 1
 * @ensures later: result === result
 */
export function choose(n: number): number {
  if (n < 0) return -1;
  if (n === 0) return 1;
  return 2;
}`,
  );
  const report = await verifyWithClauseCoverage([file]);
  expect(report.clauses.slice(1)).toMatchObject([
    { status: 'proved', branches: ['unreachable', 'proved', 'proved'] },
    { status: 'refuted', branches: ['unreachable', 'proved', 'refuted'] },
    { status: 'unchecked', branches: ['unchecked', 'unchecked', 'unchecked'] },
  ]);
});

test('preserves unsupported expressions, trusted sources, and inconclusive native clauses', async () => {
  const bad = fixture(
    'unsupported.ts',
    '/** @ensures result === Math.asinh(x) */\nexport function f(x: number): number { return x; }',
  );
  const trusted = fixture(
    'trusted.ts',
    '/**\n * @trusted\n * @ensures result === x\n */\nexport function g(x: number): number { return x; }',
  );
  const limit = fixture(
    'cubes.rts',
    `export function cubes(a: bigint, b: bigint, c: bigint): boolean
    requires a > 0n && b > 0n && c > 0n;
    ensures impossible: !result;
    { return a * a * a + b * b * b === c * c * c; }`,
  );
  const report = await verifyWithClauseCoverage([bad, trusted, limit], { queryResourceLimit: 200000 });
  expect(report.clauses).toMatchObject([
    { status: 'assumed' },
    { clause: 'impossible', status: 'inconclusive' },
    { file: trusted, status: 'trusted' },
    { file: bad, status: 'unsupported', reason: expect.stringContaining('External methods') },
  ]);
});

const run = (...args: string[]) =>
  spawnSync(process.execPath, ['--import', 'tsx', 'packages/cli/src/cli.ts', 'check', ...args], { encoding: 'utf8' });
test('CLI reports clause coverage in text and JSON and rejects missing proofs', () => {
  const ok = run('--require-clause-coverage', good);
  expect(ok.stdout).toContain('2/2 proof clauses proved');
  expect(ok.status).toBe(0);
  const bad = run('--clause-coverage', '--json', broken);
  expect(bad.status).toBe(1);
  const unreachable = fixture(
    'dead.ts',
    `/** @requires n >= 0n */
export function nonnegative(n: bigint): bigint {
  if (n < 0n) {
    /** @assert n > 0n */
    return -1n;
  }
  return n;
}`,
  );
  const dead = run('--require-clause-coverage', unreachable);
  expect(dead.status).toBe(1);
  expect(dead.stdout).toContain('unreachable');
  expect(dead.stdout).toContain('1 verified');
  expect(JSON.parse(bad.stdout).clauses.at(-1)).toMatchObject({ status: 'refuted' });
});

test('checks annotations with local aliases, class methods and source spans on the same line', async () => {
  const file = fixture(
    'aliases.ts',
    `import { ensures as prove } from '@verifyscript/core';
export function inc(x: bigint): bigint {
  prove((r: bigint) => r > x); prove((r: bigint) => r === x + 1n);
  return x + 1n;
}
export class Demo {
  /** @ensures result === 1 */
  method(): number { return 1; }
}`,
  );
  const report = await verifyWithClauseCoverage([file]);
  expect(report.diagnostics).toEqual([]);
  expect(report.clauses).toMatchObject([
    { file, name: 'inc', line: 3, column: 3, status: 'proved' },
    { file, name: 'inc', line: 3, column: 32, status: 'proved' },
    { file, name: 'Demo.method', line: 7, status: 'proved' },
  ]);
});
