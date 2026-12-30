import ts from 'typescript';
import { expect, test } from 'vitest';
import type { Expr, Fn } from '../packages/ir/src/ir.js';
import { literal, regressionCase } from '../packages/core/src/regression.js';

test('model literals accept canonical primitives and reject executable or ambiguous text', () => {
  expect(literal('float64', '-0')).toBe('-0');
  expect(literal('number', 'Infinity')).toBe('Infinity');
  expect(literal('float32', 'NaN')).toBe('NaN');
  for (const [sort, value] of [
    ['bigint', '01'],
    ['boolean', '1'],
    ['bigint', '1n'],
    ['number', '1; run()'],
    ['number', '-0.0'],
    ['number[]', '1'],
  ])
    expect(literal(sort, value)).toBeUndefined();
});

const loc = { file: 'input.js', line: 1, column: 4 };
const source = ts.createSourceFile(loc.file, 'export function scale(x){return x * 2}', ts.ScriptTarget.Latest, true);
const variable: Expr = { kind: 'var', name: 'x', loc };
const subject: Fn = {
  name: 'scale',
  loc,
  params: [{ name: 'x', sort: 'float64' }],
  sort: 'float64',
  requires: [],
  body: [],
  ensures: [
    {
      result: 'r',
      expr: {
        kind: 'binary',
        op: 'is',
        left: { kind: 'var', name: 'r', loc },
        right: { kind: 'convert', target: 'float64', operand: variable, loc },
        loc,
      },
    },
  ],
};
const diagnostic = { ...loc, message: 'Postcondition failed', counterexample: { x: '-0' } };

test('model replay preserves signed zero through numeric conversions', () => {
  const { code } = regressionCase('test.mjs', source, [subject], diagnostic, 0);
  expect(code).toContain('subject0(-0)');
  expect(code).toContain('assert.ok(Object.is(result, -0))');
});

test('omits tests if a model, declaration or predicate cannot be reconstructed', () => {
  const generate = (overrides: Partial<Fn>, model?: Record<string, string>) =>
    regressionCase('test.mjs', source, [{ ...subject, ...overrides }], { ...diagnostic, counterexample: model }, 0);
  expect(generate({})).toEqual({ reason: 'missing-model' });
  expect(generate({}, {})).toEqual({ reason: 'unsupported-input' });
  for (const stale of [{ name: 'missing' }, { loc: { ...loc, file: 'other.js' } }, { ensures: [] }])
    expect(generate(stale, diagnostic.counterexample)).toEqual({ reason: 'unsupported-declaration' });
  expect(
    generate({ ensures: [{ result: 'r', expr: { ...variable, name: 'local' } }] }, diagnostic.counterexample),
  ).toEqual({ reason: 'unsupported-predicate' });
});
