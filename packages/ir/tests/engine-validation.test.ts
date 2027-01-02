import { expect, test, vi } from 'vitest';
import { solve } from '../src/engine.js';
import type { Expr, Fn } from '../src/ir.js';
import { resourceLimits } from '../src/solver-limits.js';
import { sharedContext } from './shared-context.js';

const loc = { file: 'input.ts', line: 2, column: 3 };
const zero: Expr = { kind: 'literal', value: 0, loc };
const bool: Expr = { kind: 'literal', value: true, loc };
const float: Expr = { kind: 'literal', value: 1, floating: true, loc };
const variable: Expr = { kind: 'var', name: 'x', loc };

function fn(expr: Expr, overrides: Partial<Fn> = {}): Fn {
  return {
    name: 'example',
    loc,
    sort: 'number',
    params: [],
    requires: [],
    ensures: [],
    body: [{ kind: 'return', expr, loc }],
    ...overrides,
  };
}

/** What `validate` says about a function that it refuses. */
const malformed = (message: string, name = 'example') =>
  `VerifyScript produced malformed code for ${name}: ${message}. This is a bug in VerifyScript, so nothing is proved. Please report it at https://github.com/bhouston/verifyscript/issues`;

// Exercise the solver boundary independently of the frontend's own type checks.
test.each<[Expr, string, Partial<Fn>?]>([
  [{ kind: 'literal', value: 2 ** 53, loc }, 'Expected a safe integer literal'],
  [{ kind: 'convert', target: 'number', operand: bool, loc }, 'Expected a numeric conversion'],
  [variable, malformed('Unknown variable x')],
  [{ kind: 'length', name: 'x', loc }, malformed('Unknown array x')],
  [
    { kind: 'conditional', test: zero, yes: zero, else: zero, loc },
    malformed('Expected boolean for a condition, got number'),
  ],
  [{ kind: 'conditional', test: bool, yes: zero, else: bool, loc }, 'Mismatched branch types'],
  [
    { kind: 'quantifier', op: 'forall', name: 'i', lower: zero, upper: float, body: bool, loc },
    malformed('Expected number for a bound, got float64'),
  ],
  [{ kind: 'unary', op: '+', operand: float, loc }, 'Expected numeric negation'],
  [{ kind: 'unary', op: '~', operand: bool, loc }, 'Unsupported unary operation ~'],
  [{ kind: 'binary', op: '|', left: zero, right: bool, loc }, 'Bitwise operators require numbers'],
  [{ kind: 'unary', op: '-', operand: bool, loc }, 'Unsupported unary operation -', { sort: 'boolean' }],
  [{ kind: 'binary', op: '+', left: zero, right: float, loc }, 'Mismatched operand types'],
  [{ kind: 'binary', op: '+', left: bool, right: bool, loc }, 'Expected integers', { sort: 'boolean' }],
  [{ kind: 'binary', op: '/', left: zero, right: zero, loc }, 'Expected bigint division'],
  [
    { kind: 'fresh', values: [], sort: 'number[]', loc },
    'Expected a local array statement',
    { arrayResult: 'number[]' },
  ],
  [{ kind: 'binary', op: '**', left: zero, right: zero, loc }, 'Unsupported operator **'],
  [
    { kind: 'binary', op: '**', left: float, right: float, loc },
    'Unsupported floating-point operation **',
    { sort: 'float64' },
  ],
  [{ kind: 'math', method: 'max', args: [float, zero], loc }, 'Expected binary64 operands', { sort: 'float64' }],
  [{ kind: 'math', method: 'max', args: [zero, float], loc }, 'Expected safe integers'],
  [{ kind: 'math', method: 'exp', args: [float], loc }, 'Unsupported float64 Math.exp', { sort: 'float64' }],
  [{ kind: 'math', method: 'exp', args: [zero], loc }, 'Unknown Math intrinsic'],
  [{ kind: 'increase', operand: zero, loc }, malformed('Expected bigint for the input of a callback, got number')],
  [{ kind: 'call', name: 'missing', args: [], loc }, 'Unknown function missing'],
  [
    { kind: 'read', name: 'x', method: 'get', offset: zero, spec: { width: 1, min: 0, max: 255 }, loc },
    malformed('Unknown variable x.length'),
  ],
  [bool, malformed('Expected number for the result, got boolean')],
])('rejects invalid expressions with their location: %s', async (expr, message, overrides) => {
  expect(await solve([fn(expr, overrides)])).toEqual({ verified: [], diagnostics: [{ ...loc, message }] });
});

