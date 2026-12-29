import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { compile, verify, verifyWithEvidence } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-inferred-loops-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function fixture(source: string, name = 'scan.rts') {
  const file = join(dir, name);
  writeFileSync(file, source);
  return file;
}

test('inferred bounds and progress leave the emitted search unchanged', async () => {
  const path = 'examples/native/scan.rts';
  const source = readFileSync(path, 'utf8');
  const explicit = await compile([path]);
  expect(explicit.diagnostics).toEqual([]);
  for (const omit of [/    invariant .*;/, /    decreases .*;/, /    (invariant|decreases) .*;/g]) {
    const result = await compile([fixture(source.replace(omit, ''))]);
    expect(result.diagnostics).toEqual([]);
    // The two builds read different files, so only the source path may differ.
    expect(result.outputs).toEqual([{ ...explicit.outputs[0]!, source: result.outputs[0]!.source }]);
    expect(explicit.outputs).toHaveLength(1);
  }
  const js = explicit.outputs[0]!.javascript;
  const { findNonzero } = await import('data:text/javascript,' + encodeURIComponent(js));
  expect(findNonzero([])).toBe(0);
  expect(findNonzero([0n, 0n])).toBe(2);
  expect(findNonzero([0n, 3n])).toBe(1);
});

test('checks the arrayMin traversal from Three.js utils with integer elements and an explicit nonempty guard', async () => {
  const report = await verify([
    fixture(
      `
    import { requires } from '@verifyscript/core';
    export function arrayMin(array: readonly number[]): number {
      requires(array.length > 0);
      let min = array[0];
      let i = 1;
      const l = array.length;
      while (i < l) {
        if (array[i] < min) min = array[i];
        i = i + 1;
      }
      return min;
    }`,
      'arrayMin.ts',
    ),
  ]);
  expect(report.verified).toEqual(['arrayMin']);
});

test.each([
  [
    '1',
    'i - 1',
    'Supply an explicit loop invariant (Loop invariant not preserved). No inferred invariant proves it. Write an invariant for the loop at line 3',
  ],
  ['0', 'i', 'Supply an explicit loop decreases clause (Loop measure did not strictly decrease)'],
])('checks %s then %s against inferred clauses', async (start, update, message) => {
  const report = await verify([
    fixture(`function f(xs: readonly number[]): number {
    let i = ${start};
    while (i < xs.length) { i = ${update}; }
    return i;
  }`),
  ]);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics).toContainEqual(
    expect.objectContaining({ line: 3, message, counterexample: expect.any(Object) }),
  );
});

test('checks explicit clauses in preference to inference', async () => {
  const report = await verify([
    fixture(`
    function f(): bigint {
      let i = -1n;
      while (i < 3n) invariant i >= -1n; { i = i + 1n; }
      return i;
    }
    function g(): bigint {
      let i = 0n;
      while (i < 3n) decreases i; { i = i + 1n; }
      return i;
    }`),
  ]);
  expect(report.verified).toEqual(['f']);
  expect(report.diagnostics[0]?.message).toBe('Loop measure did not strictly decrease');
});

test.each(['i < 5 || i === 6', 'i % 5 !== 4'])('requests explicit clauses for %s', async (guard) => {
  const report = await verify([
    fixture(`function f(): number {
    let i = 0;
    while (${guard}) { i = i + 1; }
    return i;
  }`),
  ]);
  expect(report.diagnostics[0]?.message).toMatch(/Unsupported loop/);
});

const scan = (step: number, annotation = '') =>
  fixture(`function scan(xs: readonly number[]): number {
 let i = 0;
 while (i < xs.length) ${annotation} { i = i + ${step}; }
 return i;
 }`);
