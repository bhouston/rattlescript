import { expect, test } from 'vitest';
import { reviewCounts } from './review-counts.mjs';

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
