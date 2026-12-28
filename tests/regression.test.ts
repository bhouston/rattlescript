import { methodReplay } from '../packages/core/src/method-replay.js';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test } from 'vitest';
import { verifyWithTests } from '../packages/core/src/verify.js';

function fixture() {
  const dir = mkdtempSync('regression-');
  return {
    source: join(dir, 'price #50%.js'),
    output: join(dir, 'price.test.mjs'),
    [Symbol.dispose]() {
      rmSync(dir, { recursive: true });
    },
  };
}

const broken = `/**
 * @param {bigint} x
 * @param {boolean} flag
 * @param {number} count
 * @requires x === -2n && flag && count === -1
 * @ensures count !== -1 || result === (flag ? -x : x)
 */
export function price(x, flag, count) { return x; }
`;

test('generated tests exercise the original JS implementation before and after a fix', async () => {
  using files = fixture();
  writeFileSync(files.source, broken);
  const { tests, diagnostics } = await verifyWithTests([files.source], files.output);
  expect(diagnostics).toHaveLength(1);
  expect(tests).toContain('price(-2n, true, -1)');
  writeFileSync(files.output, tests!);
  const run = () => spawnSync(process.execPath, ['--test', files.output], { encoding: 'utf8' });
  const before = run();
  expect(before.status).toBe(1);
  expect(before.stdout).toContain('AssertionError');
  writeFileSync(files.source, broken.replace('return x;', 'return flag ? -x : x;'));
  expect(run().status).toBe(0);
});

test('skip non-exports, abstract inputs, native modules and unsupported predicates', async () => {
  using files = fixture();
  writeFileSync(files.source, broken.replace('export ', '') + '');
  const other = files.source + '.ts';
  writeFileSync(
    other,
    `import { ensures, forall } from '@rattlescript/core';
export function bad(x: number): number {
  ensures((y: number) => forall(0, 2, i => y > i));
  return x;
}`,
  );
  const { tests, diagnostics, generation } = await verifyWithTests(
    [files.source, other, 'examples/failing/broken.rts'],
    files.output,
  );
  expect(diagnostics.map((d) => d.message)).toEqual(Array(3).fill('Postcondition failed'));
  expect(tests).toBeUndefined();
  expect(generation.skipped).toBe(3);
  expect(generation.reasons.map((x) => x.reason)).toEqual(['not-named-export', 'abstract-model', 'native-module']);
});

test('a concrete array model replays in Node and fails the postcondition', async () => {
  using files = fixture();
  const source = `/**
 * @param {readonly number[]} a
 * @ensures result > 0
 */
export function lengthOf(a) { return a.length; }
`;
  writeFileSync(files.source, source);
  const { tests, diagnostics } = await verifyWithTests([files.source], files.output);
  expect(diagnostics[0]).toMatchObject({ counterexample: { 'a.length': '0', a: '[]' } });
  expect(diagnostics[0]?.abstract).toBeUndefined();
  expect(tests).toContain('lengthOf([])');
  writeFileSync(files.output, tests!);
  const run = () => spawnSync(process.execPath, ['--test', files.output], { encoding: 'utf8' });
  expect(run().stdout).toContain('AssertionError');
  writeFileSync(files.source, source.replace('a.length;', 'a.length + 1;'));
  expect(run().status).toBe(0);
});

test('CLI emits a TypeScript replay, keeps the JSON report and refuses to overwrite', () => {
  using files = fixture();
  const run = () =>
    spawnSync(
      process.execPath,
      [
        '--import',
        'tsx',
        'packages/cli/src/cli.ts',
        'check',
        '--json',
        '--gen-tests',
        files.output,
        'examples/failing/clamp.ts',
      ],
      { encoding: 'utf8' },
    );
  const before = run();
  expect(before.status).toBe(1);
  expect(JSON.parse(before.stdout).generation).toEqual({ generated: 1, skipped: 0, reasons: [] });
  expect(readFileSync(files.output, 'utf8')).toContain('brokenClamp');
  writeFileSync(files.output, 'existing');
  expect(run().status).toBe(2);
  expect(readFileSync(files.output, 'utf8')).toBe('existing');
});

test('counts generated and skipped cases for a mixed input', async () => {
  using files = fixture();
  writeFileSync(files.source, broken + broken.replace('export function price', 'function privatePrice'));
  const result = await verifyWithTests([files.source], files.output);
  expect(result.generation).toEqual({
    generated: 1,
    skipped: 1,
    reasons: [{ diagnostic: 1, reason: 'not-named-export' }],
  });
});

const swap = `export class Point {
  constructor() { throw new Error('should not construct'); }
  /** @param {Point} p
   * @ensures xSet: Object.is(this.x, old(p.y))
   * @ensures ySet: Object.is(this.y, old(p.x))
   */
  swapFrom(p) { this.x = p.y; this.y = p.x; return this; }
}`;
const options = { isolated: true, numericMode: 'float64' } as const;

