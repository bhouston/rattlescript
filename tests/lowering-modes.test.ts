import ts from 'typescript';
import { expect, test } from 'vitest';
import { lower } from '../packages/core/src/frontend.js';
import { loadLibraries } from '../packages/core/src/library.js';
import { parse } from '../packages/core/src/syntax.js';

// Contracts, assertions, loop tests, quantifiers and array callbacks each admit different
// expressions. These tests only lower, so nothing but the frontend can reject a program.
const pack = loadLibraries([
  ts.createSourceFile(
    'sensor.d.ts',
    `interface Sensor {
      readonly length: NonNegativeInteger;
      /** @reads 1
       * @range 0 255 */
      read(offset: number): number;
      /** @requires x > 0 */
      probe(x: number): number;
    }`,
    ts.ScriptTarget.ES2022,
    true,
  ),
]);

const prelude = `
  spec function valid(x: number): boolean { return x > 0; }
  lemma function trivial(x: number): void ensures x === x; { }
  function next(x: number): number { return x; }
  function copy(xs: readonly number[]): readonly number[] { return xs; }
  function pair(x: number): { readonly a: number } { return { a: x }; }
`;

function messages(text: string) {
  const parsed = parse('input.vts', prelude + text);
  if ('message' in parsed) throw new Error(parsed.message);
  return lowered(parsed.text, parsed.bind);
}

function lowered(text: string, bind?: (source: ts.SourceFile) => void, float64 = false) {
  const source = ts.createSourceFile('input.ts', text, ts.ScriptTarget.ES2022, true);
  bind?.(source);
  const options: ts.CompilerOptions = { types: [], lib: ['lib.es2015.d.ts'], target: ts.ScriptTarget.ES2022 };
  const host = ts.createCompilerHost(options);
  const read = host.getSourceFile.bind(host);
  host.getSourceFile = (file, ...args) => (file === source.fileName ? source : read(file, ...args));
  const program = ts.createProgram([source.fileName], options, host);
  return lower(source, program.getTypeChecker(), pack, { float64, forceMixed: true }).diagnostics.map((d) => d.message);
}

const external = 'External methods are only supported in executable code';
const unmodeled = 'Unmodeled library reads inside contracts are unsupported';
const call = 'Calls inside contracts are unsupported';
const callback = 'Array callbacks can only call specification functions in contracts';
const spec = 'Specification functions are proof-only';
const ghost = 'Ghost values cannot affect executable code';
const quantifier = 'Quantifiers are proof-only';
const array = 'Bind an array result directly to a const or return it';

const f = (body: string, contract = '') => `function f(s: Sensor, xs: readonly number[], x: number): number
  ${contract} { ${body} }`;
const loop = (test: string, clause = 'invariant true;') =>
  f(`let i = 0; while (${test}) ${clause} decreases 5 - i; { i = i + 1; } return i;`);
const reducer = (body: string) => f(`return xs.reduce((a, y) => { ${body} return a; }, 0);`);

test.each([
  // Contracts
  [f('return x;', 'requires s.probe(1) > 0;'), external],
  [f('return x;', 'requires s.read(0) > 0;'), unmodeled],
  [f('return x;', 'requires next(x) > 0;'), call],
  [f('return x;', 'ensures next(result) > 0;'), call],
  [f('return x;', 'decreases next(x);'), call],
  [f('return x;', "requires 'a,b'.split(',')[0].padStart(next(x)) === 'a';"), call],
  [loop('i < 5', 'invariant next(i) > 0;'), call],
  [f('ghost const g = next(x); return x;'), call],
  [f('trivial(next(x)); return x;'), call],
  [f('return x;', 'requires xs.includes(next(x));'), call],
  [f('return x;', 'requires xs.indexOf(s.read(0)) === 0;'), unmodeled],
  [reducer('invariant(next(a) > 0);'), callback],
  // Assertions. A call is evaluated like in executable code.
  [f('assert s.probe(1) > 0; return x;'), external],
  [f('assert s.read(0) > 0; return x;'), unmodeled],
  // Loop tests are pure, but they run.
  [loop('i < 5 && valid(i)'), spec],
  [loop('i < 5 && forall(0, 1, (j: number) => j === 0)'), quantifier],
  [f('ghost const g = x; let i = 0; while (i < g) { i = i + 1; } return i;'), ghost],
  [loop('i < 5 && xs.reduce((a, y) => { invariant(valid(y)); return a; }, 0) === 0'), spec],
  // Quantifiers
  [f('assert forall(0, 1, (i: number) => s.probe(i) > 0); return x;'), external],
  [f('assert forall(0, 1, (i: number) => next(i) > 0); return x;'), call],
  [f('assert forall(0, next(x), (i: number) => i > 0); return x;'), call],
  // Array callbacks
  [f('return xs.every(y => s.probe(y) > 0) ? 1 : 0;'), external],
  [f('return xs.every(y => next(y) > 0) ? 1 : 0;'), callback],
  [f('assert xs.every(y => next(y) > 0); return x;'), callback],
  [f('return xs.every(y => xs.includes(next(y))) ? 1 : 0;'), callback],
  [f('return xs.every(y => xs.slice(1) === xs) ? 1 : 0;'), 'Bind a slice result directly to a const or return it'],
  [f('return xs.every(y => valid(y)) ? 1 : 0;'), spec],
  [f('return xs.reduce((a, y) => next(a), 0);'), callback],
  [f('return xs.reduce((a, y) => a + s.probe(y), 0);'), external],
  [f('return xs.every(y => { if (y > 0) { const z = y; return z > 0; } return z > 0; }) ? 1 : 0;'), 'Unknown'],
  [f('return xs.every(y => { const z = w; const w = y; return z > 0; }) ? 1 : 0;'), 'Callback local used before'],
])('rejects %s', (text, message) => {
  expect(messages(text)).toEqual([expect.stringContaining(message)]);
});

