import { expect, test } from 'vitest';
import { solve } from '../src/engine.js';
import type { Expr, Fn, Stmt } from '../src/ir.js';
import { validate } from '../src/validate.js';

const loc = { file: 'input.ts', line: 2, column: 3 };
/** Where the mistake is. */
const at = { file: 'input.ts', line: 7, column: 5 };
const num = (value: number, where = loc): Expr => ({ kind: 'literal', value, loc: where });
const yes: Expr = { kind: 'literal', value: true, loc };
const read = (name: string, where = loc): Expr => ({ kind: 'var', name, loc: where });
const binary = (op: string, left: Expr, right: Expr): Expr => ({ kind: 'binary', op, left, right, loc });
const declare = (kind: 'const' | 'let', name: string, expr: Expr): Stmt => ({ kind, name, expr, loc });
const assign = (name: string, expr: Expr, where = loc): Stmt => ({ kind: 'assign', name, expr, loc: where });
const branch = (...body: Stmt[]): Stmt => ({ kind: 'if', test: yes, yes: body, else: [], loc });
const jump = (kind: 'break' | 'continue'): Stmt => ({ kind, loc: at });
const loop = (body: Stmt[], more: Partial<Extract<Stmt, { kind: 'while' }>> = {}): Stmt => {
  const n = read('n');
  const rest = { invariants: [binary('>=', n, num(0))], inferred: {}, update: [] };
  return { kind: 'while', test: binary('>', n, num(0)), decreases: n, ...rest, body, loc, ...more };
};
const one: Stmt = { kind: 'return', expr: num(1), loc };
const strange = { kind: 'strange', loc: at };

/** A function that returns 1 and says so. */
const fn = (body: Stmt[], more: Partial<Fn> = {}): Fn => ({
  name: 'f',
  loc,
  sort: 'number',
  params: [],
  requires: [],
  ensures: [{ result: 'result', expr: binary('===', read('result'), num(1)) }],
  body: [...body, one],
  ...more,
});
const problems = (...functions: Fn[]) =>
  [...validate(functions).values()].map(({ message, line, column }) => [
    /: (.*)\. This is a bug in VerifyScript/.exec(message)![1],
    line,
    column,
  ]);

test.each<[string, Fn, string, typeof loc]>([
  ['an assignment to a local that nothing declares', fn([assign('x', num(2), at)]), 'Unknown variable x', at],
  [
    'a boolean for a local that is a number',
    fn([declare('let', 'x', num(0)), assign('x', { ...yes, loc: at })]),
    'Expected number for x, got boolean',
    at,
  ],
  [
    'two parameters with one name',
    fn([], {
      loc: at,
      params: [
        { name: 'x', sort: 'number' },
        { name: 'x', sort: 'boolean' },
      ],
    }),
    'Parameter x is declared twice',
    at,
  ],
  ['an unknown name after a return', fn([one, { kind: 'return', expr: read('x', at), loc }]), 'Unknown variable x', at],
  ['a break outside a loop', fn([jump('break')]), 'A break has nothing to leave', at],
  ['a continue outside a loop', fn([jump('continue')]), 'A continue has nothing to leave', at],
  [
    'a continue in a switch outside a loop',
    fn([{ kind: 'switch', body: [jump('continue')], loc }]),
    'A continue has nothing to leave',
    at,
  ],
  ['an unknown statement', fn([strange as unknown as Stmt]), 'Unknown kind of statement strange', at],
  [
    'an unknown expression',
    fn([{ kind: 'lemma', expr: strange as unknown as Expr, loc }]),
    'Unknown kind of expression strange',
    at,
  ],
  [
    'a local that a branch declares',
    fn([branch(declare('const', 'x', num(1))), assign('x', num(2), at)]),
    'Unknown variable x',
    at,
  ],
  [
    'an outer local after an inner one with its name',
    fn([
      declare('let', 'x', num(1)),
      branch(declare('let', 'x', num(2))),
      { kind: 'return', expr: read('x', at), loc },
    ]),
    'Unknown variable x',
    at,
  ],
  [
    'a loop that replaces the name in its own test',
    fn([
      declare('let', 'n', num(3)),
      loop([declare('let', 'n', num(9))], { test: binary('>', read('n', at), num(0)) }),
    ]),
    'Unknown variable n',
    loc,
  ],
  [
    'an array that changes and one that cannot, under one name',
    fn([
      declare('const', 'x', { kind: 'fresh', values: [], sort: 'number[]', loc }),
      { ...declare('const', 'x', { kind: 'elements', values: [], sort: 'number[]', loc }), loc: at },
    ]),
    'x is declared twice, and only one of them can change',
    at,
  ],
])('refuses %s', async (_, broken, message, where) => {
  expect(problems(broken)).toEqual([[message, where.line, where.column]]);
  expect(await solve([broken])).toEqual({
    verified: [],
    diagnostics: [
      {
        ...where,
        message: `VerifyScript produced malformed code for f: ${message}. This is a bug in VerifyScript, so nothing is proved. Please report it at https://github.com/bhouston/verifyscript/issues`,
      },
    ],
  });
});