test('only publishes the candidates that passed all loop obligations', async () => {
  const unit = await verifyWithEvidence([scan(1)]);
  expect(unit.evidence[0].goals.map((g) => g.violation)).toEqual(
    expect.arrayContaining([
      'Loop invariant not preserved (inferred 0 <= i && i <= xs.length)',
      'Loop measure did not strictly decrease (inferred xs.length - i)',
    ]),
  );
  // Adapt the index traversal of Box3.setFromArray, including incomplete triples.
  for (const step of [2, 3]) {
    const result = await verifyWithEvidence([scan(step)]);
    expect(result.diagnostics).toEqual([]);
    expect(result.evidence[0].goals.map((g) => g.violation).join(' ')).toContain('i % ' + step + ' === 0');
    expect(result.evidence[0].goals.map((g) => g.violation).join(' ')).not.toContain('i <= xs.length');
    const explicit = await verify([scan(step, 'invariant 0 <= i && i <= xs.length;')]);
    expect(explicit.diagnostics[0].message).toBe('Loop invariant not preserved');
  }
});

// Each scan can start past its limit, and then runs no iteration.
const starts = (doc: string, params: string, body: string) => `/**
 * @param {readonly number[]} xs
 * @param {int} from
 * @returns {int}
${doc.replace(/^/gm, ' * ')}
 */
export function scan(${params}) {
${body}
}`;
const from = 'for (let i = from; i < xs.length; i++) if (xs[i] === 0) return i;\nreturn -1;';
test.each([
  [
    'a parameter',
    starts(
      '@requires 0 <= from && from <= xs.length\n@ensures result === -1 || (from <= result && result < xs.length)',
      'xs, from',
      from,
    ),
    'from <= result',
    'from < result',
  ],
  [
    'a parameter past the end',
    starts('@requires 0 <= from\n@ensures result === -1 || from <= result', 'xs, from', from.replace('i++', 'i += 2')),
    'from <= result',
    'from < result',
  ],
  [
    '1 in a possibly empty array',
    starts('@ensures result === -1 || 1 <= result', 'xs, from', from.replace('i = from', 'i = 1')),
    '1 <= result',
    '2 <= result',
  ],
  [
    'a negative literal',
    starts('@ensures result === 5', 'xs, from', 'let i = -5;\nwhile (i < 5) i++;\nreturn i;'),
    '=== 5',
    '=== 6',
  ],
  [
    'a literal past a literal limit',
    starts('@ensures result === 7', 'xs, from', 'let i = 7;\nwhile (i < 5) i++;\nreturn i;'),
    '=== 7',
    '=== 5',
  ],
  [
    '1 with a stride',
    starts(
      '@requires xs.length % 3 === 1\n@ensures result === xs.length',
      'xs, from',
      'let i = 1;\nwhile (i < xs.length) i += 3;\nreturn i;',
    ),
    '=== 1',
    '=== 2',
  ],
  [
    'zero below a limit that can be negative',
    starts('@ensures result === (from < 0 ? 0 : from)', 'xs, from', 'let i = 0;\nwhile (i < from) i++;\nreturn i;'),
    '? 0',
    '? 1',
  ],
  [
    'a parameter, counting down',
    starts(
      '@requires from < xs.length\n@ensures result === -1 || (0 <= result && result <= from)',
      'xs, from',
      'for (let i = from; i >= 0; i--) if (xs[i] === 0) return i;\nreturn -1;',
    ),
    'result <= from',
    'result < from',
  ],
])('infers the bounds of a scan that starts at %s', async (_, source, right, wrong) => {
  expect((await verify([fixture(source, 'start.js')])).diagnostics).toEqual([]);
  expect(source).toContain(right);
  const report = await verify([fixture(source.replace(right, wrong), 'start.js')]);
  expect(report.diagnostics).toEqual([
    expect.objectContaining({
      message: expect.stringMatching(/^Postcondition failed/),
      counterexample: expect.any(Object),
    }),
  ]);
});

test('reads before a start that can be negative stay rejected', async () => {
  const source = starts('@ensures true', 'xs, from', from);
  const report = await verify([fixture(source, 'negative.js')]);
  expect(report.diagnostics[0]?.message).toMatch(/Unsafe integer arithmetic|Array index out of bounds|explicit loop/);
});