test.each<[Partial<Fn>, string]>([
  [{ body: [] }, 'Missing return'],
  [{ growthObligation: loc }, 'Expected bigint callback'],
  [{ decreases: bool }, 'Expected integer recursion measure'],
  [
    { body: [{ kind: 'while', test: bool, decreases: bool, invariants: [], inferred: {}, body: [], update: [], loc }] },
    'Expected integer loop measure',
  ],
])('rejects malformed function obligations: %s', async (fields, message) => {
  expect(await solve([fn(zero, fields)])).toEqual({ verified: [], diagnostics: [{ ...loc, message }] });
});

test.each<[Expr[], string]>([
  [[], malformed('Incorrect argument count for identity')],
  [[bool], malformed('Expected number for x of identity, got boolean')],
])('does not admit calls outside a verified signature: %s', async (args, message) => {
  const identity = fn(variable, { name: 'identity', params: [{ name: 'x', sort: 'number' }] });
  const caller = fn({ kind: 'call', name: 'identity', args, loc });
  expect(await solve([identity, caller])).toEqual({ verified: ['identity'], diagnostics: [{ ...loc, message }] });
});

test('enforces the nesting limit before constructing unbounded quantifier terms', async () => {
  let expr: Expr = bool;
  for (let i = 0; i < 9; i++)
    expr = { kind: 'quantifier', op: 'exists', name: 'i' + i, lower: zero, upper: zero, body: expr, loc };
  expect(await solve([fn(expr, { sort: 'boolean' })])).toEqual({
    verified: [],
    diagnostics: [{ ...loc, message: 'Quantifier budget exceeded' }],
  });
});

test('rejects a scalar supplied to an array parameter', async () => {
  const size = fn({ kind: 'length', name: 'xs', loc }, { name: 'size', params: [{ name: 'xs', sort: 'number[]' }] });
  const caller = fn({ kind: 'call', name: 'size', args: [zero], loc });
  expect(await solve([size, caller])).toEqual({
    verified: ['size'],
    diagnostics: [{ ...loc, message: malformed('Expected number[] for xs of size, got number') }],
  });
});

test('distinguishes bigint array values from numeric indices', async () => {
  const params: Fn['params'] = [{ name: 'xs', sort: 'bigint[]' }];
  const length: Expr = { kind: 'length', name: 'xs', loc };
  const first = fn(
    { kind: 'index', name: 'xs', index: zero, loc },
    {
      params,
      sort: 'bigint',
      requires: [{ kind: 'binary', op: '>', left: length, right: zero, loc }],
    },
  );
  expect(await solve([first])).toEqual({ verified: ['example'], diagnostics: [] });
  const bad = fn(
    { kind: 'index', name: 'xs', index: { kind: 'literal', value: 0n, loc }, loc },
    { params, sort: 'bigint' },
  );
  expect(await solve([bad])).toEqual({
    verified: [],
    diagnostics: [{ ...loc, message: malformed('Expected number for an index, got bigint') }],
  });
});

test('rejects a symbolic error tolerance even when all operands have binary64 type', async () => {
  const expr: Expr = { kind: 'math', method: 'withinAbsolute', args: [float, float, variable], loc };
  const candidate = fn(expr, { sort: 'boolean', params: [{ name: 'x', sort: 'float64' }] });
  expect(await solve([candidate])).toEqual({
    verified: [],
    diagnostics: [{ ...loc, message: 'Expected literal error budget' }],
  });
});

