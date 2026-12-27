import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { verify, verifyWithEvidence } from '../packages/core/src/index.js';

const file = 'packages/core/src/verified-arithmetic.js';
const options = { numericMode: 'safe-integer' as const, approvedContracts: [], requireCertificates: true };

test('the core arithmetic contracts have checked proofs, including both endpoints', async () => {
  const report = await verifyWithEvidence([file], options);
  expect(report.diagnostics).toEqual([]);
  const clauses = Object.fromEntries(
    report.evidence.map(({ name, goals }) => {
      const postconditions = goals.filter((goal) => goal.clause);
      for (const goal of postconditions) {
        expect(goal.result).toBe('unsat');
        expect(goal.method).toBe('checked-linear-certificate');
      }
      return [name, new Set(postconditions.map((goal) => goal.clause))];
    }),
  );
  expect(clauses).toEqual({
    matchesEncodingRange: new Set(['width', 'origin', 'unsigned', 'signed']),
  });
});

test('a wrong signed endpoint violates its guarantee', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rattlescript-core-'));
  try {
    const changed = join(dir, 'changed.js');
    writeFileSync(changed, readFileSync(file, 'utf8').replace('max === half - 1)', 'max === half)'));
    const report = await verify([changed], options);
    expect(report.diagnostics).toMatchObject([
      { message: 'Postcondition failed', clause: 'width', counterexample: expect.any(Object) },
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
