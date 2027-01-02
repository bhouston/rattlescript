import { spawnSync } from 'node:child_process';
import { resolve, join } from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { test, expect } from 'vitest';
import { select, evaluate } from './expectations.mjs';
import projects from './projects.json' with { type: 'json' };

test('feature selection intersects the explicitly requested projects', () => {
  const [project] = select(projects, ['ramda', 'underscore'], 'callbacks');
  expect(project.name).toBe('ramda');
  expect(project.expectations.map((e) => e.target)).toEqual(['source/applyTo.js#applyToValue']);
  expect(() => select(projects, ['missing'])).toThrow(/Unknown/);
  expect(() => select(projects, [], 'typo')).toThrow(/No matching/);
});

test('local missing checkouts skip but mandatory checkouts fail', () => {
  const home = mkdtempSync(join(tmpdir(), 'integration-test-'));
  try {
    const run = (...args) =>
      spawnSync(process.execPath, [join(import.meta.dirname, 'run.mjs'), 'test', 'underscore', ...args], {
        encoding: 'utf8',
        env: { ...process.env, HOME: home, USERPROFILE: home },
      });
    const local = run();
    expect(local.status).toBe(0);
    expect(local.stdout).toMatch(/SKIP underscore/);
    const ci = run('--required');
    expect(ci.status).toBe(1);
    expect(ci.stderr).toMatch(/Missing required checkout/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

const cwd = resolve('example');
const entry = { name: 'f', file: resolve(cwd, 'src/a.js') };
const post = { ...entry, kind: 'ensures', clause: 'bounded', line: 3, column: 1, endLine: 3, endColumn: 28 };
const target = 'src/a.js#f';
const report = {
  verified: ['f', 'extra'],
  summaries: [{ ...entry, postconditions: 1, trivialPostconditions: 0 }],
  clauses: [{ ...post, status: 'proved' }],
  diagnostics: [{ message: 'any wording' }],
};

test('whole functions need actual nontrivial proofs and tolerate unrelated changes', () => {
  const passes = (changes) => evaluate(cwd, { ...report, ...changes }, { target, expect: 'verified' }).passed;
  expect(passes({})).toBe(true);
  expect(passes({ verified: ['extra'] })).toBe(false);
  expect(passes({ summaries: [{ ...entry, postconditions: 1, trivialPostconditions: 1 }] })).toBe(false);
  expect(passes({ clauses: [{ ...post, file: resolve(cwd, 'other.js'), status: 'proved' }] })).toBe(false);
});

test('named clauses distinguish a refutation from an inconclusive or missing check', () => {
  const passes = (status, expected, change = {}) =>
    evaluate(
      cwd,
      {
        diagnostics: [
          { file: entry.file, line: 3, column: 12, clause: 'bounded', counterexample: { x: '2' }, ...change },
        ],
        verified: [],
        summaries: [],
        clauses: [
          { ...post, status },
          { ...post, clause: 'other', status: 'refuted' },
        ],
      },
      { target, clause: 'bounded', expect: expected },
    ).passed;
  expect(passes('proved', 'verified')).toBe(true);
  expect(passes('refuted', 'counterexample')).toBe(true);
  expect(passes('refuted', 'counterexample', { abstract: true })).toBe(false);
  expect(passes('refuted', 'counterexample', { line: 4 })).toBe(false);
  expect(passes('refuted', 'counterexample', { clause: 'other' })).toBe(false);
  expect(passes('inconclusive', 'counterexample')).toBe(false);
  expect(passes('inconclusive', 'unverified')).toBe(true);
  expect(passes('refuted', 'unverified')).toBe(true);
  expect(passes('unchecked', 'unverified')).toBe(false);
  expect(passes('proved', 'unverified')).toBe(false);
  expect(passes('proved', 'counterexample')).toBe(false);
  expect(passes('unsupported', 'observe')).toBe(true);
  expect(evaluate(cwd, report, { target, clause: 'removed', expect: 'unverified' }).passed).toBe(false);
});
