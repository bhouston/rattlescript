import { verifyWithEvidence } from '@verifyscript/core';
import { expect, test } from 'vitest';
import { canShrink, smallerMagnitude, validBudget } from '../packages/cli/src/verified-exploration.js';

import { nextState, validSeed } from '../packages/core/src/verified-sampling.js';

test('sampling and alias exploration prove their contracts using ES intrinsics', async () => {
  const report = await verifyWithEvidence(
    ['packages/cli/src/verified-exploration.js', 'packages/core/src/verified-sampling.js'],
    {
      approvedContracts: ['es'],
      numericMode: 'mixed',
    },
  );
  expect(report.diagnostics).toEqual([]);
  const clauses = report.evidence.map(({ name, goals }) => {
    const named = goals.filter((g) => g.clause);
    for (const goal of named) expect(goal.result).toBe('unsat');
    return [name, new Set(named.map((g) => g.clause))];
  });
  expect(Object.fromEntries(clauses)).toEqual({
    validBudget: new Set(['bounded', 'integral', 'complete']),
    validSeed: new Set(['word', 'complete']),
    nextState: new Set(['word', 'congruent', 'first']),
    canShrink: new Set(['finite', 'progress', 'complete']),
    smallerMagnitude: new Set(['strict', 'zero', 'towardZero']),
  });
  expect(new Set(report.evidence.flatMap((e) => e.trusted.map((t) => t.name)))).toEqual(
    new Set([
      'Math.imul',
      'Math.abs',
      'NumberConstructor.MAX_SAFE_INTEGER',
      'NumberConstructor.isFinite',
      'NumberConstructor.isInteger',
      'NumberConstructor.isSafeInteger',
    ]),
  );
});

test('state transitions reproduce unsigned right shift across the signed boundary', () => {
  for (const seed of [0, 1, 0x7fffffff, 0x80000000, 0xffffffff]) {
    let state = seed;
    for (let i = 0; i < 2048; i++) {
      const expected = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      state = nextState(state);
      expect(state).toBe(expected);
    }
  }
});

test('exploration bounds and shrinking handle the full number domain', () => {
  for (const value of [NaN, Infinity, -Infinity, -1, 0.5, 2 ** 53]) {
    expect(validBudget(value)).toBe(false);
    expect(validSeed(value)).toBe(false);
  }
  expect(validBudget(Number.MAX_SAFE_INTEGER)).toBe(true);
  expect(validBudget(-0)).toBe(false);
  expect(validSeed(-0)).toBe(true);
  expect(validSeed(0xffffffff)).toBe(true);
  expect(validSeed(2 ** 32)).toBe(false);
  for (const value of [NaN, Infinity, -Infinity, 0, -0]) expect(canShrink(value)).toBe(false);
  expect(canShrink(-Number.MIN_VALUE)).toBe(true);
  expect(smallerMagnitude(-0, Number.MIN_VALUE)).toBe(true);
  expect(smallerMagnitude(-1, 1)).toBe(false);
  expect(smallerMagnitude(-1, -2)).toBe(true);
});