const id = fn([], { name: 'id', params: [{ name: 'x', sort: 'number' }] });
const call = (...args: Expr[]): Expr => ({ kind: 'call', name: 'id', args, loc: at });
test.each<[string, Expr, string]>([
  ['too few arguments', call(), 'Incorrect argument count for id'],
  ['another sort', call({ ...yes, loc: at }), 'Expected number for x of id, got boolean'],
])('refuses a call with %s', (_, expr, message) => {
  expect(problems(id, fn([{ kind: 'lemma', expr, loc }]))).toEqual([[message, at.line, at.column]]);
});

test('proves the other functions, but no caller of a malformed one', async () => {
  const broken = fn([jump('break')], { name: 'id', params: id.params });
  const caller = fn([{ kind: 'lemma', expr: call(num(1)), loc }], { name: 'caller' });
  const { verified, diagnostics } = await solve([broken, caller, fn([])]);
  expect(verified).toEqual(['f']);
  expect(diagnostics.map(({ message }) => message)).toEqual([
    expect.stringContaining('malformed code for id: A break has nothing to leave'),
    'Unverified callee id',
  ]);
});

test('accepts what the lowering makes on purpose', () => {
  const xs = (expr: Expr) => declare('const', 'xs', expr);
  const list: Expr = { kind: 'elements', values: [num(1)], sort: 'number[]', loc };
  const body = [
    // `const xs = []; xs.push(1)`
    xs({ kind: 'fresh', values: [], sort: 'number[]', loc }),
    assign('xs', { kind: 'push', name: 'xs', values: [num(1)], loc }),
    // `{ let c = 1 } { let c = true }`
    declare('let', 'c', num(1)),
    declare('let', 'c', yes),
    // `const ys = c ? a : b`, where only one branch makes an array of its own
    branch(declare('const', 'made', list)),
    declare('const', 'ys', {
      kind: 'conditional',
      test: read('c'),
      yes: list,
      else: { kind: 'array', name: 'made', loc },
      loc,
    }),
    declare('let', 'n', num(3)),
    loop([branch(jump('continue')), { kind: 'switch', body: [jump('break')], loc }, jump('break')], {
      update: [assign('n', binary('-', read('n'), num(1)))],
      // A guess that nothing can evaluate. The engine drops it.
      candidates: [read('nothing')],
    }),
  ];
  expect(problems(fn(body))).toEqual([]);
});

test('accepts a Set result, and a type parameter where undefined is allowed too', () => {
  const set = fn([], {
    collectionResult: 'Set',
    arrayResult: 'string[]',
    ensures: [],
    body: [
      declare('const', 's', { kind: 'collection', sort: 'Set<string>', loc }),
      { kind: 'return', expr: { kind: 'array', name: 's', of: 'key', loc }, loc },
    ],
  });
  const generic = fn([], {
    name: 'g',
    params: [{ name: 'x', sort: '<T>' }],
    sort: '<T>',
    ensures: [],
    body: [
      declare('let', 'y', { kind: 'convert', target: '<T>|undefined', operand: read('x'), loc }),
      assign('y', read('x')),
      { kind: 'return', expr: read('y'), loc },
    ],
  });
  expect(problems(set, generic)).toEqual([]);
});

test('leaves a call of a function that was refused earlier to the engine', async () => {
  const caller = fn([
    declare('const', 'done', { kind: 'call', name: 'gone', args: [], bind: 'r', loc: at }),
    declare('const', 'x', read('r.x')),
  ]);
  expect(problems(caller)).toEqual([]);
  const { diagnostics } = await solve([caller], {}, { unsupported: new Set(['gone']) });
  expect(diagnostics).toEqual([{ ...at, message: 'Unverified callee gone' }]);
});
