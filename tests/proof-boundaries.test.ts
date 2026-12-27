import { expect, test, vi } from 'vitest';
import { getContext } from '../packages/core/src/engine.js';
import { certifyUnsat, ProofTape } from '../packages/core/src/certificates.js';
import { support, type Premise } from '../packages/core/src/premises.js';
import { sharedContext } from './shared-context.js';

const source: Premise = { kind: 'callee', name: 'size' };

test('fixed path conditions participate in support without becoming removable premises', async () => {
  const ctx = await getContext();
  const x = ctx.Int.const('size');
  expect(await support(x.lt(0), [{ assume: x.ge(0) }, { source, assume: x.ge(1) }])).toEqual({
    minimal: true,
    used: [],
  });
  expect(await support(x.lt(0), [{ assume: x.ge(-1) }, { source, assume: x.ge(1) }])).toEqual({
    minimal: true,
    used: [source],
  });
});

test('an inconclusive removal leaves the premise in the support set', async () => {
  const ctx = await sharedContext();
  const x = ctx.Int.const('size');
  const check = vi.spyOn(ctx.Solver.prototype, 'check').mockResolvedValueOnce('unknown');
  try {
    expect(await support(x.lt(0), [{ source, assume: x.ge(0) }])).toEqual({ minimal: false, used: [source] });
  } finally {
    check.mockRestore();
  }
});

test('premises that were not tried within the resource limit stay in the support set', async () => {
  const ctx = await getContext();
  const x = ctx.Int.const('size');
  const names = ['a', 'b', 'c', 'd', 'e'];
  const assumptions = names.map((name) => ({ source: { ...source, name }, assume: x.ge(0) }));
  expect(await support(x.lt(0), assumptions)).toEqual({ minimal: true, used: [{ ...source, name: 'e' }] });
  // Each read of the counter reports more work, so only three removals are tried.
  let value = 0;
  const statistics = vi
    .spyOn(ctx.Solver.prototype, 'statistics')
    .mockImplementation((() => [{ key: 'rlimit count', value: (value += 600_000) }]) as never);
  try {
    expect(await support(x.lt(0), assumptions)).toEqual({
      minimal: false,
      used: [
        { ...source, name: 'd' },
        { ...source, name: 'e' },
      ],
    });
  } finally {
    statistics.mockRestore();
  }
});

test('the minimization deadline preserves all untested groups', async () => {
  const ctx = await getContext();
  const x = ctx.Int.const('size');
  const other: Premise = { kind: 'field', name: 'length' };
  const assumptions = [
    { source, assume: x.ge(1) },
    { source: other, assume: x.ge(0) },
  ];
  let time = 0;
  const now = vi.spyOn(performance, 'now').mockImplementation(() => (time += 60001));
  try {
    expect(await support(x.lt(0), assumptions)).toEqual({ minimal: false, used: [source, other] });
  } finally {
    now.mockRestore();
  }
});

test('certificate translation accepts exactly 128 rows and fails closed on overflow', async () => {
  const ctx = await getContext();
  const x = ctx.Int.const('x');
  const rows = [x.lt(1), ...Array.from({ length: 127 }, () => x.ge(1))];
  expect(certifyUnsat(rows)).toBe(true);
  expect(certifyUnsat([...rows, x.ge(1)])).toBe(false);
});

test('unsupported operators and deeply nested formulas cannot be certified from a contradictory prefix', async () => {
  const ctx = await getContext();
  const x = ctx.Int.const('x');
  let deep = x.eq(0);
  for (let i = 0; i < 130; i++) deep = deep.not();
  const fifth = x.mul(x).mul(x).mul(x).mul(x).eq(0);
  const quantified = ctx.ForAll([x], x.ge(0).or(x.lt(0)));
  const rounded = ctx.ToInt(ctx.Real.const('r')).eq(x);
  for (const formula of [deep, fifth, quantified, rounded]) {
    expect(certifyUnsat([x.lt(0), x.ge(0), formula])).toBe(false);
  }
});

test('proof replay independently checks whether the original query is supported', async () => {
  const ctx = await getContext();
  const x = ctx.Int.const('x');
  const nonlinear = x.mul(x).mul(x).mul(x).mul(x).mul(x).lt(0);
  const recording = new ProofTape();
  expect(recording.remaining).toBe(0);
  expect(recording.step('a.ts', 'f', 1, [nonlinear], false)).toContain('Unsupported linear proof step');
  expect(recording.recording.steps).toEqual([]);
  const replay = new ProofTape({
    format: 'rattlescript-linear-v1',
    steps: [
      {
        file: 'a.ts',
        name: 'f',
        goal: 1,
        formulas: [nonlinear.sexpr()],
        rule: 'linear-combination',
        weights: [['1']],
      },
    ],
  });
  expect(replay.step('a.ts', 'f', 1, [nonlinear], false)).toBe('Unsupported linear proof step or translation limit');
  expect(replay.remaining).toBe(0);
});

test('a contradiction exceeding the coefficient limit is left uncertified', async () => {
  const ctx = await getContext();
  const x = ctx.Int.const('x');
  const limit = 1n << 4096n;
  expect(certifyUnsat([x.mul(limit).lt(0), x.ge(0)])).toBe(true);
  expect(certifyUnsat([x.mul(limit + 1n).lt(0), x.ge(0)])).toBe(false);
});

test('unexpected solver errors propagate separately from unsupported certificates', async () => {
  const ctx = await getContext();
  const formula = ctx.Bool.val(false);
  const failure = new Error('solver unavailable');
  const declaration = vi.spyOn(formula, 'decl').mockImplementation(() => {
    throw failure;
  });
  try {
    expect(() => certifyUnsat([formula])).toThrow(failure);
  } finally {
    declaration.mockRestore();
  }
});
