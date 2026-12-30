import { expect, test } from 'vitest';
import { verifyWithEvidence } from '@verifyscript/core';
import {
  integerInRange,
  normalizeClause,
  validIntegerBounds,
  validNormalizedValue,
  validQueryLimit,
  validSchemaLength,
  validArrayLength,
  validBounds,
  validBudget,
  inBounds,
  possibleCancellation,
  possibleUnderflow,
  validLoopCount,
  validMatrixIndex,
} from '../packages/core/src/verified-es.js';
import { trigArity } from '../packages/ir/src/verified-math.js';

test('checks the core helpers and their trusted ES intrinsics', async () => {
  const report = await verifyWithEvidence(['packages/core/src/verified-es.js'], {
    approvedContracts: ['es'],
    numericMode: 'float64',
    queryResourceLimit: 3_000_000,
  });
  expect(report.diagnostics).toEqual([]);
  expect(report.evidence).toHaveLength(14);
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

test('normalizes one trailing semicolon and counts trigonometric arguments', () => {
  expect(normalizeClause('   ; ')).toBe('');
  expect(normalizeClause('\t x > 0  ;\n')).toBe('x > 0');
  expect(normalizeClause(' x;; ')).toBe('x;');
  expect(trigArity('atan2')).toBe(2);
  for (const unary of ['sin', 'cos', 'acos', 'tan', 'atan']) expect(trigArity(unary)).toBe(1);
  expect(trigArity('unknown')).toBe(0);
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

test('checks safe integer endpoints and inclusive integer membership', () => {
  const max = Number.MAX_SAFE_INTEGER;
  expect(validIntegerBounds(-max, max)).toBe(true);
  expect(validIntegerBounds(-0, 0)).toBe(true);
  expect(validIntegerBounds(2, 1)).toBe(false);
  for (const outside of [NaN, Infinity, max + 1, 0.5]) {
    expect(validIntegerBounds(-outside, max)).toBe(false);
    expect(validIntegerBounds(-max, outside)).toBe(false);
  }
  for (const value of [-1, -0, 1]) expect(integerInRange(value, -1, 1)).toBe(true);
  for (const value of [-2, 2, 0.5, NaN, Infinity]) expect(integerInRange(value, -1, 1)).toBe(false);
});

test('distinguishes length zero and 2^31 from positive signed query limits', () => {
  for (const limit of [0, 2 ** 31]) {
    expect(validSchemaLength(limit)).toBe(true);
    expect(validQueryLimit(limit)).toBe(false);
  }
  for (const limit of [-1, 0.5, 1, 2 ** 31 - 1, 2 ** 31 + 1, Infinity, NaN]) {
    const valid = limit === 1 || limit === 2 ** 31 - 1;
    expect(validSchemaLength(limit)).toBe(valid);
    expect(validQueryLimit(limit)).toBe(valid);
  }
});

test('normalized stores admit negative fractions only for signed formats', () => {
  for (const signed of [false, true]) {
    for (const value of [-1, -Number.MIN_VALUE]) expect(validNormalizedValue(value, signed)).toBe(signed);
    for (const value of [-0, 0.5, 1]) expect(validNormalizedValue(value, signed)).toBe(true);
    for (const value of [-1 - Number.EPSILON, 1 + Number.EPSILON, NaN, -Infinity, Infinity])
      expect(validNormalizedValue(value, signed)).toBe(false);
  }
});
