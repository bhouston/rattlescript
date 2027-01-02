import { expect, test } from 'vitest';
import { survey } from './history.mjs';

const targets = [{ name: 'a', ref: '1' }];
const baseline = {
  project: 'a',
  ref: '1',
  complete: true,
  proofs: ['keep', 'lost'],
  strength: {},
  assurance: {},
  verifier: 'old',
};
test('an outage preserves the last complete measurement without counting losses', () => {
  const gap = survey(targets, { a: baseline }, {}, 'broken');
  expect(gap.history.a).toEqual(baseline);
  expect(gap.comparison.changes.a).toMatchObject({ status: 'incomplete', lost: [] });
  expect(gap.markdown).toContain('1 incomplete');
  const next = survey(targets, gap.history, { a: { ...baseline, proofs: ['keep', 'new'] } }, 'fixed');
  expect(next.comparison.changes.a).toMatchObject({
    status: 'compared',
    previousVerifier: 'old',
    lost: ['lost'],
    gained: ['new'],
  });
  expect(next.history.a.verifier).toBe('fixed');
  expect(next.markdown).toContain('Proofs gained across comparable projects 1, lost 1');
});
test('first measurements and new pins do not imply proof changes', () => {
  expect(survey(targets, {}, { a: baseline }, 'first').comparison.changes.a.status).toBe('initial');
  const run = survey(targets, { a: { ...baseline, ref: '0', proofs: [] } }, { a: baseline }, 'current');
  expect(run.comparison.changes.a).toMatchObject({ status: 'source-changed', gained: [] });
  expect(() => survey(targets, {}, { a: { ...baseline, ref: 'wrong' } }, 'current')).toThrow('Unexpected input');
});
