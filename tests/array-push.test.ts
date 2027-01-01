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
    [
      'export function g(): readonly int[] { const r = [1]; r.push(2); r[0]++; return r; }',
      'Only r[i] = e or an arithmetic compound assignment',
    ],
    ['export function g(): readonly int[] { const r = [1]; r[r.length] += 1; return r; }', 'Array index out of bounds'],
    [
      'export function g(): readonly int[] { let r = [1]; r.push(2); r = [3]; return r; }',
      'A mutable local array cannot be reassigned',
    ],
    ['export function g(): readonly int[] { const r = [1]; r.push(...[2]); return r; }', 'Spread arguments'],
    [
      'export function g(): readonly int[] { const r = [1]; r.unshift(2); return r; }',
      'Unsupported array method unshift',
    ],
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

const flat = (body: string, ensures: string, requires = 'true', params = 'xs: readonly number[]', sort = 'number') =>
  `import type { int } from '@verifyscript/core';
/** @requires ${requires}
 * @ensures ${ensures} */
export function f(${params}): ${sort}[] { return ${body}; }`;
const positive = 'xs.flatMap((x, i) => (x > 0 ? [i] : []))';
const one = 'xs.length === 2 && xs[0] > 0 && !(xs[1] > 0)';

test.each<[body: string, ensures: string, requires?: string]>([
  [positive, 'result.every((i) => 0 <= i && i < xs.length && xs[i] > 0) && result.length <= xs.length'],
  [positive, 'result.length === 1 && result[0] === 0', one],
  [positive, 'result.length === 0', 'xs.length === 0'],
  ['xs.flatMap((x, i) => (x > 0 ? [x, i] : []))', 'result.length === 2 && result[0] === xs[0] && result[1] === 0', one],
  ['xs.flatMap((x) => (x > 5 ? [] : x > 0 ? [x] : x < -2 ? [1] : []))', 'result.every((x) => 0 < x && x <= 5)'],
  ['xs.flatMap((x, i) => (x > 5 ? [x, i] : [i, x]))', 'result.length === 2 * xs.length', 'xs.length < 1000'],
])('flatMap leaves out elements: %s ensures %s', async (body, ensures, requires) => {
  expect(await check(flat(body, ensures, requires), 'ts')).toEqual({ verified: ['f'], diagnostics: [] });
  expect(await messages(flat(body, `!(${ensures})`, requires), 'ts')).toEqual(['Postcondition failed']);
});

test.each([
  ['xs.map((x, i) => i)', 'result.every((i) => i < xs.length)', 'result.every((i) => i < xs.length - 1)'],
  [
    'xs.map((x, i) => (x > 0 ? i : 1))',
    'result.every((x, i) => x === i || x === 1)',
    'result.every((x, i) => x === i)',
  ],
  ['is.map((x) => x)', 'result.every((x, i) => x === is[i])', 'result.every((x) => !Object.is(x, -0))'],
])('an integer in the array %s of numbers stays one', async (body, right, wrong) => {
  const given = 'xs: readonly number[], is: readonly int[]';
  expect(await check(flat(body, right, 'true', given), 'ts')).toEqual({ verified: ['f'], diagnostics: [] });
  expect(await messages(flat(body, wrong, 'true', given), 'ts')).toEqual(['Postcondition failed']);
});

test('flatMap checks each literal only where the callback returns it', async () => {
  const pick = 'xs.flatMap((i) => (0 <= i && i < ys.length ? [ys[i]!] : []))';
  const given = 'xs: readonly int[], ys: readonly string[]';
  const picked = await check(flat(pick, 'result.length <= xs.length', 'true', given, 'string'), 'ts');
  expect(picked).toEqual({ verified: ['f'], diagnostics: [] });
  const nullable = flat(
    'ss.flatMap((s) => (s !== null ? [s] : []))',
    'true',
    'true',
    'ss: readonly (string | null)[]',
    'string',
  );
  expect(await check(nullable, 'ts')).toEqual({ verified: ['f'], diagnostics: [] });
  for (const wrong of [
    'xs.flatMap((i) => (i < ys.length ? [ys[i]!] : []))',
    "xs.flatMap((i) => (0 <= i && i < ys.length ? ['a'] : [ys[i]!]))",
  ])
    expect(await messages(flat(wrong, 'true', 'true', given, 'string'), 'ts'), wrong).toEqual([
      'Array index out of bounds',
    ]);
});