test('external commands require receiver fields and cannot supply expression values', async () => {
  const command: Expr = {
    kind: 'external',
    receiver: 'counter',
    args: [],
    loc,
    spec: {
      name: 'Counter.reset',
      sort: 'void',
      fields: new Set(['value']),
      params: [],
      requires: [],
      ensures: [],
      float64: false,
    },
  };
  expect(await solve([fn(command)])).toEqual({
    verified: [],
    diagnostics: [{ ...loc, message: malformed('Unknown receiver field counter.value') }],
  });
  const candidate = fn(command, { params: [{ name: 'counter.value', sort: 'number' }] });
  expect(await solve([candidate])).toEqual({
    verified: [],
    diagnostics: [{ ...loc, message: 'Expected a non-void external method' }],
  });
});

test('only single-expression specifications may be expanded inside a quantifier', async () => {
  const call: Expr = { kind: 'call', name: 'predicate', args: [], loc };
  const caller = fn(
    { kind: 'quantifier', op: 'forall', name: 'i', lower: zero, upper: zero, body: call, loc },
    { sort: 'boolean' },
  );
  const predicate = fn(bool, { name: 'predicate', sort: 'boolean' });
  expect(await solve([predicate, caller])).toEqual({
    verified: ['predicate'],
    diagnostics: [{ ...loc, message: 'Expected a specification function' }],
  });
  const spec = { ...predicate, spec: true };
  expect(await solve([spec, caller])).toEqual({ verified: ['predicate', 'example'], diagnostics: [] });
  const block: Fn = { ...spec, body: [{ kind: 'assert', expr: bool, loc }, ...spec.body] };
  expect(await solve([block, caller])).toEqual({
    verified: ['predicate'],
    diagnostics: [{ ...loc, message: 'Expected a single specification expression' }],
  });
});

// A query with this limit goes without the easier forms, which answer these small ones before any retry.
const queryResourceLimit = resourceLimits.quick;

// Simulate no answer from the incremental query and, without a witness, of
// the final unrestricted retry. Every restricted retry uses the real solver.
test.each([false, true])('checks whether a retry found a genuine violation (with witness: %s)', async (witness) => {
  const ctx = await sharedContext();
  const check = vi.spyOn(ctx.Solver.prototype, 'check');
  const retries: string[] = [];
  try {
    const candidate = fn(variable, {
      params: [{ name: 'x', sort: 'float64' }],
      sort: 'float64',
      requires: witness ? [{ kind: 'binary', op: '===', left: variable, right: { ...float, value: 2 }, loc }] : [],
      ensures: [{ result: 'r', expr: { kind: 'binary', op: '===', left: variable, right: float, loc } }],
    });
    const report = await solve([candidate], {
      queryResourceLimit,
      onQuery(query) {
        if (query.message === 'Missing return') check.mockResolvedValueOnce('unknown');
        if (query.strategy !== 'retry') return;
        retries.push(query.outcome);
        if (!witness) check.mockResolvedValueOnce('unknown');
      },
    });
    expect(report.verified).toEqual([]);
    if (witness) {
      expect(retries).toEqual(['unsat', 'sat']);
      expect(report.diagnostics).toMatchObject([
        { message: 'Postcondition failed', counterexample: { x: '2', $result: '2' } },
      ]);
    } else {
      // The final retry confirms a seeded sample. An unknown answer still proves nothing.
      expect(retries).toEqual(['unsat', 'unknown', 'unknown']);
      expect(report.diagnostics).toEqual([
        {
          ...loc,
          kind: 'inconclusive',
          obligation: 'postcondition',
          message: 'Inconclusive solver result for unproved postcondition. The solver gave up. Tighter bounds may help',
        },
      ]);
    }
  } finally {
    check.mockRestore();
  }
});