test('replays an in-place swap against the original export and a repaired method', async () => {
  using files = fixture();
  writeFileSync(files.source, 'throw new Error("module loaded");\n' + swap);
  const report = await verifyWithTests([files.source], files.output, options);
  expect(report.generation.generated).toBe(1);
  expect(report.tests).toContain('.call(object0, object0)');
  writeFileSync(files.output, report.tests!);
  writeFileSync(files.source, swap);
  const run = () => spawnSync(process.execPath, ['--test', files.output], { encoding: 'utf8' });
  const before = run();
  expect(before.status).toBe(1);
  expect(before.stdout).toContain('AssertionError');
  writeFileSync(files.source, swap.replace('this.x = p.y; this.y = p.x;', 'const x = p.x; this.x = p.y; this.y = x;'));
  expect(run().status).toBe(0);
});

test.each([
  ['this === a && a === b', 'object0, object0, object0'],
  ['this !== a && a === b', 'object0, object1, object1'],
  ['this !== a && this !== b && a !== b', 'object0, object1, object2'],
])('respects identity constraints even for equal fields: %s', async (requires, args) => {
  using files = fixture();
  writeFileSync(
    files.source,
    `export class Point {
    x = 0;
    /** @param {Point} a
     * @param {Point} b
     * @requires ${requires}
     * @requires this.x === 1 && a.x === 1 && b.x === 1
     * @ensures this.x === old(a.x)
     */
    bad(a,b) { this.x = 2; return this; }
  }`,
  );
  const report = await verifyWithTests([files.source], files.output, options);
  expect(report.tests).toContain('.call(' + args + ')');
});

test('a postcondition without a counterexample keeps its wording and position but has no test', async () => {
  using files = fixture();
  writeFileSync(
    files.source,
    `export class Point {
  /** @param {number} v
   * @requires 0 <= v && v <= 9
   * @ensures xSet: this.x * this.x >= this.x
   */
  set(v) { this.x = v; return this; }
}`,
  );
  const certified = { ...options, numericMode: 'safe-integer', requireCertificates: true } as const;
  const report = await verifyWithTests([files.source], files.output, certified);
  expect(report.diagnostics).toEqual([
    {
      file: resolve(files.source),
      line: 4,
      column: 21,
      clause: 'xSet',
      message:
        'The solver rules out "Postcondition failed", but this proof has no certificate that the independent checker can check',
    },
  ]);
  expect(report.generation.reasons).toEqual([{ diagnostic: 0, reason: 'not-postcondition' }]);
});

test('skips non-exported isolated classes', async () => {
  using files = fixture();
  writeFileSync(files.source, swap.replace('export ', ''));
  const result = await verifyWithTests([files.source], files.output, options);
  expect(result.tests).toBeUndefined();
  expect(result.generation.reasons[0].reason).toBe('unsupported-isolated-method');
});

test('accepts a standalone named export with scalar method arguments', async () => {
  using files = fixture();
  writeFileSync(
    files.source,
    `class Vector2 {
    /** @param {number} x
     * @param {number} y
     * @ensures Object.is(this.y,y)
     */
    set(x,y){this.x = x; this.y = x; return this;}
  }
  export {Vector2};`,
  );
  const report = await verifyWithTests([files.source], files.output, options);
  expect(report.tests).toContain('prototype["set"].call(');
});

test('skips incomplete field sets on shared objects', () => {
  const d = {
    file: 'point.js',
    line: 5,
    column: 6,
    message: 'Postcondition failed',
    counterexample: { 'this.x': '1', 'p.x': '1', 'p.y': '2', 'alias.this.p': 'true' },
  };
  expect(methodReplay(swap, d, './point.js', 0)).toBeUndefined();
  expect(
    methodReplay(swap, { ...d, counterexample: { ...d.counterexample, 'this.y': '2' } }, './point.js', 0),
  ).toContain('.call(object0, object0)');
});

test('replays a masked isolated method postcondition', () => {
  const source = `export class Point {
  /** @ensures (this.x & 5) === 0 */
  update() { this.x = 5; }
}`;
  const d = {
    file: 'point.js',
    line: 2,
    column: 8,
    message: 'Postcondition failed',
    counterexample: { 'this.x': '1' },
  };
  using files = fixture();
  const generated = methodReplay(source, d, './price%20%2350%25.js', 0);
  expect(generated).toContain('(object0["x"] & 5)');
  writeFileSync(files.source, source);
  writeFileSync(
    files.output,
    "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\n" + generated,
  );
  const run = () => spawnSync(process.execPath, ['--test', files.output], { encoding: 'utf8' });
  expect(run().status).toBe(1);
  writeFileSync(files.source, source.replace('this.x = 5', 'this.x = 0'));
  expect(run().status).toBe(0);
});

test('a comma inside a string stays in one array cell during replay', async () => {
  using files = fixture();
  const source = `/**
 * @param {readonly string[]} xs
 * @requires xs.length === 1 && xs[0] === "a, b"
 * @ensures result
 */
export function check(xs) { return false; }`;
  writeFileSync(files.source, source);
  const { tests, diagnostics } = await verifyWithTests([files.source], files.output);
  expect(diagnostics[0]?.counterexample?.xs).toBe('["a, b"]');
  expect(tests).toContain('subject0(["a, b"])');
  writeFileSync(files.output, tests!);
  const run = () => spawnSync(process.execPath, ['--test', files.output], { encoding: 'utf8' });
  expect(run().stdout).toContain('AssertionError');
  writeFileSync(files.source, source.replace('return false;', 'return xs.length === 1 && xs[0] === "a, b";'));
  expect(run().status).toBe(0);
});
