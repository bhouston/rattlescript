import { expect, test } from 'vitest';
import { dependencies } from '../packages/ir/src/engine.js';
import { children, type Expr } from '../packages/ir/src/ir.js';
import { rewrite } from '../packages/core/src/loop-inference.js';

test('expression traversal and substitution include binding refinement checks', () => {
  const loc = { file: 'input.ts', line: 1, column: 1 };
  const input: Expr = { kind: 'var', name: 'input', loc };
  const bound: Expr = { kind: 'var', name: 'bound', loc };
  const check: Expr = { kind: 'binary', op: '<=', left: input, right: bound, loc };
  const binding: Expr = {
    kind: 'binding',
    name: 'bound',
    value: { kind: 'literal', value: 10, loc },
    check: { expr: check, refinement: 'uint8' },
    body: bound,
    loc,
  };
  expect(children(binding)).toContain(check);
  const rewritten = rewrite(binding, (node) =>
    node.kind === 'var' && node.name === 'input' ? { kind: 'literal', value: 5, loc } : undefined,
  );
  expect(rewritten).toMatchObject({
    kind: 'binding',
    check: { refinement: 'uint8', expr: { left: { kind: 'literal', value: 5 } } },
  });
  expect(check).toMatchObject({ left: { kind: 'var', name: 'input' } });
});

const loc = { file: 'input.ts', line: 1, column: 1 };
const call = (name: string): Expr => ({ kind: 'call', name, args: [], loc });
const [a, b, c] = ['a', 'b', 'c'].map(call) as [Expr, Expr, Expr];
const spec = { name: 'E.m', params: [], fields: new Set<string>(), float64: false, requires: [], ensures: [] };
// Every property is required here, so tsc also reports a new optional one. Give each nested
// expression a call, in the order in which the callees must be found.
const nested: { [K in Expr['kind']]: Required<Omit<Extract<Expr, { kind: K }>, 'kind' | 'loc'>> } = {
  symbol: { id: 'input.ts:0', binding: 'INVALID' },
  literal: { value: 1, floating: false, intrinsic: 'I' },
  var: { name: 'x', guard: [] },
  length: { name: 'xs' },
  array: { name: 'xs', of: 'key' },
  size: { name: 'm' },
  collection: { sort: 'Set<number>' },
  external: { receiver: 'e', spec: { ...spec, sort: 'void' }, args: [a, b], guard: [], date: c, host: true },
  date: { of: 'time', operand: a },
  lengthOf: { operand: a, array: true },
  elementOf: { operand: a, index: b },
  math: { method: 'max', args: [a, b], quotient: false, spread: c },
  string: { method: 'slice', args: [a, b], regex: '', spread: c },
  call: {
    name: 'a',
    types: {},
    bind: 'r',
    callback: { name: 'b', loc },
    args: [{ kind: 'var', name: 'i', loc }],
    indices: [{ name: 'i', value: c, at: 0 }],
    functions: { g: { params: [], body: call('d') } },
  },
  filled: { length: a, value: b, sort: 'number[]' },
  heapArray: { object: a, cells: '#array cells', sort: 'number[]' },
  rowCopy: { length: a, identity: b, sort: 'number[]' },
  elements: { values: [a, b], sort: 'number[]' },
  join: { arrays: [a, b], sort: 'number[]', spreadArgs: true },
  slice: { name: 'xs', from: a, to: b },
  count: { array: a },
  joined: { array: a, separator: b, implicit: true },
  chunks: { name: 'xs', stride: a },
  pick: { name: 'xs', at: 'ys' },
  sorted: { name: 'xs', descending: false, values: true, unordered: true },
  matchLengths: { operand: a, regex: '/a+/', floating: false },
  matches: { operand: a, regex: '/a+/' },
  parts: { operand: a, separator: b, regex: '/,/', limit: c },
  segments: { operand: a },
  keys: { checks: [a, b], valuesOf: 'keys' },
  fresh: { values: [a, b], sort: 'number[]' },
  push: { name: 'xs', values: [a, b] },
  sequence: { op: 'shift', args: [a, b] },
  apply: { name: 'f', sort: 'boolean', args: [a, b], fresh: true },
  record: { sort: '<{x:number,y:number} without null, undefined, number>', values: [a, b], elements: 'xs[]#id' },
  convert: { target: 'number', operand: a, message: '', hint: '' },
  coerce: { to: 'string', operand: a, text: true, primitive: true },
  unary: { op: '!', operand: a },
  increase: {
    operand: a,
    contract: { name: 'Step', input: 'x', requires: [], ensures: [{ kind: 'literal', value: true, loc }] },
  },
  binary: { op: '+', left: a, right: b },
  conditional: { test: a, yes: b, else: c },
  binding: { name: 'x', value: a, check: { expr: b, refinement: 'R' }, body: c },
  index: { name: 'xs', index: a },
  read: { name: 'v', method: 'm', offset: a, littleEndian: b, spec: { width: 1, min: 0, max: 1 }, guard: [] },
  quantifier: { op: 'forall', name: 'i', lower: a, upper: b, body: c },
  iterate: {
    method: 'map',
    name: 'xs',
    element: 'x',
    position: 'i',
    body: a,
    waits: true,
    same: true,
    chunkLength: true,
    key: b,
    sort: 'number[]',
  },
  reduce: { name: 'xs', acc: 's', element: 'x', position: 'i', init: a, body: b, invariants: [c], upper: a },
  truncate: { name: 'xs', length: a },
  store: { name: 'xs', index: a, value: b, append: true },
  has: { name: 'm', key: a },
  get: { name: 'm', key: a },
  update: { name: 'm', method: 'set', key: a, value: b },
  null: {},
  test: { test: 'typeof', of: 'number', operand: a },
  new: { shared: { object: a, index: b } },
  field: { object: a, field: 'x', index: b, entry: false },
};

test.each(Object.entries(nested))('finds and replaces every call inside %s', (kind, fields) => {
  const expr = { kind, loc, ...fields } as Expr;
  const names = (e: Expr) => [
    ...dependencies({ loc, name: 'f', params: [], sort: 'number', requires: [e], ensures: [], body: [] }).keys(),
  ];
  const present = ['a', 'b', 'c', 'd'].filter((name) => JSON.stringify(expr).includes(`"name":"${name}"`));
  expect(names(expr)).toEqual(present);
  if (kind === 'call') return;
  const replaced = rewrite(expr, (e) => (e.kind === 'call' ? { ...e, name: e.name + '2' } : undefined));
  expect(names(replaced)).toEqual(present.map((name) => name + '2'));
});