test.each([
  [positive, 'result.length === xs.length', 'Postcondition failed'],
  [positive, 'result.every((x, i) => x === i)', 'Postcondition failed'],
  ['xs.flatMap((x) => (x <= 0 ? [] : [x]))', 'result.every((x) => x > 0)', 'Postcondition failed'],
  ['xs.flatMap((x) => (x > 5 ? [x, 0] : []))', 'result.every((x) => x !== 0)', 'Postcondition failed'],
  ['xs.flatMap((x) => (x > 5 ? [x] : [x, x]))', 'true', 'flatMap needs'],
  ['xs.flatMap((x) => (x > 5 ? [...xs] : []))', 'true', 'flatMap needs'],
  ['xs.flatMap((x) => (x > 5 ? [] : []))', 'true', 'flatMap needs'],
  ['xs.flatMap((x) => (x > 5 ? [x, , 1] : []))', 'true', 'TS2322'],
])('flatMap refuses %s with %s', async (body, ensures, message) => {
  const report = await check(flat(body, ensures), 'ts');
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.map((d) => d.message).join()).toContain(message);
});

const chosen = 'xs: readonly number[], ys: readonly number[], is: readonly int[], c: boolean';
test.each([
  [
    '[...xs, ...(c ? xs : [])]',
    'result.length === (c ? 2 : 1) * xs.length && xs.every((x, i) => Object.is(result[i], x))',
  ],
  ['[...(c ? xs : ys), 7]', 'result.length === (c ? xs.length : ys.length) + 1 && result[result.length - 1] === 7'],
  [
    '[1, ...(c ? [2, 3] : [4]), 5]',
    'c ? result.length === 5 - 1 && result[2] === 3 : result.length === 3 && result[1] === 4',
  ],
  ['[1, ...(c ? [] : [])]', 'result.length === 1'],
  ['[...is, ...(c ? ys : [])]', 'result.length === is.length + (c ? ys.length : 0)'],
  ['[...(c ? is : ys)]', 'result.length === (c ? is.length : ys.length)'],
  ['[...(xs.length > 0 ? [xs[0]!] : [])]', 'result.length <= 1'],
])('a spread chooses an array: %s', async (body, ensures) => {
  expect(await check(flat(body, ensures, 'true', chosen), 'ts')).toEqual({ verified: ['f'], diagnostics: [] });
  expect(await messages(flat(body, `!(${ensures})`, 'true', chosen), 'ts')).toEqual(['Postcondition failed']);
});

test('a spread checks only the array that it chooses', async () => {
  for (const [body, ensures, message] of [
    ['[...xs, ...(c ? xs : [])]', 'result.length === 2 * xs.length', 'Postcondition failed'],
    ['[...(c ? xs : [])]', 'result === xs', 'Postcondition failed'],
    ['[...(c ? [xs[0]!] : [])]', 'true', 'Array index out of bounds'],
    ['[...(c ? [1, , 2] : [])]', 'true', 'TS2322'],
    ["[...xs, ...(c ? ['a'] : [])]", 'true', 'TS2322'],
  ] as const) {
    const report = await check(flat(body, ensures, 'true', chosen), 'ts');
    expect(report.verified, body).toEqual([]);
    expect(report.diagnostics.map((d) => d.message).join(), body).toContain(message);
  }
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

test('only the array that a conditional chooses runs its calls', async () => {
  const code = (array: string, n: string) => `type P = { n: number };
/** @requires p.n >= 0 && p.n < 100
 * @ensures p.n === old(p.n) + 1 && result === p.n */
export function inc(p: P): number { p.n = p.n + 1; return p.n; }
/** @requires p.n === 0
 * @ensures p.n === ${n} */
export function f(p: P, c: boolean): number { const r = [5, ...(${array})]; return r.length; }`;
  const one = 'c ? [inc(p)] : []';
  const both = 'c ? [inc(p)] : [inc(p)]';
  expect((await check(code(one, '(c ? 1 : 0)'), 'ts')).verified).toEqual(['inc', 'f']);
  expect((await check(code(both, '1'), 'ts')).verified).toEqual(['inc', 'f']);
  expect(await messages(code(one, '1'), 'ts')).toEqual(['Postcondition failed']);
  expect(await messages(code(both, '2'), 'ts')).toEqual(['Postcondition failed']);
});

test('an initially empty array infers a common scalar type from pushes on different paths', async () => {
  const source = (claim: string) => `/** @ensures target: ${claim} */
  export function lines(count: number): string {
    const src = [];
    if (count === 1) src.push('one');
    else src.push('many');
    return src.join('\\n');
  }`;
  expect(await check(source('result.length > 0'), 'ts')).toMatchObject({ verified: ['lines'], diagnostics: [] });
  expect(await check(source("result !== 'one'"), 'ts')).toMatchObject({
    verified: [],
    diagnostics: [{ clause: 'target', message: 'Postcondition failed', counterexample: { count: '1' } }],
  });
  expect(await messages(source('true').replace("'many'", '2'), 'ts')).toEqual([
    expect.stringContaining('Annotate the element type'),
  ]);
});