test('an unanswered feasibility check does not claim that the preconditions conflict', async () => {
  const ctx = await sharedContext();
  const check = vi.spyOn(ctx.Solver.prototype, 'check').mockResolvedValueOnce('unknown');
  try {
    const candidate = fn(variable, {
      params: [{ name: 'x', sort: 'float64' }],
      sort: 'float64',
      requires: [{ kind: 'binary', op: '===', left: variable, right: float, loc }],
    });
    expect((await solve([candidate], { queryResourceLimit })).diagnostics).toEqual([
      {
        ...loc,
        kind: 'inconclusive',
        obligation: 'infeasible-inputs',
        message:
          'Inconclusive solver result: could not confirm that any input satisfies the preconditions. The solver gave up. Tighter bounds may help',
      },
    ]);
  } finally {
    check.mockRestore();
  }
});

// A solver that has not run yet gives Z3's own error for a missing model.
test.each([
  ['input sample', 'float32', 2, ': could not confirm that any input satisfies the preconditions'],
  ['feasibility check', 'float64', 1, ': could not confirm that any input satisfies the preconditions'],
  ['violation', 'number', 1, ' for unproved postcondition'],
] as const)('a satisfiable %s without a model is inconclusive', async (_, sort, requests, subject) => {
  const ctx = await sharedContext();
  const empty = new ctx.Solver();
  const getModel = ctx.Solver.prototype.model;
  const model = vi.spyOn(ctx.Solver.prototype, 'model').mockImplementation(() => getModel.call(empty));
  try {
    const candidate = fn(variable, {
      params: [{ name: 'x', sort }],
      sort: sort === 'number' ? sort : 'float64',
      requires: sort === 'number' ? [] : [{ kind: 'binary', op: '===', left: variable, right: float, loc }],
      ensures: sort === 'number' ? [{ result: 'r', expr: { ...bool, value: false } as Expr }] : [],
    });
    expect(await solve([candidate])).toEqual({
      verified: [],
      diagnostics: [
        {
          ...loc,
          kind: 'inconclusive',
          obligation: sort === 'number' ? 'postcondition' : 'infeasible-inputs',
          message: `Inconclusive solver result${subject}. The solver gave up. Tighter bounds may help`,
        },
      ],
    });
    expect(model).toHaveBeenCalledTimes(requests);
  } finally {
    model.mockRestore();
    empty.release();
  }
});

test('a library contract that can hold needs no model', async () => {
  const ctx = await sharedContext();
  const empty = new ctx.Solver();
  const getModel = ctx.Solver.prototype.model;
  const model = vi.spyOn(ctx.Solver.prototype, 'model').mockImplementation(() => getModel.call(empty));
  try {
    const next = fn(zero, {
      name: 'next',
      trusted: true,
      body: [],
      ensures: [{ result: 'x', expr: { kind: 'binary', op: '>', left: variable, right: zero, loc } }],
    });
    const caller = fn({ kind: 'call', name: 'next', args: [], loc }, { ensures: next.ensures });
    expect(await solve([next, caller])).toEqual({ verified: ['example'], diagnostics: [] });
    // One for the contract and one for a return of the caller.
    expect(model).toHaveBeenCalledTimes(2);
  } finally {
    model.mockRestore();
    empty.release();
  }
});

test('an unexpected error while reading a model is not hidden', async () => {
  const ctx = await sharedContext();
  const model = vi.spyOn(ctx.Solver.prototype, 'model').mockImplementation(() => {
    throw new Error('Unexpected solver state');
  });
  try {
    const candidate = fn(zero, { ensures: [{ result: 'r', expr: { ...bool, value: false } as Expr }] });
    await expect(solve([candidate])).rejects.toThrow('Unexpected solver state');
  } finally {
    model.mockRestore();
  }
});

