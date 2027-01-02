import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as pipeline from '../packages/core/src/pipeline.js';
import { afterAll, expect, test, vi } from 'vitest';
import { suggestContracts } from '../packages/core/src/suggest-contracts.js';
import { verify } from '../packages/core/src/verify.js';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'verifyscript-suggest-')));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let id = 0;

function save(text: string, extension = '.ts') {
  const file = join(root, ++id + extension);
  writeFileSync(file, text);
  return file;
}

const average = `export function average(total: bigint, count: bigint): bigint {
  return total / count;
}
`;

test('a failing built-in check gets a precondition that rules it out', async () => {
  const file = save(average);
  const { suggestions, unsupported } = await suggestContracts([file]);
  expect(unsupported).toEqual([]);
  expect(suggestions).toEqual([
    {
      file,
      line: 2,
      column: 10,
      name: 'average',
      kind: 'failure',
      message: 'Division by zero',
      counterexample: { total: '0', count: '0' },
      irrelevant: ['total'],
      requires: 'count !== 0n',
    },
  ]);
  // The file is as it was, and the failure is real until the author accepts the suggestion.
  expect((await verify([file])).diagnostics).toMatchObject([{ message: 'Division by zero' }]);
  const accepted = save('/** @requires ' + suggestions[0].requires + ' */\n' + average);
  expect(await verify([accepted])).toMatchObject({ verified: ['average'], diagnostics: [] });
});

test('every suggested precondition of a function together removes its failures', async () => {
  const functions = [
    'export function at(xs: readonly number[], i: number): number {\n  return xs[i];\n}\n',
    'export function first(xs: number[]): number {\n  return xs[0];\n}\n',
    'export function two(a: bigint, b: bigint, c: bigint) {\n  return a / b / c;\n}\n',
    'export const rest = (a: bigint, b: bigint) => a % (b - 1n);\n',
  ];
  const { suggestions, unsupported } = await suggestContracts([save(functions.join(''))]);
  expect(unsupported).toEqual([]);
  expect(suggestions.map(({ name, message, requires }) => [name, message, requires])).toEqual([
    ['at', 'Conversion to int requires a safe integer', 'Number.isSafeInteger(i)'],
    ['at', 'Array index out of bounds', '0 <= i && i < xs.length'],
    ['first', 'Array index out of bounds', 'xs.length > 0'],
    ['two', 'Division by zero', 'b !== 0n && c !== 0n'],
    ['rest', 'Division by zero', 'b - 1n !== 0n'],
  ]);
  const accepted = functions.map((text) => {
    const tags = suggestions.filter((s) => text.includes(' ' + s.name)).map((s) => '\n * @requires ' + s.requires);
    return '/**' + tags.join('') + '\n */\n' + text;
  });
  expect(await verify([save(accepted.join(''))])).toMatchObject({
    verified: ['at', 'first', 'two', 'rest'],
    diagnostics: [],
  });
});

test('a guard that throws states a precondition', async () => {
  const file = save(`export function root(n: number): number {
  if (n < 0) throw new RangeError('negative');
  return Math.sqrt(n);
}
export function share(total: bigint, count: bigint, limit: bigint): bigint {
  if (count <= 0n || !(total >= 0n)) {
    throw new RangeError('bad input');
  }
  if (total > limit && count > limit) throw new RangeError('too large');
  const result = total / count;
  if (result > limit) throw new RangeError('not at the start');
  return result;
}
`);
  const { suggestions } = await suggestContracts([file]);
  expect(suggestions).toMatchObject([
    { name: 'root', kind: 'guard', line: 2, column: 3, requires: 'n >= 0', note: expect.stringContaining('NaN') },
    // The guard lets NaN through to Math.sqrt, and its stricter precondition does not.
    { name: 'root', kind: 'failure', line: 3, message: 'Precondition failed calling Math.sqrt', requires: 'n >= 0' },
    { name: 'share', kind: 'guard', line: 6, requires: 'count > 0n' },
    { name: 'share', kind: 'guard', line: 6, requires: 'total >= 0n' },
    { name: 'share', kind: 'guard', line: 9, requires: '!(total > limit && count > limit)' },
  ]);
  // A comparison of bigints has no NaN, so its negation is exact.
  expect(suggestions.filter((s) => s.note)).toHaveLength(1);
});

test('a guard that the checker cannot read as a contract is left out', async () => {
  const file = save(`export function pick(xs: number[], n: number): number {
  if (xs.length % n === Math.nope(n)) throw new RangeError('bad');
  return n;
}
`);
  // Math.nope is a type error in the function already, so nothing is suggested from it.
  const { suggestions, unsupported } = await suggestContracts([file]);
  expect(suggestions).toEqual([]);
  expect(unsupported).toMatchObject([{ line: 2, message: expect.stringContaining('nope') }]);
});

test('nothing to suggest', async () => {
  const file = save(`export function add(a: number, b: number): number {
  return a + b;
}
/** @requires count !== 0n */
export function contracted(total: bigint, count: bigint): bigint {
  return total / count / total;
}
export function clamp(x: number, low: number): number {
  if (x < low) return low;
  return x;
}
`);
  // A failure in a function with a contract is for vsc check. An early return handles valid input.
  expect(await suggestContracts([file])).toEqual({ suggestions: [], unsupported: [] });
});