test('calls functions and library methods in a loop test, but not in its invariant', () => {
  for (const [condition, message] of [
    ['s.probe(1) > 0', external],
    ['s.read(0) > 0', unmodeled],
    ['next(i) < 5', call],
  ] as const) {
    expect(messages(loop(`i < 5 && ${condition}`))).toEqual([]);
    expect(messages(loop('i < 5', `invariant ${condition};`))).toEqual([expect.stringContaining(message)]);
  }
});

test('admits error budgets only in proofs', () => {
  const near = 'withinAbsolute(x, x, 1)';
  const program = (body: string) =>
    lowered(
      `import { assert, decreases, requires, withinAbsolute } from '@verifyscript/core';
      function f(x: number): number { ${body} }`,
      undefined,
      true,
    );
  const message = 'Expected a binary64 proof context';
  expect(program(`requires(${near}); assert(${near}); return x;`)).toEqual([]);
  expect(program(`return ${near} ? 1 : 0;`)).toEqual([message]);
  expect(program(`while (${near}) { decreases(1n); } return x;`)).toEqual([message]);
});

test('calls an increasing callback only in executable code', () => {
  const program = (body: string) => messages(`function g(step: IncreasingBigInt, x: bigint): bigint { ${body} }`);
  const message = 'Expected one bigint callback argument in executable code';
  expect(program('return step(x);')).toEqual([]);
  expect(program('assert step(x) > x; return x;')).toEqual([message]);
  expect(program('let i = x; while (step(i) < 5n) decreases 5n - i; { i = i + 1n; } return i;')).toEqual([message]);
});

// The rest of a function is executable code again after each of these.
test.each([
  ['a contract', '', 'requires valid(x); ensures valid(result);'],
  ['an assertion', 'assert valid(x);', ''],
  ['a ghost', 'ghost const h = valid(x);', ''],
  ['a lemma', 'trivial(x);', ''],
  ['a loop', 'let i = 0; while (i < 5) invariant valid(i) || i === 0; decreases 5 - i; { i = i + 1; }', ''],
  ['a for loop', 'for (let i = 0; i < 5; i++) { }', ''],
  ['a quantifier', 'assert forall(0, 1, (i: number) => valid(i));', ''],
  ['an array callback', 'const all = xs.every(y => y > 0);', ''],
  ['a reducer', 'const sum = xs.reduce((a, y) => { invariant(valid(a)); return a; }, 0);', ''],
])('restores executable code after %s', (_, before, contract) => {
  const after = (body: string) => f(`ghost const g = x; ${before} ${body}`, contract);
  expect(messages(after('return next(x) + s.probe(1) + s.read(0);'))).toEqual([]);
  expect(messages(after('return valid(x) ? 1 : 0;'))).toEqual([spec]);
  expect(messages(after('return g;'))).toEqual([ghost]);
  expect(messages(after('return forall(0, 1, (i: number) => i === 0) ? 1 : 0;'))).toEqual([quantifier]);
});

test('restores the surrounding mode after a nested callback or quantifier', () => {
  // The call follows the callback in one expression, so only the assertion surrounds it.
  expect(messages(f('assert xs.every(y => valid(y)) && next(x) === x; return x;'))).toEqual([]);
  expect(messages(f('assert forall(0, 1, (i: number) => valid(i)) && next(x) === x; return x;'))).toEqual([]);
  expect(messages(f('return (xs.every(y => y > 0) ? 1 : 0) + next(x);'))).toEqual([]);
  expect(messages(f('return x;', 'requires xs.every(y => valid(y)) && next(x) === x;'))).toEqual([call]);
  // The outer callback is still a callback after the inner one, and its locals are still in scope.
  expect(messages(f('return xs.every(y => xs.every(z => z > 0) && next(y) > 0) ? 1 : 0;'))).toEqual([callback]);
  expect(
    messages(
      f(
        'return xs.every(y => { const z = y; return xs.every(w => { const v = w; return v > z; }) && z > 0; }) ? 1 : 0;',
      ),
    ),
  ).toEqual([]);
});

test('admits an array, a record and a lemma call only where its value can be used', () => {
  expect(messages(f('const ys = copy(xs); const p = pair(x); trivial(x); return ys.length + p.a;'))).toEqual([]);
  expect(messages(f('return next(copy(xs));'))).toEqual([array]);
  expect(messages(f('const ys = xs.map(y => copy(xs)); return x;'))).toEqual([callback]);
  expect(messages(f('const y = pair(x) === pair(x); return x;'))).toEqual(['Bind a record call directly to a const']);
  expect(messages(f('const y = trivial(x); return x;'))).toEqual(['Call a lemma only as a standalone proof statement']);
  // An array result may be bound, but an array call inside its arguments may not.
  expect(
    messages(
      f('const ys = ofNumber(copy(xs)); return x;') + 'function ofNumber(x: number): readonly number[] { return [x]; }',
    ),
  ).toEqual([array]);
});
