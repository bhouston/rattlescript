import { expect, test } from 'vitest';
import { assurance } from './assurance.mjs';

const a = {
  file: 'a.ts',
  name: 'f',
  safetyChecksPassed: true,
  inferredLoopClauses: 2,
  returnRefinements: 0,
  postconditions: 1,
  trivialPostconditions: 0,
  verifiedCallees: 2,
};
const b = { ...a, file: 'b.ts', verifiedCallees: 0, returnRefinements: 1, inferredLoopClauses: 0 };
const makeReport = (...summaries) => ({ summaries, verified: summaries.map((s) => s.name), diagnostics: [] });

test('reports each property once per function and keeps assumptions separate', () => {
  const report = {
    ...makeReport(a, b),
    proofLevels: [
      { ...a, level: 'conditional' },
      { ...b, level: 'core' },
    ],
    strength: [
      { ...b, status: 'exact', restated: true },
      { ...a, status: 'exact', restated: false },
    ],
    uncheckedCalls: [{ name: 'f' }],
  };
  const trivial = { ...b, file: 'trivial.ts', trivialPostconditions: 1 };
  const result = assurance([report, makeReport(trivial)]);
  expect(result.safety).toEqual({ total: 3, core: 1, conditional: 1, unclassified: 1 });
  expect(result.functional).toEqual({ total: 2, core: 1, conditional: 1, unclassified: 0 });
  expect(result.exact).toEqual(result.functional);
  expect(result.exactWithoutRestatement).toEqual({ total: 1, conditional: 1, core: 0, unclassified: 0 });
  expect(result.composed).toEqual(result.exactWithoutRestatement);
  expect(result.inferredLoop).toEqual(result.composed);
  expect(result.returnRefinement.total).toBe(2);
  expect(result.uncheckedCallSites).toBe(1);
});

test('distinguishes incomplete evidence from zero even across split checks', () => {
  const old = { ...b, inferredLoopClauses: undefined, verifiedCallees: undefined };
  const partial = assurance([{ ...makeReport(a), strength: [{ ...a, status: 'exact' }] }]);
  expect(partial.exactWithoutRestatement).toBeNull();
  const result = assurance([makeReport(a), makeReport(old)]);
  expect(result.exact).toBeNull();
  expect(result.exactWithoutRestatement).toBeNull();
  expect(result.composed).toBeNull();
  expect(result.inferredLoop).toBeNull();
  expect(result.functional.total).toBe(2);
  const reviewed = assurance([{ ...makeReport(b), strength: [{ ...b, status: 'unsupported' }] }]);
  expect(reviewed.exact.total).toBe(0);
  expect(reviewed.composed.total).toBe(0);
});

test('rejects duplicate identities, missing summaries and mismatched verification results', () => {
  expect(() => assurance([])).toThrow('Expected one or more');
  expect(() => assurance([makeReport(a), makeReport(a)])).toThrow('Duplicate verified function');
  expect(() => assurance([{ ...makeReport(a), verified: [] }])).toThrow('Expected a summary');
  expect(() => assurance([makeReport({ ...a, safetyChecksPassed: undefined })])).toThrow('Missing safety result');
});
