import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { compile, verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-push-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

let count = 0;
function write(source: string, extension = 'vts') {
  const file = join(dir, `push${count++}.${extension}`);
  writeFileSync(file, source);
  return file;
}
const check = (source: string, extension = 'vts') => verify([write(source, extension)]);
const messages = async (source: string, extension = 'vts') =>
  (await check(source, extension)).diagnostics.map((d) => d.message);
const execute = (js: string) => import(/* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(js));

const counted = (body: string, ensures = 'ensures result.length === n;', invariants = '') => `
export function f(n: int): readonly int[]
  requires 0 <= n && n <= 1000;
  ${ensures}
{
  const r: int[] = [];
  for (let i = 0; i < n; i++)
    invariant 0 <= i && i <= n;
    invariant r.length === i;
    ${invariants}
  {
    ${body}
  }
  return r;
}`;

test('verifies the range and clampAll examples and runs them in Node', async () => {
  expect(await verify(['examples/positives.js'])).toEqual({ verified: ['positives'], diagnostics: [] });
  const report = await compile(['examples/native/build.vts']);
  expect(report.diagnostics).toEqual([]);
  expect(report.verified.toSorted()).toEqual(['clampAll', 'range']);
  const { range, clampAll } = await execute(report.outputs[0]!.javascript);
  expect(range(0)).toEqual([]);
  expect(range(5)).toEqual([0, 1, 2, 3, 4]);
  // Differential check against an independent implementation.
  let seed = 7;
  const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648) % 41;
  for (let round = 0; round < 200; round++) {
    const xs = Array.from({ length: next() % 7 }, () => next() - 20);
    const low = next() - 20;
    const high = low + (next() % 15);
    const expected = xs.map((x) => Math.min(high, Math.max(low, x)));
    expect(clampAll(xs, low, high)).toEqual(expected);
  }
}, 120_000);

test('push and index assignment verify in loops, branches and literals', async () => {
  const report = await check(`
export function evens(n: int): readonly int[]
  requires 0 <= n && n <= 1000;
  ensures result.length === 2 * n;
  ensures result.every((x, i) => x === i - i % 2);
{
  let r: int[] = [];
  let i = 0;
  while (i < n)
    invariant 0 <= i && i <= n && r.length === 2 * i;
    invariant forall(0, 2 * i, k => r[k] === k - k % 2);
    decreases n - i;
  {
    r.push(2 * i, 2 * i);
    i++;
  }
  return r;
}

export function swap(a: bigint, b: bigint): readonly bigint[]
  ensures result.length === 3 && result[0] === b && result[1] === 0n && result[2] === a;
{
  const r = [a, 0n, b];
  const t = r[0];
  r[0] = r[2];
  r[2] = t;
  return r;
}

export function positives(xs: readonly int[]): readonly int[]
  ensures result.length <= xs.length;
  ensures result.every((x) => x > 0);
{
  const r: int[] = [];
  for (const [i, x] of xs.entries())
    invariant r.length <= i;
    invariant forall(0, r.length, k => r[k] > 0);
  {
    if (x <= 0) continue;
    r.push(x);
  }
  return r;
}

spec function allSmall(a: readonly int[]): boolean {
  return a.every((x) => x < 10);
}

export function small(n: int): readonly int[]
  requires 0 <= n && n <= 1000;
  ensures result.every((x) => x < 10);
{
  const r: int[] = [];
  for (let i = 0; i < n; i++)
    invariant 0 <= i && i <= n && r.length === i && allSmall(r);
  {
    r.push(i % 10);
  }
  return r;
}

export function sum(a: bigint, b: bigint): bigint {
  const r = [a];
  r.push(b);
  return r.reduce((acc, x) => acc + x, 0n);
}

export function doubled(n: int): readonly int[]
  requires 0 <= n && n <= 1000;
  ensures result.length === n && result.every((x, i) => x === 2 * i);
{
  const r: int[] = [];
  for (let i = 0; i < n; i++)
    invariant 0 <= i && i <= n && r.length === i;
    invariant forall(0, i, k => r[k] === k);
  {
    r.push(0);
    r[i] = i;
  }
  for (let i = 0; i < n; i++)
    invariant 0 <= i && i <= n && r.length === n;
    invariant forall(0, i, k => r[k] === 2 * k) && forall(i, n, k => r[k] === k);
  {
    r[i] = r[i] * 2;
  }
  return r;
}`);
  expect(report.diagnostics).toEqual([]);
  expect(report.verified.toSorted()).toEqual(['allSmall', 'doubled', 'evens', 'positives', 'small', 'sum', 'swap']);
}, 120_000);

test('TypeScript code and binary64 arrays, including NaN and -0, can be built with push', async () => {
  const ts = await check(
    `import { ensures, invariant, requires } from '@verifyscript/core';
import type { int } from '@verifyscript/core';
export function range(n: int): readonly int[] {
  requires(0 <= n && n <= 1000);
  ensures((result: readonly int[]) => result.length === n);
  const r = [];
  for (let i = 0; i < n; i++) {
    invariant(0 <= i && i <= n);
    invariant(r.length === i);
    r.push(i);
  }
  return r;
}`,
    'ts',
  );
  expect(ts.diagnostics).toEqual([]);
  const report = await verify([
    write(`
export function copy(xs: readonly number[]): readonly number[]
  ensures result.length === xs.length;
  ensures result.every((x, i) => Object.is(x, xs[i]));
{
  const r: number[] = [];
  for (const [i, x] of xs.entries())
    invariant r.length === i;
    invariant forall(0, i, k => Object.is(r[k], xs[k]));
  {
    r.push(x);
  }
  return r;
}`),
  ]);
  expect(report.diagnostics).toEqual([]);
}, 120_000);

test('wrong push loops produce counterexamples', async () => {
  // Off by one: the loop pushes n + 1 elements.
  const offByOne = await check(`
export function f(n: int): readonly int[]
  requires 0 <= n && n <= 1000;
  ensures result.length === n;
{
  const r: int[] = [];
  for (let i = 0; i <= n; i++)
    invariant 0 <= i && i <= n + 1 && r.length === i;
    decreases n + 1 - i;
  {
    r.push(i);
  }
  return r;
}`);
  expect(offByOne.diagnostics).toMatchObject([{ message: 'Postcondition failed', counterexample: { n: '0' } }]);
  expect(await messages(counted('r.push(i);', 'ensures result.length === n + 1;'))).toEqual(['Postcondition failed']);
  // Pushing the wrong value breaks the content invariant. A quantifier-free
  // invariant keeps the counterexample search decidable.
  const step = await check(counted('r.push(i + 1);', '', 'invariant i === 0 || r[i - 1] === i - 1;'));
  expect(step.diagnostics).toMatchObject([{ message: 'Loop invariant not preserved' }]);
  // Skipping a push breaks the length invariant.
  expect(await messages(counted('if (i > 0) r.push(i);'))).toEqual(['Loop invariant not preserved']);
  // Without a content invariant nothing is known about the pushed values.
  expect(await messages(counted('r.push(i);', 'ensures result.every((x, i) => x === i);'))).toEqual([
    'Postcondition failed',
  ]);
  // Index assignment must stay within the current length.
  const store = await check(`
export function f(n: int): readonly int[]
  requires 0 <= n && n <= 3;
{
  const r = [0, 0, 0];
  r[n] = 1;
  return r;
}`);
  expect(store.diagnostics).toMatchObject([{ message: 'Array index out of bounds', counterexample: { n: '3' } }]);
  // Node confirms that writing at the length grows the array instead.
  const { f } = await execute('export function f(n) { const r = [0, 0, 0]; r[n] = 1; return r; }');
  expect(f(3)).toHaveLength(4);
  // An unbounded loop can exceed the maximum array length.
  expect(
    await messages(`
export function f(n: int): readonly int[]
  requires 0 <= n;
{
  const r: int[] = [];
  for (let i = 0; i < n; i++) {
    r.push(i);
  }
  return r;
}`),
  ).toEqual(['Array length may exceed 2^32 - 1']);
  // for...of reads the live length, so pushing to the iterated array defeats the measure.
  expect(
    await messages(`
export function f(): number {
  const r = [1];
  for (const x of r) {
    if (r.length < 10) r.push(x);
  }
  return 0;
}`),
  ).toContain('Supply an explicit loop decreases clause (Loop measure did not strictly decrease)');
  // Arithmetic on pushed values is checked as usual.
  expect(await messages(counted('r.push(i * 9007199254740991);'))).toEqual(['Unsafe integer arithmetic']);
}, 120_000);

test('mutation that could be observed through another reference is rejected', async () => {
  const cases: [string, string][] = [
    ['export function f(xs: int[]): number { xs.push(1); return 0; }', 'Array parameter xs is changed here'],
    [
      'export function f(xs: readonly int[]): number { return xs.length; }\nexport function g(): number { const r = [1]; const s = r; r.push(2); return s.length; }',
      'A mutable local array cannot be aliased',
    ],
    [
      'function id(xs: readonly int[]): readonly int[] { return xs; }\nexport function g(): number { const r = [1]; const s = id(r); r.push(2); return s.length; }',
      'A mutable local array cannot be passed to a function',
    ],
    ['export function g(): number { const r = [1]; return r.push(2); }', 'Call push only as a statement'],
    [
      'export function g(xs: readonly int[]): readonly int[] { const r = xs.length > 3 ? xs.slice() : [1]; r.push(1); return r; }',
      'Only an array literal or a copy such as xs.slice() assigned to a local can be mutated',
    ],
    ['export function g(): readonly int[] { const r = [1]; r[0] += 1; return r; }', 'Only r[i] = e is supported'],
    [
      'export function g(): readonly int[] { let r = [1]; r.push(2); r = [3]; return r; }',
      'A mutable local array cannot be reassigned',
    ],
    ['export function g(): readonly int[] { const r = [1]; r.push(...[2]); return r; }', 'Spread arguments'],
    ['export function g(): readonly int[] { const r = [1]; r.pop(); return r; }', 'Unsupported array method pop'],
    ['export function g(): int { [0].push(1); return 0; }', 'push is supported only on a local array'],
    ['export function g(): int { const r = []; r.push(1); return r.length; }', 'Annotate the element type'],
  ];
  for (const [source, message] of cases) {
    const found = await messages(source);
    expect(found.join('\n'), source).toContain(message);
  }
}, 120_000);

test('a local string array can collect nonempty names', async () => {
  const program = `
/** @ensures result.every(name => name.length > 0) */
export function params(param: string): string[] {
  const names: string[] = [];
  if (param.length > 0) names.push(param);
  return names;
}`;
  expect(await check(program, 'ts')).toEqual({ verified: ['params'], diagnostics: [] });
  expect((await messages(program.replace('if (param.length > 0) ', ''), 'ts'))[0]).toContain('Postcondition failed');
});

test('flatMap keeps literal positions in order and checks every column', async () => {
  const source = `
/** @requires xs.length < 1000
 * @ensures result.length === 2 * xs.length
 * @ensures xs.length === 0 || (Object.is(result[0], xs[0]) && result[1] === 0) */
export function pairs(xs: number[]): number[] {
  return xs.flatMap((x, i) => [x, i]);
}`;
  expect(await check(source, 'ts')).toMatchObject({ verified: ['pairs'], diagnostics: [] });
  expect((await messages(source.replace('[x, i]', '[i, x]'), 'ts'))[0]).toContain('Postcondition failed');
});

test('flatMap exposes separator-free parts and permits empty parts before filtering', async () => {
  const source = `
/** @ensures result.every(s => s.length > 0 && !s.includes('.')) */
export function parts(names: string[]): string[] {
  return names.flatMap(name => name.split('.')).filter(s => s !== '');
}`;
  expect(await check(source, 'ts')).toMatchObject({ verified: ['parts'], diagnostics: [] });
  expect((await messages(source.replace(".filter(s => s !== '')", ''), 'ts'))[0]).toContain('Postcondition failed');
  expect((await messages(source.replace("split('.')", "split('')"), 'ts'))[0]).toContain('flatMap needs');
});

test('a mutable string array tracks nulls and indexed writes', async () => {
  const source = `
/** @ensures result.length === 3 && result[0] === null && result[1] === x && result[2] === undefined */
export function write(x: string): (string | null | undefined)[] {
  const y: (string | null | undefined)[] = [x];
  y.push(y[0], undefined);
  y[0] = null;
  return y;
}`;
  expect(await check(source, 'ts')).toMatchObject({ verified: ['write'], diagnostics: [] });
  expect((await messages(source.replace('y[0] = null', 'y[0] = x'), 'ts'))[0]).toContain('Postcondition failed');
});

const js = (sort: string, requires: string, ensures: string, body: string) =>
  `/** @requires ${requires}\n * @ensures ${ensures} */
export function f(xs: readonly ${sort}[]): readonly ${sort}[] { ${body} }`;

test.each([
  ['number', 'const r = xs.slice(); r[0] = 1; return r;', 'result[0] === 1 && result.length === xs.length'],
  ['number', 'const r = [...xs]; r[0] = xs[1]; r[1] = xs[0]; return r;', 'Object.is(result[1], xs[0])'],
  ['bigint', 'let r = xs.slice(); r[0] = 1n; return r;', 'result.every((x, i) => i === 0 || x === xs[i])'],
  ['string', "const r = xs.map((x) => x + '!'); r.push('a'); return r;", "result[xs.length] === 'a'"],
])('a copy of an array of %s can change: %s', async (sort, body, ensures) => {
  const requires = 'xs.length > 1 && xs.length < 1000';
  expect(await check(js(sort, requires, ensures, body), 'ts')).toEqual({ verified: ['f'], diagnostics: [] });
  // The original does not change, and the copy is another array.
  for (const claim of [`!(${ensures})`, 'xs[0] === result[0]', 'result === xs'])
    expect(await messages(js(sort, requires, claim, body), 'ts')).toEqual(['Postcondition failed']);
});

test('a copy that changes keeps the bounds of its length', async () => {
  expect(await messages(js('number', 'true', 'true', 'const r = xs.slice(); r[0] = 1; return r;'), 'ts')).toEqual([
    'Array index out of bounds',
  ]);
  const choice = 'const r = xs.length > 3 ? xs : xs.slice(); r[0] = 1; return r;';
  expect((await check(js('number', 'xs.length > 0', 'true', choice), 'ts')).verified).toEqual([]);
});

test('another name with a wider element type is no copy', async () => {
  const code = (made: string, body: string, ensures = 'result === 1', type = 'number') =>
    `import type { int } from '@verifyscript/core';
type P = { v: int }; type Q = { v: number };
/** @ensures result.length === 2 && result[0] === 1 */
export function make(): int[] { return [1, 2]; }
/** @requires xs.length === 2 && xs[0] === 1
 * @ensures ${ensures} */
export function f(xs: readonly int[]): ${type} { const a = ${made}; ${body} }`;
  const write = 'const r: number[] = a; r[0] = 9; return a[0]!;';
  for (const [source, extension] of [
    ...['[1, 2]', 'xs.slice()', '[...xs]', 'xs.map((x) => x)', 'make()'].map((made) => [code(made, write), 'ts']),
    [code('[1, 2]', write.replace('const', 'let')), 'ts'],
    [code('[1, 2]', 'const r: number[] = a; r.push(9); return a.length;', 'result === 2'), 'ts'],
    [code('[1, 2]', 'const r: number[] = a; r[0] = 9; return a;', 'result[0] === 1', 'number[]'), 'ts'],
    [code('[1, 2]', 'const r: (number | null)[] = a; r.push(null); return a.length;', 'result === 2'), 'ts'],
    [code('[{ v: 1 }]', 'const r: (Q | null)[] = a; r.push(null); return a.length;'), 'ts'],
    [
      `/** @ensures result === 1
 * @returns {number} */
export function f() {
  const a = [1, 2];
  /** @type {number[]} */
  const r = a;
  r[0] = 9;
  return a[0];
}`,
      'js',
    ],
  ] as [string, string][]) {
    const { verified, diagnostics } = await check(source, extension);
    expect(verified, source).not.toContain('f');
    expect(diagnostics.map((d) => d.message).join(), source).toContain('Only an array literal or a copy');
  }
  const copied = code('[1, 2]', write.replace('= a;', '= a.slice();'));
  expect(await check(copied, 'ts')).toEqual({ verified: ['make', 'f'], diagnostics: [] });
  const renamed = code('[1, 2]', 'const r: number[] = a; return r;', 'result[0] === 1', 'number[]');
  expect(await check(renamed, 'ts')).toEqual({ verified: ['make', 'f'], diagnostics: [] });
});

test('a write at the end of an array that starts empty adds an element', async () => {
  const filled = (body: string, ensures = 'result.length === xs.length') =>
    js('number', 'true', ensures, `const r: number[] = []; ${body} return r;`);
  const loop = 'for (let k = 0; k < xs.length; k++) r[k] = xs[k];';
  expect(await check(filled(loop), 'ts')).toEqual({ verified: ['f'], diagnostics: [] });
  expect((await messages(filled(loop, 'result.length > xs.length'), 'ts')).join()).toContain('Postcondition failed');
  expect(await check(filled('r[0] = 1; r[0] = 2;', 'result.length === 1 && result[0] === 2'), 'ts')).toEqual({
    verified: ['f'],
    diagnostics: [],
  });
  for (const gap of ['r[1] = 1;', 'r[-1] = 1;', 'r[0] = 1; r[2] = 1;'])
    expect(await messages(filled(gap, 'true'), 'ts')).toEqual(['Array index out of bounds']);
  // An array that gets its elements from push keeps its length in a write.
  expect(await messages(filled('r.push(1); r[1] = 1;', 'true'), 'ts')).toEqual(['Array index out of bounds']);
});
