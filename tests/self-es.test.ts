import { expect, test } from 'vitest';
import { verifyWithEvidence } from '@rattlescript/core';
import {
  validArrayLength,
  validBounds,
  validBudget,
  inBounds,
  possibleCancellation,
  possibleUnderflow,
  validLoopCount,
  validMatrixIndex,
} from '../packages/core/src/verified-es.js';

test('checks binary64 decisions against the ES intrinsics used in implementations and contracts', async () => {
  const report = await verifyWithEvidence(['packages/core/src/verified-es.js'], {
    approvedContracts: ['es'],
    numericMode: 'float64',
  });
  expect(report.diagnostics).toEqual([]);
  expect(report.evidence).toHaveLength(8);
  expect(new Set(report.evidence.flatMap((fn) => fn.trusted.map((decl) => decl.name)))).toEqual(
    new Set([
      'Math.abs',
      'Math.sign',
      'NumberConstructor.MAX_VALUE',
      'NumberConstructor.MIN_VALUE',
      'NumberConstructor.isFinite',
      'NumberConstructor.isNaN',
      'NumberConstructor.isInteger',
      'NumberConstructor.isSafeInteger',
    ]),
  );
});

test('respects the differences between zeros, subnormal values and nonfinite operands in the host runtime', () => {
  const normal = 2 ** -1022;
  expect(validBounds(-Number.MAX_VALUE, Number.MAX_VALUE)).toBe(true);
  expect(validBounds(-Infinity, Infinity)).toBe(false);
  expect(validBudget(0, -0)).toBe(true);
  expect(validBudget(NaN, 1)).toBe(false);
  expect(inBounds(NaN, -1, 1)).toBe(false);
  expect(inBounds(-0, 0, 0)).toBe(true);
  expect(possibleUnderflow(-1, normal, -normal)).toBe(false);
  expect(possibleUnderflow(1, normal - Number.MIN_VALUE, normal - Number.MIN_VALUE)).toBe(true);
  expect(possibleUnderflow(-Number.MIN_VALUE, 2, -0)).toBe(true);
  expect(possibleUnderflow(0, 2, 0)).toBe(false);
  expect(possibleCancellation(-0, 0, true)).toBe(false);
  expect(possibleCancellation(-1, 1, false)).toBe(true);
  expect(possibleCancellation(-1, -1, true)).toBe(true);
});

test('distinguishes the largest array length from the largest index', () => {
  const width = 2 ** 32 - 1;
  expect(validArrayLength(width, false)).toBe(true);
  expect(validArrayLength(width + 1, true)).toBe(false);
  expect(validArrayLength(0, false)).toBe(false);
  expect(validArrayLength(0, true)).toBe(true);
  expect(validMatrixIndex(width, width)).toBe(false);
  expect(validMatrixIndex(width - 1, width)).toBe(true);
  expect(validMatrixIndex(0.5, width)).toBe(false);
  expect(validLoopCount(64)).toBe(true);
  expect(validLoopCount(65)).toBe(false);
});
