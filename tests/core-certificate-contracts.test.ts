import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verify, verifyWithEvidence } from '@verifyscript/core';
import { expect, test } from 'vitest';
import { checkWitness } from '../packages/core/src/certificates.js';
import {
  fitsCoefficient,
  fitsConjunction,
  pivotMagnitude,
  strictOffset,
} from '../packages/core/src/verified-certificates.js';

const file = 'packages/core/src/verified-certificates.js';
const options = { numericMode: 'safe-integer' as const, approvedContracts: [], requireCertificates: true };

test('the certificate arithmetic has checked proofs without runtime assumptions', async () => {
  const report = await verifyWithEvidence([file], options);
  expect(report.diagnostics).toEqual([]);
  const clauses = Object.fromEntries(
    report.evidence.map(({ name, goals }) => {
      const proved = goals.filter((goal) => goal.clause);
      for (const goal of proved) {
        expect(goal.result).toBe('unsat');
        expect(goal.method).toBe('checked-linear-certificate');
      }
      return [name, new Set(proved.map((goal) => goal.clause))];
    }),
  );
  expect(clauses).toEqual({
    validWitnessTerm: new Set(['cancellation', 'contradiction', 'complete']),
    fitsCoefficient: new Set(['magnitude', 'complete']),
    strictOffset: new Set(['boundary', 'excluded']),
    fitsConjunction: new Set(['capacity', 'overflow']),
    pivotMagnitude: new Set(['positive', 'lower', 'upper']),
  });
});

test('allowing a zero constant in a witness violates strict contradiction', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'verifyscript-witness-'));
  try {
    const changed = join(dir, 'changed.js');
    writeFileSync(changed, readFileSync(file, 'utf8').replace('value < 0n', 'value <= 0n'));
    const report = await verify([changed], options);
    expect(report.diagnostics).toMatchObject([
      { message: 'Postcondition failed', clause: 'contradiction', counterexample: expect.any(Object) },
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// Exercise the implementation independently of the checker that certifies it.
test('witness acceptance needs both cancellation and a negative constant', () => {
  expect(checkWitness([], [])).toBe(false);
  expect(checkWitness([new Map([[0, 1n]]), new Map([[0, -1n]])], [1n, 1n])).toBe(false);
  for (const offset of [-1n, 0n, 1n]) {
    for (const residual of [-1n, 0n, 1n]) {
      const row = new Map([
        [-1, offset],
        [0, residual],
      ]);
      expect(checkWitness([row], [1n])).toBe(offset === -1n && residual === 0n);
    }
  }
});

test('opposite pivot coefficients cancel and strict integer comparisons preserve truth', () => {
  const huge = 1n << 4096n;
  for (const a of [1n, 5n, huge]) {
    for (const b of [-1n, -7n, -huge]) {
      expect(a * pivotMagnitude(b) + b * pivotMagnitude(a)).toBe(0n);
    }
  }
  for (const offset of [-huge, -1n, 0n, 1n, huge]) {
    for (const x of [-offset - 1n, -offset, -offset + 1n]) {
      expect(x + strictOffset(offset) >= 0n).toBe(x + offset > 0n);
    }
  }
});

test('certificate limits include both endpoints and reject excess growth', () => {
  const limit = 1n << 4096n;
  for (const sign of [-1n, 1n]) {
    expect(fitsCoefficient(sign * limit, limit)).toBe(true);
    expect(fitsCoefficient(sign * (limit + 1n), limit)).toBe(false);
  }
  expect(fitsConjunction(63, 65)).toBe(true);
  expect(fitsConjunction(63, 66)).toBe(false);
  expect(fitsConjunction(4294967295, 4294967295)).toBe(false);
});
