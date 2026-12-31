import { join } from 'node:path';
import { expect, test } from 'vitest';
import { compareEffects, compareStores } from './strict-stores.mjs';

test('compares contracted declarations across files and checks and separates existing diagnostics', () => {
  const cwd = process.cwd();
  const a = { file: join(cwd, 'a.ts'), name: 'A.get', postconditions: 1, trivialPostconditions: 0 };
  const b = { ...a, file: join(cwd, 'b.ts') };
  const helper = { ...a, name: 'helper', trivialPostconditions: 1 };
  const existing = { file: a.file, line: 1, column: 2, message: 'Existing' };
  const failure = { ...existing, message: 'Strict stores: Unknown call. See f()', affected: [a, b] };
  const baseline = [
    { summaries: [a, helper], diagnostics: [existing] },
    { summaries: [b], diagnostics: [] },
  ];
  const strict = [
    {
      summaries: [],
      diagnostics: [existing, failure],
      metrics: {
        events: [a, b].map((item) => ({
          ...item,
          kind: 'stores',
          reasons: ['nonliteral store', 'untracked expression'],
        })),
      },
    },
    { summaries: [b, { ...b, name: 'g' }], diagnostics: [] },
  ];
  expect(compareStores('example', cwd, baseline, strict)).toEqual({
    project: 'example',
    baseline: 2,
    strict: 2,
    lost: ['a.ts#A.get'],
    gained: ['b.ts#g'],
    blockers: { 'a.ts#A.get': ['nonliteral store', 'untracked expression'] },
    baselineDiagnostics: 1,
    diagnostics: [
      { file: 'a.ts', line: 1, column: 2, message: failure.message, reason: 'Unknown call', affected: ['a.ts#A.get'] },
    ],
  });
});

test('counts selected calls independently of proofs and adds process work', () => {
  const cwd = process.cwd();
  const file = join(cwd, 'a.js');
  const site = { file, line: 2, column: 5, callee: 'A.clear' };
  const metrics = { sites: [site], attempts: 3, resources: 12, elapsedMs: 23, peakRSSKiB: 100 };
  const summary = { file, name: 'A.run', postconditions: 1, trivialPostconditions: 0 };
  const before = { summaries: [summary], diagnostics: [], metrics: { ...metrics, sites: [] } };
  const after = { summaries: [], diagnostics: [{ ...site, message: 'Postcondition failed' }], metrics };
  expect(compareEffects('project', cwd, [before], [after, after])).toMatchObject({
    before: { proofs: 1, sites: [] },
    after: {
      proofs: 0,
      sites: [{ ...site, file: 'a.js' }],
      attempts: 6,
      resources: 24,
      elapsedMs: 46,
      peakRSSKiB: 100,
    },
    lost: ['a.js#A.run'],
    gained: [],
    resolved: [],
  });
});
