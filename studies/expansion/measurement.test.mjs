import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { compareMeasurements, measure } from './measurement.mjs';

const cwd = resolve('target');
const item = (name, file = 'index.ts', status = 'exact') => ({
  name,
  file: resolve(cwd, file),
  status,
  safetyChecksPassed: true,
  postconditions: 1,
  trivialPostconditions: 0,
  restated: false,
  level: 'core',
});
const report = (...summaries) => ({
  summaries,
  verified: summaries.map((s) => s.name),
  strength: summaries,
  proofLevels: summaries,
  diagnostics: [],
});
const read = (r) => measure('example', { ref: 'commit' }, cwd, r);
const model = {
  file: resolve(cwd, 'input.js'),
  line: 7,
  column: 2,
  clause: 'bounds',
  message: 'A',
  counterexample: {},
};

test('reports gains and losses independently and ignores non-contracts, order and display suffixes', () => {
  const before = read(report(item('a'), item('b (index.ts)'), item('b (other.ts)', 'other.ts')));
  const after = read(report(item('b'), item('c'), { ...item('trivial'), trivialPostconditions: 1 }));
  expect(compareMeasurements(before, after)).toMatchObject({
    status: 'compared',
    gained: ['index.ts#c'],
    lost: ['index.ts#a', 'other.ts#b'],
    strength: [],
  });
});

test('groups diagnostic sites by evidence without matching wording or a specific model', () => {
  const before = read({ ...report(), diagnostics: [model, { ...model, counterexample: undefined, line: 8 }] });
  const after = read({
    ...report(),
    diagnostics: [
      { ...model, counterexample: { n: '2' }, message: 'B' },
      { ...model, abstract: true, line: 9 },
    ],
  });
  expect(compareMeasurements(before, after)).toMatchObject({
    counterexamples: { gained: [], lost: [] },
    abstract: { gained: ['input.js:9:2#bounds'] },
    otherDiagnostics: { lost: ['input.js:8:2#bounds'] },
  });
  expect(compareMeasurements(after, read(report())).counterexamples.lost).toEqual(['input.js:7:2#bounds']);
});

test('a change in proof level or review status is visible even with identical proof sets', () => {
  const before = read(report(item('a'), item('b'), item('c')));
  const after = read(
    report(item('a', 'index.ts', 'unsupported'), item('b', 'index.ts', 'inconclusive'), {
      ...item('c'),
      level: 'conditional',
    }),
  );
  const changes = compareMeasurements(before, JSON.parse(JSON.stringify(after)));
  expect(changes).toMatchObject({
    gained: [],
    lost: [],
    strength: ['index.ts#a', 'index.ts#b', 'index.ts#c'],
    unsupported: { gained: ['index.ts#a'] },
    inconclusive: { gained: ['index.ts#b'] },
  });
  expect(changes.assurance).toContain('exact');
});

test('does not treat absent, partial or incomparable measurements as proof changes', () => {
  const baseline = read(report(item('a')));
  const current = read(report(item('b')));
  expect(compareMeasurements(undefined, current)).toMatchObject({ status: 'initial', gained: [] });
  expect(compareMeasurements(baseline, undefined)).toMatchObject({ status: 'incomplete', lost: [] });
  for (const [key, status] of [
    ['ref', 'source-changed'],
    ['settings', 'settings-changed'],
    ['mode', 'settings-changed'],
  ]) {
    expect(compareMeasurements(baseline, { ...current, [key]: 'new' })).toMatchObject({ status, gained: [], lost: [] });
  }
  expect(() => read({ ...report(), complete: false })).toThrow('Incomplete');
  expect(() => read({ ...report(item('a')), strength: [] })).toThrow('Missing contract review');
});