test('a loop inside another keeps the start of each', async () => {
  const source = `
    export function f(xs: readonly number[], a: int): int {
      requires(0 <= a && a <= xs.length);
      ensures((r: int) => r === -1 || a <= r);
      for (let i = a; i < xs.length; i++) {
        let j = i;
        while (j < xs.length && xs[j] === 0) j++;
        if (j > i + 2) return LAST;
        for (let k = i; k >= 0; k--) if (xs[k] === 5) return i;
      }
      return -1;
    }`;
  const head = "import { ensures, requires, type int } from '@verifyscript/core';";
  expect((await verify([fixture(head + source.replace('LAST', 'j'), 'nested.ts')])).diagnostics).toEqual([]);
  const report = await verify([fixture(head + source.replace('LAST', 'j - i'), 'nested.ts')]);
  expect(report.diagnostics[0]?.message).toMatch(/^Postcondition failed/);
});

test('a counter that a body moves back keeps its lower bound, and its start is no bound', async () => {
  const source = `import { decreases, ensures, requires, type int } from '@verifyscript/core';
    export function f(a: int, n: int): int {
      requires(0 <= a && a <= n && n < 1000);
      ensures((r: int) => 0 <= r);
      let i = a;
      let left = 10;
      while (i < n && left > 0) {
        decreases(left > 0 ? left : 0);
        left--;
        i = 0;
      }
      return i;
    }`;
  expect((await verify([fixture(source, 'back.ts')])).diagnostics).toEqual([]);
  const wrong = await verify([fixture(source.replace('0 <= r', 'a <= r'), 'back.ts')]);
  expect(wrong.diagnostics[0]?.message).toMatch(/^Postcondition failed/);
});

// The bound of a counter in a countdown is the distance from the start, also where the test updates the index.
const backward = [
  ['a.length', 'for (let i = a.length - 1; i >= 0; i--)'],
  ['a.length', 'let i = a.length;\nwhile (i--)'],
  ['n', 'for (let i = n - 1; i >= 0; i--)'],
] as const;
const steps = [
  'if (a[i] === 1) r++;',
  'if (a[i] > 0) { if (a[i] === 1) r++; }',
  'if (a[i] !== 1) { if (i > 5) r = 0; } else { r++; }',
  'if (a[i] !== 1) continue;\nr++;',
];
const counts = backward.flatMap(([size, head]) => steps.map((step) => [head, step, size] as const));
const counting = (head: string, step: string, ensures: string) => `/**
 * @param {readonly number[]} a
 * @param {int} n
 * @returns {int}
 * @requires 0 <= n && n <= a.length
 * @ensures ${ensures}
 */
export function count(a, n) {
  let r = 0;
  ${head} { ${step} }
  return r;
}`;
test.each(counts)('bounds a counter in %s { %s }', async (head, step, size) => {
  const right = counting(head, step, `0 <= result && result <= ${size}`);
  expect((await verify([fixture(right, 'count.js')])).diagnostics).toEqual([]);
  // Node reaches the bound, so a smaller one and a larger step are wrong.
  const run = async (source: string) =>
    (await import('data:text/javascript,' + encodeURIComponent(source))).count([1, 1, 1], 3);
  expect(await run(right)).toBe(3);
  const double = right.replace('r++', 'r += 2');
  expect(await run(double)).toBe(6);
  for (const wrong of [right.replace('result <= ', 'result < '), double]) {
    const report = await verify([fixture(wrong, 'count.js')]);
    expect(report.verified).toEqual([]);
    expect(report.diagnostics[0]?.message).toMatch(/^(Postcondition failed|Unsafe integer arithmetic)/);
  }
});

