import ts from 'typescript';
import { expect, test } from 'vitest';
import type { Expr, Fn } from '../packages/ir/src/ir.js';
import { literal, regressionCase, replayPlan } from '../packages/core/src/regression.js';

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

const zero: Expr = { kind: 'literal', value: 0, loc };
const one: Expr = { kind: 'literal', value: 1, loc };
const result: Expr = { kind: 'var', name: 'r', loc };
const count = (array: Expr): Expr => ({ kind: 'count', array, loc });
const same = (left: Expr, right: Expr): Expr => ({ kind: 'binary', op: '===', left, right, loc });

test.each<[string, Expr, unknown, unknown]>([
  [
    'parts',
    same(count({ kind: 'parts', operand: result, separator: { kind: 'literal', value: ',', loc }, loc }), one),
    'a',
    'a,b',
  ],
  ['slice', same(count({ kind: 'slice', name: 'r', from: one, loc }), one), [1, 2], [1]],
  [
    'binding and coercion',
    {
      kind: 'binding',
      name: 'Number',
      value: result,
      body: same({ kind: 'coerce', to: 'float64', operand: { kind: 'var', name: 'Number', loc }, loc }, one),
      loc,
    },
    '1',
    '2',
  ],
  [
    'element refinement',
    {
      kind: 'quantifier',
      op: 'forall',
      name: '#element',
      lower: zero,
      upper: { kind: 'length', name: 'r', loc },
      body: same({ kind: 'index', name: 'r', index: { kind: 'var', name: '#element', loc }, loc }, one),
      loc,
    },
    [1, 1],
    [1, 2],
  ],
])('replay and generated tests check %s', (_, expr, good, bad) => {
  const fn = { ...subject, ensures: [{ result: 'r', expr }] };
  const plan = replayPlan(source, [fn], diagnostic);
  if (plan.reason !== undefined) throw new Error(plan.reason);
  const { code } = regressionCase('test.mjs', source, [fn], diagnostic, 0);
  expect(code).toContain(`assert.ok(${plan.check})`);
  const check = new Function('result', 'return ' + plan.check);
  expect(check(good)).toBe(true);
  expect(check(bad)).toBe(false);
});

test('a precondition with an unresolved name still prevents replay', () => {
  const fn = { ...subject, requires: [{ ...variable, name: 'missing' }] };
  expect(replayPlan(source, [fn], diagnostic)).toEqual({ reason: 'unsupported-precondition' });
});
