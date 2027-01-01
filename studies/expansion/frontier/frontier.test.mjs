import { expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { corpus, instrument, classify, batchContext } from './replay.mjs';
import { rank, compare } from './score.mjs';

test('the pilot has 90 distinct candidates and holds out whole files', () => {
  const existing = JSON.parse(readFileSync(new URL('../projects.json', import.meta.url), 'utf8'));
  expect(Object.keys(corpus)).toHaveLength(3);
  for (const [project, { ref, cases }] of Object.entries(corpus)) {
    expect(cases.filter((c) => c.holdout)).toHaveLength(10);
    expect(new Set(cases.map((c) => c.file + '#' + c.name)).size).toBe(30);
    for (const c of cases) {
      expect(cases.filter((other) => other.file === c.file).every((other) => other.holdout === c.holdout)).toBe(true);
      if (existing[project].ref === ref)
        expect(existing[project].proofs.map((id) => id.split(' (')[0])).not.toContain(c.file + '#' + c.name);
    }
  }
});

test('annotate by path, line and name and reject changed inputs', () => {
  const source = 'function a(){return 1}\nfunction b(){return 2}';
  const cases = ['a', 'b'].map((name, i) => ({ file: 'a.ts', name, line: i + 1, claim: 'result > 0' }));
  const { text, targets } = instrument('a.ts', source, cases);
  expect(text.split('\n')).toHaveLength(4);
  expect(targets.map((c) => c.start)).toEqual([2, 4]);
  expect(() => instrument('a.ts', '\n' + source, cases)).toThrow();
  const r = {
    diagnostics: [],
    verified: ['b'],
    summaries: [{ file: 'a.ts', name: 'b', line: 4, postconditions: 1, trivialPostconditions: 0, preconditions: 0 }],
  };
  expect(classify(r, targets[1], '/repo').status).toBe('proved');
  expect(classify(r, targets[0], '/repo').status).toBe('unmeasured');
  r.summaries[0].trivialPostconditions = 1;
  expect(classify(r, targets[1], '/repo').status).toBe('unmeasured');
  r.diagnostics.push({ file: 'a.ts', line: 4, message: 'unknown' });
  expect(classify(r, targets[0], '/repo').status).toBe('file blocker');
  expect(classify(r, targets[1], '/repo').status).toBe('blocked');
});

test('never count changed inputs, missing rows, or an unreviewed gain as measured yield', () => {
  const { ref, cases } = corpus.react;
  const rows = cases.filter((c) => c.holdout).map((c) => ({ id: c.file + '#' + c.name, status: 'blocked' }));
  rows[0].status = 'proved';
  const a = { project: 'react', ref, split: 'holdout', inputs: 'fixed', rows };
  const b = structuredClone(a);
  b.rows[1].status = 'proved';
  b.rows[0].status = 'blocked';
  const s = compare(a, b);
  expect(s.regressions).toEqual([rows[0].id]);
  expect(s.gains).toEqual([rows[1].id]);
  expect(s.approvedPerDay).toBeNull();
  expect(compare(a, b, { days: 2, approved: s.gains }).approvedPerDay).toBe(0.5);
  expect(() => compare(a, b, { days: 1, approved: s.regressions })).toThrow();
  expect(() => compare(a, { ...b, inputs: 'changed' })).toThrow();
  b.rows.pop();
  expect(() => compare(a, b)).toThrow();
});

test('rank marginal benefits without counting a caller twice', () => {
  const proposals = [
    { name: 'a', days: 1, callers: ['a', 'b', 'a'] },
    { name: 'b', days: 2, callers: ['a', 'b', 'c'] },
    { name: 'c', days: 1, callers: ['d'] },
  ];
  expect(rank(proposals).map((r) => r.estimatedPerDay)).toEqual([2, 1, 0.5]);
  expect(() => rank([{ days: 0, callers: [] }])).toThrow();
});

test('keep batch diagnostics separate from the candidate and retain solver costs', () => {
  const report = {
    diagnostics: [{ file: '/repo/dependency.ts', line: 7, message: 'Missing /repo/lib.ts' }],
    unchecked: 9,
    metrics: { attempts: 5, retries: 1, resources: 377 },
  };
  expect(batchContext(report, '/repo')).toEqual({
    diagnostics: 1,
    unchecked: 9,
    first: { file: 'dependency.ts', line: 7, message: 'Missing lib.ts' },
    solver: report.metrics,
  });
  expect(batchContext({ diagnostics: [] }, '/repo').solver).toBeNull();
});

test('prefer a candidate contract or named dependency over an unrelated file diagnostic', () => {
  const c = { file: 'graph.ts', name: 'lineRange', start: 14, end: 16 };
  const elsewhere = { file: 'graph.ts', line: 50, message: 'unrelated' };
  const cause = {
    file: '/repo/library.ts',
    line: 73,
    message: 'nested type',
    affected: [{ file: '/repo/graph.ts', line: 14, name: 'lineRange (graph.ts)' }],
  };
  const report = { summaries: [], verified: [], diagnostics: [elsewhere, cause] };
  expect(classify(report, c, '/repo')).toEqual({
    status: 'blocked',
    affectedBy: 'library.ts',
    line: 73,
    message: 'nested type',
  });
  expect(classify(report, { ...c, name: 'different' }, '/repo').status).toBe('file blocker');
  expect(classify(report, { ...c, file: 'other.ts' }, '/repo').status).toBe('unmeasured');
  report.diagnostics.push({ ...elsewhere, line: 13, message: 'bad contract' });
  expect(classify(report, c, '/repo')).toEqual({ status: 'blocked', line: 13, message: 'bad contract' });
});
