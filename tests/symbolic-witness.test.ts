import { test, expect, vi } from 'vitest';
import * as core from '@verifyscript/core';
import { exploreNumerics } from '../packages/cli/src/explore-numerics.js';

test('only concrete numeric models can seed a replay, including nonfinite witnesses when enabled', async () => {
  const issue = { file: 'probe.js', line: 1, column: 1, message: 'Postcondition failed' };
  const model = (x: string, abstract = false) => ({
    verified: [],
    diagnostics: [{ ...issue, abstract, counterexample: { x } }],
  });
  using verify = vi.spyOn(core, 'verify');
  verify
    .mockResolvedValueOnce({ verified: [], diagnostics: [] })
    .mockResolvedValueOnce(model('7', true))
    .mockResolvedValueOnce(model('not a number'))
    .mockResolvedValueOnce(model('Infinity'));
  const inputs: number[] = [];
  const properties = ['empty', 'abstract', 'malformed', 'infinite'].map((name) => ({
    name,
    symbolic: { source: 'function probe(x){return x;}', parameter: 'x' },
    nonfinite: true,
    accepts: () => true,
    holds: (x: number) => {
      inputs.push(x);
      return Number.isFinite(x);
    },
  }));
  const { results } = await exploreNumerics(properties, 0, 1);
  expect(results.map((r) => r.symbolic?.status)).toEqual(['unsupported', 'abstract', 'unreplayable', 'replayed']);
  expect(inputs).toEqual([0, 0, 0, Infinity]);
});
