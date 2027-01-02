import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { schema } from '../packages/cli/src/config.js';

const root = mkdtempSync(join(tmpdir(), 'vsc-groups-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const safe = { name: 'safe', files: ['a.ts'], safeInteger: true, heapSize: '512m' };
function fixture(checks: unknown[], prefix = '') {
  const cwd = mkdtempSync(join(root, 'project-'));
  const write = (name: string, source: string) => writeFileSync(join(cwd, name), source);
  for (const name of ['a.ts', 'b.ts'])
    write(name, '/** @ensures result === x */ export function echo(x: number): number {return x;}');
  write('tsconfig.json', '{"compilerOptions":{"strict":true},"files":["a.ts"]}');
  write('empty.ts', 'export const answer = 42;');
  write('verify.config.js', prefix + 'export default ' + JSON.stringify({ checks }));
  return (...args: string[]) =>
    spawnSync(process.execPath, [resolve('packages/cli/dist/cli.js'), ...args], { cwd, encoding: 'utf8' });
}

test('one config evaluation, separate projects and source identities, one review per declaration', () => {
  const run = fixture(
    [
      safe,
      { name: 'again', project: 'tsconfig.json', safeInteger: true, assumeStableGlobals: true },
      { ...safe, name: 'other', files: ['b.ts'] },
    ],
    "import {writeFileSync} from 'node:fs';writeFileSync('loaded','',{flag:'wx'});",
  );
  const p = run('--json', '--review');
  expect(p.status, p.stderr + p.stdout).toBe(0);
  const r = JSON.parse(p.stdout);
  expect(r.complete).toBe(true);
  expect(r.groups.map((g: { verified: number }) => g.verified)).toEqual([1, 1, 1]);
  expect(r.verified).toEqual(['echo', 'echo']);
  expect(r.proofLevels.map((x: { level: string }) => x.level)).toEqual(['conditional', 'core']);
  expect(r.groups[0].proofLevels[0].level).toBe('core');
  expect(r.groups[1].proofLevels[0].level).toBe('conditional');
  expect(r.strength).toHaveLength(2);
  expect(r.summaries).toHaveLength(2);
  expect(r.review).toHaveLength(6);
}, 60000);

test('settings stay local, failures have a group, fail-fast skips later groups', () => {
  const run = fixture([safe, { name: 'nan', files: ['a.ts'] }, { ...safe, name: 'last' }]);
  const p = run('--json');
  expect(p.status, p.stderr + p.stdout).toBe(1);
  expect(JSON.parse(p.stdout)).toMatchObject({
    complete: true,
    groups: [{ status: 'passed' }, { status: 'failed' }, { status: 'passed' }],
    diagnostics: [{ group: 'nan' }],
  });
  const stopped = run('check', '--json', '--fail-fast');
  expect(stopped.status).not.toBe(0);
  expect(JSON.parse(stopped.stdout)).toMatchObject({
    complete: false,
    groups: [{}, { status: 'failed' }, { status: 'skipped' }],
  });
}, 60000);

test('missing and empty inputs fail the suite and preserve successful results', () => {
  const run = fixture([{ name: 'missing', files: ['unknown*.ts'] }, { name: 'empty', files: ['empty.ts'] }, safe]);
  const p = run('--json');
  expect(p.status).toBe(2);
  expect(JSON.parse(p.stdout)).toMatchObject({
    complete: false,
    verified: ['echo'],
    groups: [{ status: 'failed' }, { status: 'failed' }, { status: 'passed' }],
    diagnostics: [{ group: 'missing' }, { group: 'empty' }],
  });
}, 60000);

test('bare vsc prints a summary, selection preserves configured heap and study metrics', () => {
  const run = fixture([safe, { ...safe, name: 'other' }]);
  const p = run();
  expect(p.status, p.stderr).toBe(0);
  expect(p.stdout).toContain('[other] passed');
  expect(p.stdout).toContain('1 verified');
  const solo = run('check', '--group', 'safe', '--json', '--study-metrics');
  expect(solo.status, solo.stderr).toBe(0);
  expect(JSON.parse(solo.stdout)).toMatchObject({
    groups: [{ name: 'safe', limitMiB: 512 }],
    metrics: { heapBudgetBytes: 512 * 2 ** 20, heapLimitBytes: 1536 * 2 ** 20 },
  });
}, 60000);

test('validate all check settings before running and reject ambiguous inputs', () => {
  for (const checks of [
    [],
    [safe, safe],
    [{ ...safe, project: 'tsconfig.json' }],
    [{ name: 'empty' }],
    [{ ...safe, mixed: true }],
    [{ ...safe, json: true }],
  ])
    expect(schema.safeParse({ checks }).success).toBe(false);
  expect(schema.safeParse({ checks: [safe], project: '.' }).success).toBe(false);
  const bad = fixture([safe, { ...safe, name: 'bad', heapSize: 'abc' }])('--group', 'safe');
  expect(bad.stderr).toContain('Invalid check bad');
  expect(bad.stdout).toBe('');
  const run = fixture([safe]);
  expect(run('--group', 'nope').stderr).toContain('Unknown check group');
  expect(run('b.ts').stderr).toContain('select their own');
  expect(run('--no-config', '--group', 'safe').stderr).toContain('requires a configuration');
}, 60000);

test('one exhausted heap budget leaves later groups and their proofs intact', () => {
  const result = fixture([{ ...safe, name: 'small', heapSize: '1m' }, safe])('--json');
  expect(result.status).toBe(2);
  expect(JSON.parse(result.stdout)).toMatchObject({
    complete: false,
    verified: ['echo'],
    groups: [
      { name: 'small', status: 'failed' },
      { name: 'safe', status: 'passed' },
    ],
    diagnostics: [{ group: 'small', message: expect.stringContaining('heap budget of 1 MiB') }],
  });
}, 60000);
