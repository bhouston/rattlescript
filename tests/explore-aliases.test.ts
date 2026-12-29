import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { exploreAliases, aliasTests } from '../packages/cli/src/explore-aliases.js';

test('pairwise exploration respects disjointness and a configuration budget', () => {
  class Point {
    x = 8;
  }
  const fixture = {
    create: () => ({ receiver: new Point(), a: new Point(), b: new Point() }),
    requires: ({ receiver, a }: Record<string, unknown>) => receiver !== a,
    snapshot: () => null,
    invoke: () => null,
    check: () => true,
  };
  const report = exploreAliases(fixture, 3);
  expect(report.attempts).toBe(3);
  expect(report.cases.map((c) => c.alias)).toEqual([null, { target: ['b'], source: ['receiver'] }]);
  expect(report.skipped.map((s) => s.reason)).toEqual(['precondition', 'budget']);
  expect(aliasTests(report, './fixture.mjs')).toBeUndefined();
  expect(() => exploreAliases(fixture, 0)).toThrow(/budget/);
});

test('generated Node regressions fail on a shared output and pass after reading size before writing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'alias test-'));
  try {
    const fixture = join(dir, 'example #1.mjs');
    const tests = join(dir, 'test.mjs');
    const source = `
      class Point { constructor(x){this.x=x;} }
      class Interval { min=new Point(0); max=new Point(4); }
      class Result { center=new Point(0); radius=-1; }
      export function create(){ return {box:new Interval(),target:new Result()}; }
      export function requires({box}){return box.min!==box.max && box.min.x<=box.max.x;}
      export function snapshot({box}){return (box.max.x-box.min.x)/2;}
      export function check(radius,{target},result){return result===target && radius===target.radius;}
      export function invoke({box,target}){
        target.center.x=(box.min.x+box.max.x)/2;
        target.radius=(box.max.x-box.min.x)/2;
        return target;
      }`;
    writeFileSync(fixture, source);
    const cli = (...args: string[]) =>
      spawnSync(process.execPath, ['--import', 'tsx', 'packages/cli/src/cli.ts', 'explore-aliases', fixture, ...args], {
        encoding: 'utf8',
      });
    const failure = cli('--gen-tests', tests);
    expect(failure.status, failure.stderr).toBe(1);
    const report = JSON.parse(failure.stdout);
    expect(report.cases).toMatchObject([
      { alias: null, passed: true },
      ...['min', 'max'].map((key) => ({
        alias: { target: ['target', 'center'], source: ['box', key] },
        passed: false,
        edits: [
          { path: ['box', 'max', 'x'], value: 1 },
          { path: ['target', 'radius'], value: 0 },
        ],
      })),
    ]);
    const replay = () => spawnSync(process.execPath, ['--test', '--test-reporter=tap', tests], { encoding: 'utf8' });
    const failed = replay();
    expect(failed.status).toBe(1);
    expect(failed.stdout).toContain('# fail 2');
    writeFileSync(
      fixture,
      source
        .replace('target.center.x=', 'const radius=(box.max.x-box.min.x)/2; target.center.x=')
        .replace('target.radius=(box.max.x-box.min.x)/2;', 'target.radius=radius;'),
    );
    const fixed = replay();
    expect(fixed.status, fixed.stdout).toBe(0);
    expect(fixed.stdout).toContain('# pass 2');
    expect(cli().status).toBe(0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('skips ancestors, readonly targets and objects of different prototypes', () => {
  const fixture = {
    create: () => Object.freeze({ a: { child: {} }, b: {}, values: [1] }),
    snapshot: () => null,
    invoke: () => null,
    check: () => false,
  };
  const report = exploreAliases(fixture);
  expect(report.skipped.map((s) => s.reason)).toEqual(['ancestor', 'readonly', 'readonly']);
  expect(report.cases).toEqual([{ alias: null, passed: false, edits: [{ path: ['values', '0'], value: 0 }] }]);
  expect(aliasTests(report, './fixture.mjs')).toContain('test("fresh"');

  expect(() => exploreAliases({ ...fixture, requires: () => undefined as unknown as boolean })).toThrow(
    /boolean precondition/,
  );
  expect(() => exploreAliases({ ...fixture, check: () => undefined as unknown as boolean })).toThrow(/boolean check/);
});

test('keeps a unit value when zero would violate the precondition', () => {
  const report = exploreAliases({
    create: () => ({ x: 1 }),
    requires: ({ x }) => x !== 0,
    snapshot: () => null,
    invoke: () => null,
    check: () => false,
  });
  expect(report.shrinkAttempts).toBe(1);
  expect(report.cases[0].edits).toEqual([]);
});
