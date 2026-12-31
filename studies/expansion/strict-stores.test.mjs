import { join } from 'node:path';
import { expect, test } from 'vitest';
import { compareStores } from './strict-stores.mjs';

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
    { summaries: [], diagnostics: [existing, failure] },
    { summaries: [b, { ...b, name: 'g' }], diagnostics: [] },
  ];
  expect(compareStores('example', cwd, baseline, strict)).toEqual({
    project: 'example',
    baseline: 2,
    strict: 2,
    lost: ['a.ts#A.get'],
    gained: ['b.ts#g'],
    baselineDiagnostics: 1,
    diagnostics: [
      { file: 'a.ts', line: 1, column: 2, message: failure.message, reason: 'Unknown call', affected: ['a.ts#A.get'] },
    ],
  });
});