// Only the unrestricted retry may prove a goal after an incremental query without an answer.
test.each([false, true])('an unrestricted retry decides a timed-out goal (holds: %s)', async (holds) => {
  const ctx = await sharedContext();
  const check = vi.spyOn(ctx.Solver.prototype, 'check');
  const retries: string[] = [];
  try {
    const candidate = fn(variable, {
      params: [{ name: 'x', sort: 'float64' }],
      sort: 'float64',
      ensures: [
        { result: 'r', expr: { kind: 'binary', op: 'is', left: variable, right: holds ? variable : float, loc } },
      ],
    });
    const report = await solve([candidate], {
      queryResourceLimit,
      onQuery(query) {
        if (query.message === 'Missing return') check.mockResolvedValueOnce('unknown');
        if (query.strategy === 'retry') retries.push(query.outcome);
      },
    });
    expect(retries).toEqual(['unsat', holds ? 'unsat' : 'sat']);
    expect(report.verified).toEqual(holds ? ['example'] : []);
    expect(report.diagnostics.map((d) => d.message)).toEqual(holds ? [] : ['Postcondition failed']);
  } finally {
    check.mockRestore();
  }
});

test('propagates unexpected telemetry errors instead of returning a proof', async () => {
  await expect(
    solve([fn(zero)], {
      onQuery() {
        throw new Error('telemetry failed');
      },
    }),
  ).rejects.toThrow('telemetry failed');
});

test('reports parameter and result values even when the names collide', async () => {
  const candidate = fn(zero, {
    params: [{ name: '$result', sort: 'number' }],
    ensures: [{ result: 'r', expr: { kind: 'literal', value: false, loc } }],
  });
  const report = await solve([candidate]);
  expect(report.diagnostics[0]?.counterexample).toEqual({ $result: expect.any(String), $$result: '0' });
});

test('does not report an absent payload as a concrete result', async () => {
  const failure: Expr = { kind: 'literal', value: false, loc };
  const candidate = fn(bool, {
    sort: 'boolean',
    fields: [
      { name: 'ok', sort: 'boolean' },
      { name: 'value', sort: 'number', payload: true },
    ],
    body: [{ kind: 'return', expr: bool, fields: [failure, zero], loc }],
    ensures: [{ result: 'r', expr: failure }],
  });
  const report = await solve([candidate]);
  expect(report.diagnostics[0]?.counterexample).toEqual({ '$result.ok': 'false' });
});

test('rejects recursive groups with specification functions or circular measures', async () => {
  const a = fn({ kind: 'call', name: 'b', args: [], loc }, { name: 'a', decreases: zero });
  const b = fn({ kind: 'call', name: 'a', args: [], loc }, { name: 'b', decreases: zero });
  expect(await solve([{ ...a, spec: true }, b])).toEqual({
    verified: [],
    diagnostics: [{ ...loc, message: 'Mutual recursion requires first-order functions or lemmas' }],
  });
  expect(await solve([{ ...a, decreases: { kind: 'call', name: 'b', args: [], loc } }, b])).toEqual({
    verified: [],
    diagnostics: [{ ...loc, message: 'Circular induction contract or measure' }],
  });
});

test('rejects loop bodies that change the sort of the decreasing measure', async () => {
  const candidate = fn(zero, {
    params: [{ name: 'x', sort: 'number' }],
    body: [
      {
        kind: 'while',
        test: bool,
        decreases: variable,
        invariants: [],
        inferred: {},
        body: [{ kind: 'assign', name: 'x', expr: bool, loc }],
        update: [],
        loc,
      },
    ],
  });
  expect(await solve([candidate])).toEqual({
    verified: [],
    diagnostics: [{ ...loc, message: malformed('Expected number for x, got boolean') }],
  });
});

test('a read without a specified encoding supplies only its declared range', async () => {
  const read: Expr = {
    kind: 'read',
    name: 'data',
    method: 'sample',
    offset: zero,
    spec: { width: 1, min: 0, max: 10 },
    loc,
  };
  const candidate = fn(read, {
    params: [{ name: 'data.length', sort: 'number', range: { min: 1, max: 10 } }],
    ensures: [
      {
        result: 'r',
        expr: {
          kind: 'binary',
          op: '<=',
          left: { kind: 'var', name: 'r', loc },
          right: { kind: 'literal', value: 10, loc },
          loc,
        },
      },
    ],
  });
  expect(await solve([candidate])).toEqual({ verified: ['example'], diagnostics: [] });
  const quantifier: Expr = {
    kind: 'quantifier',
    op: 'exists',
    name: 'i',
    lower: zero,
    upper: zero,
    body: { kind: 'binary', op: '===', left: read, right: zero, loc },
    loc,
  };
  expect(await solve([fn(quantifier, { sort: 'boolean', params: candidate.params })])).toEqual({
    verified: [],
    diagnostics: [{ ...loc, message: 'Impure quantified expression' }],
  });
});

