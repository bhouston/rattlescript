import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { projectCandidates, reviewCounts, threeCounts } from './review-counts.mjs';

const summary = (file, postconditions = 1) => ({ file, name: 'f', postconditions, trivialPostconditions: 0 });
const a = summary('/checkout/target/a.ts');
const b = summary('/checkout/target/b.js');
const report = {
  summaries: [a, b, summary('helper.js', 0)],
  proofLevels: [
    { ...a, level: 'core' },
    { ...b, level: 'conditional' },
  ],
  strength: [
    { ...b, status: 'exact', restated: true },
    { ...a, status: 'loose' },
  ],
};

test('joins strength to proof level by source and name, excluding helpers', () => {
  expect(reviewCounts([report])).toEqual({
    core: 1,
    conditional: 1,
    independent: 0,
    repeated: 1,
    loose: 1,
    undecided: 0,
  });
  expect(reviewCounts([report], { proofs: ['b.ts#f'], strip: [{ source: 'b.ts', output: 'b.js' }] })).toMatchObject({
    core: 0,
    conditional: 1,
    repeated: 1,
    loose: 0,
  });
});

test('rejects repeats and incomplete joins', () => {
  expect(() => reviewCounts([report, report])).toThrow(/Duplicate proof/);
  expect(() => reviewCounts([{ ...report, strength: [] }])).toThrow(/Missing review/);
  expect(() => reviewCounts([{ ...report, proofLevels: [] }])).toThrow(/Missing proof level/);
});

test('matches a name that the CLI qualified with its filename', () => {
  const item = { ...a, name: 'f (a.ts)' };
  expect(
    reviewCounts(
      [{ summaries: [item], proofLevels: [{ ...item, level: 'core' }], strength: [{ ...item, status: 'exact' }] }],
      { proofs: ['a.ts#f'] },
    ),
  ).toMatchObject({ core: 1, independent: 1 });
});

test('only expected proofs create a gap, including a trivial contract', () => {
  const proofs = ['a.ts#f', 'helper.js#f', 'missing.js#g'];
  expect(reviewCounts([report], { proofs })).toMatchObject({ core: 1, missing: 2, undecided: 0 });
  expect(reviewCounts([report], { eligible: proofs })).not.toHaveProperty('missing');
  expect(reviewCounts([], { upstreamProofs: ['f'] })).toMatchObject({ missing: 1 });
  expect(() => reviewCounts([report], { proofs: ['a.ts#f', 'a.ts#f'] })).toThrow(/Duplicate/);
});

test('self reviews use package paths and count only the pinned declarations', () => {
  const item = { file: 'C:\\ci\\packages\\ir\\src\\f.js', name: 'f' };
  const self = { proofLevels: [{ ...item, level: 'core' }], strength: [{ ...item, status: 'exact' }] };
  expect(reviewCounts([self], { self: true, proofs: ['ir/src/f.js#f', 'cli/src/g.js#g'] })).toMatchObject({
    core: 1,
    independent: 1,
    missing: 1,
  });
});

test('separate Three.js proofs remain a subset of the missing batch proofs', () => {
  const item = { file: 'target/src/a.js', name: 'f' };
  const batch = { proofLevels: [{ ...item, level: 'conditional' }], strength: [{ ...item, status: 'unsupported' }] };
  const keys = ['a.js#f', 'a.js#g', 'b.js#h'];
  const comparison = keys.map((key, index) => ({ key, status: ['verified', 'separate-only', 'unverified'][index] }));
  expect(threeCounts([batch], keys)).not.toHaveProperty('separateOnly');
  expect(threeCounts([batch], keys, comparison)).toMatchObject({
    conditional: 1,
    undecided: 1,
    missing: 2,
    separateOnly: 1,
  });
  expect(() => threeCounts([batch], keys, comparison.slice(1))).toThrow(/inventory/);
  expect(() => threeCounts([], keys, comparison)).toThrow(/batch/);
});

test('a failed check with no proof levels leaves the whole inventory missing', () => {
  const empty = { summaries: [], strength: [] };
  expect(reviewCounts([empty], { proofs: ['a.ts#f'] })).toMatchObject({ missing: 1, undecided: 0 });
  expect(() => reviewCounts([{ ...empty, summaries: [a] }])).toThrow(/Missing proof level/);
});

test('all 360 date-fns candidates remain eligible for a proof', () => {
  const saved = JSON.parse(readFileSync(new URL('../projects/date-fns.json', import.meta.url), 'utf8'));
  const eligible = projectCandidates('date-fns', saved);
  expect(new Set(eligible).size).toBe(360);
  expect(eligible).toContain('pkgs/core/src/getDecade/index.ts#getDecade');
  expect(eligible).toContain('pkgs/core/src/milliseconds/index.ts#milliseconds');
});