test('bounds a sum and a falling counter in a countdown', async () => {
  const source = `/**
 * @param {readonly int[]} xs
 * @returns {int}
 * @requires xs.length <= 1000 && xs.every((x) => 0 <= x && x <= 100)
 * @ensures 0 <= result && result <= 100 * xs.length
 */
export function sum(xs) {
  let s = 0;
  for (let i = xs.length - 1; i >= 0; i--) s += xs[i];
  return s;
}
/** @param {readonly number[]} xs @returns {int} @ensures -xs.length <= result && result <= 0 */
export function fall(xs) {
  let r = 0;
  let i = xs.length;
  while (i--) if (xs[i] === 1) r--;
  return r;
}`;
  expect((await verify([fixture(source, 'sum.js')])).diagnostics).toEqual([]);
  const wrong = source.replace('<= 100 * xs', '<= 99 * xs').replace('-xs.length <=', '-xs.length <');
  const report = await verify([fixture(wrong, 'sum.js')]);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics).toHaveLength(2);
});

test.each([
  ['xs && i < xs.length', 'i++;', 'result === xs.length'],
  ['flag && i < xs.length', 'i++;', '!flag || result === xs.length'],
  ['flag && (xs && i < xs.length) && xs[i] !== 0', 'i++;', 'result <= xs.length'],
  // The body changes neither n nor k.
  ['k < n && i < xs.length', 'i++;', 'result <= xs.length'],
  ['i < m && flag', 'm--;', 'result === 0'],
])('the bounds come from any operand of %s', async (guard, body, ensures) => {
  const source = (loop: string, post: string) =>
    fixture(
      `import type { int } from '@verifyscript/core';
/** @ensures ${post} */
export function f(xs: readonly number[], flag: boolean, k: int, n: int): number {
  let i = 0;
  let m = 9;
  while (${loop}) { ${body} }
  return i;
}`,
      'operands.ts',
    );
  expect(await verify([source(guard, ensures)])).toEqual({ verified: ['f'], diagnostics: [] });
  expect((await verify([source(guard, `!(${ensures})`)])).verified).toEqual([]);
  // One operand of `||` can be false in a pass.
  const or = await verify([source(`flag || (${guard})`, 'true')]);
  expect(or.diagnostics[0]!.message).toContain('Unsupported loop');
});

test.each(['', 'i--;', 'if (i > 3) i++;'])('a bound behind a flag does not prove that { %s } ends', async (body) => {
  const source = `export function f(xs: readonly number[], flag: boolean): number {
  let i = 0;
  while (flag && i < xs.length) { ${body} }
  return i;
}`;
  expect((await verify([fixture(source, 'endless.ts')])).verified).toEqual([]);
});

test('the index of a forall can have the name of the array that a loop fills', async () => {
  const positives = async (claim: string) =>
    (
      await verify([
        fixture(
          `import { forall } from '@verifyscript/core';
/** @ensures ${claim} */
export function positives(xs: readonly number[]): readonly number[] {
  const r: number[] = [];
  for (const x of xs) if (x > 0) r.push(x);
  return r;
}`,
          'positives.ts',
        ),
      ])
    ).verified;
  for (const name of ['k', 'r', 'x', 'result2']) {
    expect(await positives(`forall(0, result.length, (${name}) => result[${name}]! > 0)`)).toEqual(['positives']);
    expect(await positives(`forall(0, result.length, (${name}) => result[${name}]! > 1)`)).toEqual([]);
  }
}, 120_000);

test('the message names the line of the loop in the file for a method of a TypeScript class', async () => {
  const report = await verify([
    fixture(
      `interface Item { price: number }
export class T {
  n = 0;
  names: string[] = [];

  /** @ensures result >= 0 */
  sum(xs: readonly number[]): number {
    let s = 0;
    for (const x of xs) {
      s += x * x;
    }
    return s;
  }
}
`,
      'loop-line.ts',
    ),
  ]);
  expect(report.diagnostics.map((d) => d.message.replace(/.*Write/, 'Write'))).toEqual([
    'Write an invariant for the loop at line 9',
  ]);
});