test('a call returning a record requires a projection binding', async () => {
  const callee = fn(bool, {
    name: 'record',
    sort: 'boolean',
    fields: [{ name: 'value', sort: 'number' }],
    body: [{ kind: 'return', expr: bool, fields: [zero], loc }],
    ensures: [{ result: 'r', expr: bool }],
  });
  const caller = fn({ kind: 'call', name: 'record', args: [], loc }, { sort: 'boolean' });
  expect(await solve([callee, caller])).toEqual({
    verified: ['record'],
    diagnostics: [{ ...loc, message: 'Expected record binding' }],
  });
});

test('bounds expansion of a deeply shared expression', async () => {
  let expr: Expr = zero;
  for (let depth = 0; depth < 14; depth++) expr = { kind: 'conditional', test: bool, yes: expr, else: expr, loc };
  expect(await solve([fn(expr)])).toEqual({
    verified: [],
    diagnostics: [{ ...loc, message: 'Inlining budget exceeded' }],
  });
});

test('records evidence even for obligations discharged by propositional relaxation', async () => {
  const root: Expr = {
    kind: 'external',
    args: [float],
    loc,
    receiver: 'Math',
    spec: {
      name: 'Math.sqrt',
      params: [{ name: 'x', sort: 'float64' }],
      fields: new Set(),
      sort: 'float64',
      requires: [],
      ensures: [],
      float64: true,
    },
  };
  const evidence = new Map();
  const candidate = fn(root, { sort: 'float64', ensures: [{ result: 'r', expr: bool }] });
  expect(await solve([candidate], {}, { evidence })).toEqual({ verified: ['example'], diagnostics: [] });
  expect(evidence.get('example')).toContainEqual(
    expect.objectContaining({ violation: 'Postcondition failed', result: 'unsat' }),
  );
});

test('widened integer comparisons agree in both directions under a safe-integer guard', async () => {
  const widened: Expr = { kind: 'convert', target: 'float64', operand: zero, loc };
  const equal: Expr = { kind: 'binary', op: '===', left: variable, right: widened, loc };
  const unequal: Expr = { kind: 'binary', op: '!==', left: widened, right: variable, loc };
  const candidate = fn(equal, {
    params: [{ name: 'x', sort: 'float64' }],
    sort: 'boolean',
    requires: [{ kind: 'math', method: 'isSafeInteger', args: [variable], loc }],
    ensures: [
      { result: 'r', expr: { kind: 'binary', op: '!==', left: { kind: 'var', name: 'r', loc }, right: unequal, loc } },
    ],
  });
  expect(await solve([candidate])).toEqual({ verified: ['example'], diagnostics: [] });
});

test.each(['float32', 'float64'] as const)('a %s callback input must survive a conversion to float32', async (sort) => {
  const callee = fn(zero, { name: 'run', functions: { f: { params: [sort], sort: 'float32' } } });
  const body: Expr = { kind: 'convert', target: 'float32', operand: variable, loc };
  const caller = fn({
    kind: 'call',
    name: 'run',
    args: [],
    functions: { f: { params: [{ name: 'x', sort }], body } },
    loc,
  });
  const report = await solve([callee, caller]);
  if (sort === 'float32') expect(report).toEqual({ verified: ['run', 'example'], diagnostics: [] });
  else
    expect(report.diagnostics).toMatchObject([
      { ...loc, message: 'Conversion to float32 loses precision. Use Math.fround' },
    ]);
});
