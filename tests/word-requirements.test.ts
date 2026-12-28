import { expect, test } from 'vitest';
import { wordRequirements } from '../packages/core/src/engine.js';
import type { Expr, Fn } from '../packages/core/src/ir.js';

const loc = { file: 'words.ts', line: 1, column: 1 };
const literal: Expr = { kind: 'literal', value: 1, loc };
const variable: Expr = { kind: 'var', name: 'x', loc };
const call = (name: string): Expr => ({ kind: 'call', name, args: [], loc });
const binary = (op: string, right: Expr): Expr => ({ kind: 'binary', op, left: variable, right, loc });
const fn = (name: string, ...requires: Expr[]): Fn => ({
  name,
  loc,
  requires,
  params: [],
  ensures: [],
  body: [],
  sort: 'number',
});

test('words propagate through diamonds and cycles but not proof-only dependencies', () => {
  const leaf = fn('leaf', binary('&', variable));
  const left = fn('left', call('leaf'));
  const right = fn('right', call('leaf'), call('top'));
  const top = fn('top', call('left'), call('right'));
  const other = fn('other', binary('&', literal));
  other.passes = [{ name: 'leaf', called: true, loc }];
  const all = [top, left, right, leaf, other];
  const { usesWords, calls, widen } = wordRequirements(all);
  expect(calls.get(other)?.has('leaf')).toBe(true);
  expect(all.map(usesWords)).toEqual([true, true, true, true, false]);
  // Review variants keep the original name but can replace its only use of words.
  expect(usesWords(fn('top', literal))).toBe(false);
  expect(usesWords(fn('other', call('right')))).toBe(true);
  widen([[leaf, fn('leaf', binary('>>>', literal))]]);
  expect(all.some(usesWords)).toBe(false);
  widen([
    [other, fn('other', binary('>>', variable))],
    [left, fn('left', call('other'))],
  ]);
  expect(all.map(usesWords)).toEqual([true, true, true, false, true]);
});

test('external specifications can require words even when the arguments do not', () => {
  const caller = fn('caller', {
    kind: 'external',
    receiver: 'x',
    args: [],
    loc,
    spec: {
      name: 'test',
      params: [],
      fields: new Set(),
      float64: false,
      sort: 'number',
      requires: [],
      ensures: [binary('===', binary('<<', literal))],
    },
  });
  expect(wordRequirements([caller]).usesWords(caller)).toBe(true);
});

test.each([10, 100, 500])('a chain of %i functions reads each body once across repeated queries', (size) => {
  let reads = 0;
  const chain = Array.from({ length: size }, (_, i): Fn => ({
    ...fn(String(i)),
    get body(): Fn['body'] {
      reads++;
      return [{ kind: 'return', loc, expr: i ? call(String(i - 1)) : literal }];
    },
  }));
  const { usesWords } = wordRequirements(chain);
  expect(chain.some(usesWords)).toBe(false);
  expect(chain.some(usesWords)).toBe(false);
  expect(reads).toBe(size);
});