test('a comment in the body is no contract of the function', async () => {
  const file = save(`export function asserted(total: bigint, count: bigint): bigint {
  /** @assert total === total */
  return total / count;
}
export function looped(n: bigint, count: bigint): bigint {
  let i = 0n;
  /** @invariant 0n <= i
   * @decreases n - i */
  while (i < n) i++;
  return i / count;
}
export function folded(xs: readonly bigint[], count: bigint): bigint {
  return xs.reduce(/** @invariant sum >= 0n */ (sum, x) => (x > 0n ? sum + x : sum), 0n) / count;
}
export function broken(xs: readonly bigint[]): bigint {
  return xs.reduce(/** @invariant sum >= 1n */ (sum, x) => (x > 0n ? sum + x : sum), 0n);
}
`);
  const { suggestions, unsupported } = await suggestContracts([file]);
  expect(unsupported).toEqual([]);
  expect(suggestions.map(({ name, line, message, requires }) => [name, line, message, requires])).toEqual([
    ['asserted', 3, 'Division by zero', 'count !== 0n'],
    ['looped', 10, 'Division by zero', 'count !== 0n'],
    ['folded', 13, 'Division by zero', 'count !== 0n'],
    // A clause that fails is reported like any failure of the function.
    ['broken', 16, 'Reduce invariant failed on entry', undefined],
  ]);
});

test('unsupported code gets a message and other functions still get suggestions', async () => {
  const file = save(
    `export function keys(a: { x: number }): number {
  for (const k in a) { }
  return a.x;
}
export class Counter {
  half(n: bigint): bigint { return 1n / n; }
}
` + average,
  );
  const native = save('fn id(x: int): int { return x; }\n', '.vts');
  const { suggestions, unsupported } = await suggestContracts([file, native]);
  expect(suggestions).toMatchObject([
    { name: 'Counter.half', line: 6, requires: 'n !== 0n' },
    { name: 'average', requires: 'count !== 0n' },
  ]);
  expect(unsupported).toMatchObject([
    { file, line: 2, message: expect.stringContaining('for...in is unsupported') },
    { file: native, message: 'Contract suggestions need a JavaScript or TypeScript file' },
  ]);
  await expect(suggestContracts([])).rejects.toThrow('Provide at least one source file');
});

test('JavaScript keeps its JSDoc types', async () => {
  const text = `/**
 * @param {bigint} total
 * @param {bigint} count the divisor */
export function average(total, count) {
  return total / count;
}
`;
  const { suggestions, unsupported } = await suggestContracts([save(text, '.js')]);
  expect(unsupported).toEqual([]);
  expect(suggestions).toMatchObject([{ line: 5, column: 10, message: 'Division by zero', requires: 'count !== 0n' }]);
});

test('an operand keeps its parentheses in a precondition', async () => {
  const file = save(`export function differs(a: boolean, b: boolean, c: boolean): number {
  if ((a || b) === c) throw new RangeError('same');
  return 1;
}
export function either(xs: number[], i: number, j: number): number {
  return xs[(i || j)];
}
`);
  const { suggestions } = await suggestContracts([file]);
  // Without them, a || b !== c holds for a call with a and c true, and the guard throws for it.
  expect(suggestions.map(({ name, requires }) => [name, requires])).toEqual([
    ['differs', '(a || b) !== c'],
    ['either', 'Number.isSafeInteger(i || j)'],
    ['either', '0 <= (i || j) && (i || j) < xs.length'],
  ]);
});

test('a guard that can return before it throws states no precondition', async () => {
  const file = save(`export function lenient(n: number, quiet: boolean): number {
  if (n < 0) {
    if (quiet) return 0;
    throw new RangeError('negative');
  }
  if (n > 10) throw new RangeError('after a guard that returns');
  return n;
}
`);
  expect(await suggestContracts([file])).toEqual({ suggestions: [], unsupported: [] });
});

test('a precondition that a recursive call breaks is no fix for a failure', async () => {
  // With d !== 0n alone, sum(2n, 1n) calls sum(1n, 0n), which divides by zero.
  const file = save(`/** @decreases n */
export function sum(n: bigint, d: bigint): bigint {
  if (n < 0n) throw new RangeError('negative');
  return n === 0n ? 0n : n / d + sum(n - 1n, d - 1n);
}
`);
  const { suggestions } = await suggestContracts([file]);
  expect(suggestions.map(({ kind, message, requires }) => [kind, message, requires])).toEqual([
    ['guard', 'A guard throws unless n >= 0n', 'n >= 0n'],
    ['failure', 'Function measure may be negative', 'n >= 0n'],
    ['failure', 'Division by zero', undefined],
  ]);
});

test('suggests a domain for sqrt and warns when a caller breaks', async () => {
  const { suggestions } = await suggestContracts([
    save(`export function root(n: number): number { return Math.sqrt(n); }
export function use(n: number): number { return root(n); }`),
  ]);
  expect(suggestions).toContainEqual(
    expect.objectContaining({ name: 'root', requires: 'n >= 0', note: expect.stringContaining('line(s) 2') }),
  );
});

test('the failure kind selects the suggestion even when the diagnostic is reworded', async () => {
  const analyze = pipeline.analyze;
  const changed = vi.spyOn(pipeline, 'analyze').mockImplementation(async (...args) => {
    const result = await analyze(...args);
    for (const diagnostic of result.diagnostics) diagnostic.message = 'A divisor must be nonzero';
    return result;
  });
  try {
    const { suggestions } = await suggestContracts([save(average)]);
    expect(suggestions).toMatchObject([{ message: 'A divisor must be nonzero', requires: 'count !== 0n' }]);
  } finally {
    changed.mockRestore();
  }
});
