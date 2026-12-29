import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { afterAll, expect, test } from 'vitest';
import { createLoopProof, verifyWithLoopProof } from '../packages/core/src/loop-proof.js';
import { suggestAnnotations } from '../packages/core/src/suggest-annotations.js';
import { compile, verify, type Options } from '../packages/core/src/verify.js';

// `do body while (test)` lowers to `while (true) { body; if (!test) break; }`. An invariant is about the start of each
// pass, also the first one, and only a pass that another one follows has to preserve it and to make progress.
const dir = mkdtempSync(join(tmpdir(), 'verifyscript-do-loops-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
function fixture(text: string, ext = 'ts') {
  const file = join(dir, `input${++id}.${ext}`);
  writeFileSync(file, text);
  return file;
}
async function check(text: string, options: Options = { numericMode: 'safe-integer' }, ext = 'ts') {
  const { verified, diagnostics } = await verify([fixture(text, ext)], options);
  return { verified, problems: diagnostics.map((d) => `${d.line}:${d.column} ${d.message}`), diagnostics };
}
/** What the source does in Node. */
function run(text: string): Promise<Record<string, (...args: unknown[]) => unknown>> {
  const compilerOptions = { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 };
  const { outputText } = ts.transpileModule(text, { compilerOptions });
  return import('data:text/javascript,' + encodeURIComponent(outputText));
}

const varint = `/**
 * @requires Number.isInteger(value) && value >= 0 && value <= 4294967295
 * @ensures result.length > 0 && result.every(b => b >= 0 && b <= 255)
 */
export function varint(value: number): number[] {
  const bytes: number[] = [];
  /**
   * @invariant Number.isInteger(value) && value >= 0 && bytes.length + value <= 4294967295
   * @invariant bytes.every(b => b >= 0 && b <= 255)
   * @decreases value
   */
  do {
    const rest = Math.floor(value / 128);
    bytes.push((value % 128) | (rest ? 128 : 0));
    value = rest;
  } while (value);
  return bytes;
}
`;

test('a varint encoder emits at least one byte', async () => {
  expect(await check(varint)).toMatchObject({ verified: ['varint'], problems: [] });
  const { varint: encode } = await run(varint);
  expect([0, 127, 128, 4294967295].map((value) => encode!(value))).toEqual([
    [0],
    [127],
    [128, 1],
    [255, 255, 255, 255, 15],
  ]);
});

test('a continue after the update tests the new value', async () => {
  const text = varint.replace('value = rest;', 'value = rest;\n    if (rest > 5) continue;');
  expect(await check(text)).toMatchObject({ verified: ['varint'], problems: [] });
  const { varint: encode } = await run(text);
  expect([0, 128, 4294967295].map((value) => encode!(value))).toEqual([[0], [128, 1], [255, 255, 255, 255, 15]]);
});

test.each([
  ['value = Math.floor(value / 128);', 'value = value;', '7:17 Loop measure did not strictly decrease'],
  [
    'last = value',
    'if (value > 5) continue;\n    last = value',
    '9:20 Loop measure did not strictly decrease at continue',
  ],
])('every pass that another one follows makes progress: %s to %s', async (from, to, problem) => {
  const text = `/** @requires Number.isInteger(value) && 0 <= value
 * @ensures 0 <= result && result < 128 */
export function top(value: number): number {
  let last = 0;
  /** @invariant Number.isInteger(value) && 0 <= value
   * @invariant 0 <= last && last < 128
   * @decreases value */
  do {
    last = value % 128;
    value = Math.floor(value / 128);
  } while (value);
  return last;
}`;
  expect((await check(text)).problems).toEqual([]);
  const { problems, diagnostics } = await check(text.replace(from, to));
  expect(problems).toEqual([problem]);
  expect(diagnostics[0]!.counterexample).toBeDefined();
});

test.each([
  ['a byte of 256', 'bytes.push(', 'bytes.push(256 + ', '9:17 Loop invariant not preserved'],
  ['a last byte of 256', '(rest ? 128 : 0)', '(rest ? 128 : 256)', /^3:\d+ Postcondition failed/],
  ['a loop that need not push', 'bytes.push(', 'if (value) bytes.push(', '3:13 Postcondition failed'],
  [
    'a wrong invariant',
    'bytes.every(b => b >= 0 && b <= 255)\n   * @d',
    'bytes.length > 0\n   * @d',
    '9:17 Loop invariant failed on entry',
  ],
])('rejects %s', async (_, from, to, problem) => {
  expect(varint).toContain(from);
  const { verified, problems, diagnostics } = await check(varint.replace(from, to));
  expect(verified).toEqual([]);
  expect(problems).toEqual([
    typeof problem === 'string' ? expect.stringContaining(problem) : expect.stringMatching(problem),
  ]);
  expect(diagnostics[0]!.counterexample).toBeDefined();
});

const doLoop = (body: string, ensures: string) => `export function next(n: number): number {
  return n > 0 ? n - 1 : 0;
}
/** @requires n <= 1000
 * @ensures ${ensures} */
export function f(n: number): number {
  let i = 0;
  ${body}
}`;
test.each([
  [
    'runs the body before the test',
    'do { i++; } while (i < n); return i;',
    'result === (n < 1 ? 1 : n)',
    'result === n',
  ],
  ['a body without braces', 'do i++; while (i < n); return i;', 'result === (n < 1 ? 1 : n)', 'result === n'],
  ['a prefix update', 'do {} while (++i < n); return i;', 'result === (n < 1 ? 1 : n)', 'result === n'],
  ['a postfix update', 'do {} while (i++ < n); return i;', 'result === (n < 0 ? 1 : n + 1)', 'result === n + 1'],
  [
    'a continue runs the update of the test',
    'let k = 0; do { if (i === 2) continue; k = 1; } while (++i < n); return i + k;',
    'result === (n < 1 ? 1 : n) + 1',
    'result === n + 1',
    'i === 0 || (k === 1 && i < n)',
  ],
  [
    'a break skips the update of the test',
    'do { if (i === 2) break; } while (++i < n); return i;',
    'result === (n < 1 ? 1 : n < 2 ? n : 2)',
    'result === (n < 1 ? 1 : n < 3 ? n : 3)',
    'i === 0 || (i <= 2 && i < n)',
  ],
  [
    'an early return',
    'do { if (i === 4) return -1; i++; } while (i < n); return i;',
    'result === (n > 4 ? -1 : n < 1 ? 1 : n)',
    'result >= 0',
    'i === 0 || (i <= 4 && i < n)',
  ],
  [
    'a continue in a switch and in a try',
    `do {
    try {
      i++;
      switch (i) { case 1: continue; case 2: break; default: if (n < 5) return 5; }
    } finally { if (i > 3) return -i; }
  } while (i < n);
  return i;`,
    'result <= 5',
    'result !== -4',
  ],
  [
    'a local of the body with the name of one outside',
    'do { const n = 5; i += n - 4; } while (i < n); return i;',
    'result === (n < 1 ? 1 : n)',
    'result === 5',
  ],
  ['a call in the test', 'do { i++; } while (i < next(n)); return i;', 'result >= 1', 'result === 1', 'i >= 0'],
  [
    'a local that the body gives its first value',
    'let x: number; do { x = i; i++; } while (i < n); return x;',
    'result === (n < 1 ? 0 : n - 1)',
    'result + 1 === n',
  ],
])('verifies %s, and not a false claim', async (_, body, claim, wrong, invariant?: string) => {
  const clauses = `/** @invariant 0 <= i && (${invariant})\n   * @decreases 1000 - i */\n  do {`;
  const annotated = invariant ? body.replace('do {', '\n  ' + clauses) : body;
  const text = doLoop(annotated, claim);
  expect((await check(text)).problems).toEqual([]);
  const { f } = await run(text);
  const holds = (ensures: string) => {
    const test = new Function('n', 'result', `return ${ensures}`);
    return [-3, 0, 1, 2, 7, 1000].every((n) => test(n, f!(n)));
  };
  expect(holds(claim)).toBe(true);
  expect(holds(wrong)).toBe(false);
  const failure = await check(doLoop(annotated, wrong));
  expect(failure.verified).toEqual(['next']);
  expect(failure.problems).toEqual([expect.stringMatching(/^5:\d+ Postcondition failed/)]);
});

test('nested do loops keep their jumps apart', async () => {
  const text = `/** @ensures result === 6 */
export function f(): number {
  let i = 0;
  let t = 0;
  /** @invariant t === 2 * i && 0 <= i && i < 3
   * @decreases 3 - i */
  do {
    let j = 0;
    /** @invariant 0 <= j && j < 2 && t === 2 * i + j && 0 <= i && i < 3
     * @decreases 2 - j */
    do { t++; if (j === 1) break; } while (++j < 9);
    i++;
  } while (i < 3);
  return t;
}`;
  expect((await check(text)).problems).toEqual([]);
  const { f } = await run(text);
  expect(f!()).toBe(6);
  expect((await check(text.replace('result === 6', 'result === 7'))).problems).toEqual(['1:14 Postcondition failed']);
});

test('the measure counts only where another pass starts', async () => {
  // The last pass raises the measure, and before the first one it is negative.
  const text = (last: string) => `/** @ensures true */
export function f(n: number): number {
  let m = -1;
  let again = true;
  /** @invariant m === -1 || (0 < m && m <= 1000)
   * @decreases m === -1 ? ${last} : m */
  do {
    if (m === -1) m = 1000;
    m--;
    again = m > 0;
    if (!again) m = 5000;
  } while (again);
  return m;
}`;
  expect((await check(text('1000'))).problems).toEqual([]);
  expect((await check(text('999'))).problems).toEqual(['6:17 Loop measure did not strictly decrease']);
  const negative = `/** @ensures true */
export function f(n: number): number {
  let i = 0;
  /** @invariant i <= 0
   * @decreases i */
  do { i--; } while (i !== n);
  return i;
}`;
  expect((await check(negative)).problems[0]).toMatch(/^5:17 (Loop measure may be negative|Unsafe)|^6:8 Unsafe/);
});

test('a loop that can run forever is rejected', async () => {
  for (const body of ['do {} while (true);', 'do { i = 1; } while (i > 0);']) {
    const text = doLoop(`/** @invariant i >= 0\n   * @decreases i */\n  ${body} return i;`, 'false');
    const { verified, problems } = await check(text);
    expect(verified).toEqual(['next']);
    expect(problems).toEqual([expect.stringContaining('Loop measure did not strictly decrease')]);
  }
});

test('a catch sees a throw of the test after the body', async () => {
  const text = (claim: string) => `export function next(n: number): number { return n > 0 ? n - 1 : 0; }
/** @ensures ${claim} */
export function f(n: number): number {
  let i = 0;
  try {
    i = 1;
    /** @invariant 1 <= i && i <= 2
     * @decreases 2 - i */
    do { i = 2; } while (next(n) < 0);
  } catch { return i; }
  return 2;
}`;
  expect((await check(text('result === 1 || result === 2'))).problems).toEqual([]);
  expect((await check(text('result === 1'))).problems).toEqual(['2:14 Postcondition failed']);
});

test('works for binary64 counters, class methods and .vts files', async () => {
  const float = `/** @requires n <= 1000000
 * @ensures result >= n && result >= 1 */
export function f(n: number): number {
  let i = 0;
  do { i++; } while (i < n);
  return i;
}`;
  expect((await check(float, {})).problems).toEqual([]);
  const unbounded = await check(float.replace('n <= 1000000', 'n >= 0'), {});
  expect(unbounded.problems).toEqual([expect.stringContaining('Unsafe integer arithmetic')]);
  const method = `export class Counter {
  n = 0;
  /** @ensures this.n === TOTAL */
  run() {
    let i = 0;
    /** @invariant 0 <= i && i < 3 && this.n === this.n
     * @decreases 3 - i */
    do { i++; this.n = i; } while (i < 3);
  }
}`;
  expect((await check(method.replace('TOTAL', '3'))).problems).toEqual([]);
  expect((await check(method.replace('TOTAL', '2'))).problems).toEqual(['3:16 Postcondition failed']);
  const native = `function f(n: bigint): bigint
  requires n > 0n;
  ensures result === n;
{
  let i = 0n;
  do
    invariant 0n <= i && i < n;
    decreases n - i;
  {
    i = i + 1n;
  } while (i < n);
  return i;
}`;
  expect((await check(native, {}, 'vts')).problems).toEqual([]);
  expect((await check(native.replace('i < n;', 'i <= 0n;'), {}, 'vts')).problems).toEqual([
    '7:15 Loop invariant not preserved',
  ]);
});

test('a build erases the clauses and keeps the loop', async () => {
  const file = fixture(
    `export function f(n: bigint): bigint
  requires n > 0n;
  ensures result === n;
{
  let i = 0n;
  do
    invariant 0n <= i && i < n;
    decreases n - i;
  {
    i = i + 1n;
  } while (i < n);
  return i;
}`,
    'vts',
  );
  const { outputs, diagnostics } = await compile([file]);
  expect(diagnostics).toEqual([]);
  const { javascript } = outputs[0]!;
  expect(javascript).toMatch(/do \{\s*i = i \+ 1n;\s*\} while \(i < n\);/);
  const { f } = await import('data:text/javascript,' + encodeURIComponent(javascript));
  expect(f(3n)).toBe(3n);
});

test('loop proofs and suggestions find a do loop', async () => {
  const file = fixture(`import type { int } from '@verifyscript/core';
/** @requires n >= 1
 * @ensures result === n */
export function advance(n: int): int {
  let i: int = 0;
  do { i++; } while (i < n);
  return i;
}
`);
  const proof = file + '.json';
  const plan = await createLoopProof(file, proof);
  Object.assign(plan.loops[0]!, { invariants: ['0 <= i && i < n'], decreases: 'n - i' });
  writeFileSync(proof, JSON.stringify(plan));
  expect(await verifyWithLoopProof(file, proof)).toMatchObject({ verified: ['advance'], diagnostics: [] });
  const { suggestions } = await suggestAnnotations([file], { loops: true });
  expect(suggestions).toMatchObject([{ line: 6, status: 'proved' }]);
});

test.each([
  ['a label', 'outer: do { i++; } while (i < n); return i;', 'Labels are unsupported'],
  ['an update in the middle of the test', 'do {} while (i < n && ++i < n); return i;', 'Unsupported ++ as a value'],
  ['an assignment in the test', 'do {} while ((i = i + 1) < n); return i;', 'Unsupported'],
  ['a test without a known measure', 'do { i = next(i); } while (i); return i;', 'Unsupported loop. Add'],
])('stays unsupported: %s', async (_, body, message) => {
  const { verified, problems } = await check(doLoop(body, 'true'));
  expect(verified).toEqual(['next']);
  expect(problems).toEqual([expect.stringContaining(message)]);
});
