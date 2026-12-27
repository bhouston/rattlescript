import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'rattlescript-houdini-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
function fixture(body: string) {
  const file = join(dir, 'case' + ++id + '.ts');
  writeFileSync(file, "import { requires, ensures, forall, exists, type int } from '@rattlescript/core';\n" + body);
  return file;
}

// No loop below has an invariant or decreases clause.
test.each([
  [
    'sum',
    `export function sum(xs: readonly number[]): number {
      requires(xs.length <= 1000);
      requires(forall(0, xs.length, (j) => 0 <= xs[j] && xs[j] <= 100));
      ensures((r: number) => 0 <= r);
      let s = 0;
      for (let i = 0; i < xs.length; i++) {
        s += xs[i];
      }
      return s;
    }`,
  ],
  [
    'count',
    `export function count(xs: readonly number[], t: number): number {
      ensures((r: number) => 0 <= r && r <= xs.length);
      let c = 0;
      for (const x of xs) {
        if (x === t) c++;
      }
      return c;
    }`,
  ],
  [
    'max',
    `export function max(xs: readonly number[]): number {
      requires(xs.length > 0);
      ensures((r: number) => forall(0, xs.length, (j) => xs[j] <= r));
      ensures((r: number) => exists(0, xs.length, (j) => xs[j] === r));
      let m = xs[0];
      let i = 1;
      while (i < xs.length) {
        if (xs[i] > m) m = xs[i];
        i = i + 1;
      }
      return m;
    }`,
  ],
  [
    'allPositive',
    `export function allPositive(xs: readonly number[]): boolean {
      ensures((r: boolean) => r === forall(0, xs.length, (j) => xs[j] > 0));
      let ok = true;
      for (let i = 0; i < xs.length; i++) {
        if (!(xs[i] > 0)) {
          ok = false;
          break;
        }
      }
      return ok;
    }`,
  ],
  [
    'everyPositive',
    `export function everyPositive(xs: readonly number[]): boolean {
      ensures((r: boolean) => r === xs.every((x) => x > 0));
      for (let i = 0; i < xs.length; i++) {
        if (xs[i] <= 0) return false;
      }
      return true;
    }`,
  ],
  [
    'findFirst',
    `export function findFirst(xs: readonly number[], t: number): number {
      ensures((r: number) => r === -1 || (0 <= r && r < xs.length && xs[r] === t));
      ensures((r: number) => forall(0, r === -1 ? xs.length : r, (j) => xs[j] !== t));
      let found = -1;
      for (let i = 0; i < xs.length; i++) {
        if (xs[i] === t) {
          found = i;
          break;
        }
      }
      return found;
    }`,
  ],
])('infers the invariants of %s', async (name, body) => {
  const report = await verify([fixture(body)], { numericMode: 'safe-integer' });
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toEqual([name]);
});

test('infers a prefix bound when every compares elements to the scan result', async () => {
  const source = `export function maxOf(xs: readonly int[]): int {
    requires(xs.length > 0);
    ensures((result: int) => xs.every((x) => x <= result));
    let m = xs[0];
    for (const x of xs) {
      if (x > m) { m = x; }
    }
    return m;
  }`;
  const report = await verify([fixture(source)]);
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toEqual(['maxOf']);

  const broken = await verify([fixture(source.replace('x > m', 'x < m'))]);
  expect(broken.verified).toEqual([]);
  expect(broken.diagnostics[0]?.message).toMatch(/Postcondition failed/);
});

// Each loop offers a tempting candidate that holds on entry but is not
// inductive. Trusting it would prove the false postcondition.
test.each([
  [
    `export function doubled(xs: readonly number[]): number { requires(xs.length <= 10);
      ensures((r: number) => r <= xs.length);
      let s = 0;
      for (let i = 0; i < xs.length; i++) {
        s += 2;
      }
      return s;
    }`,
    { 'xs.length': expect.any(String) },
  ],
  [
    `export function allPositive(xs: readonly number[]): boolean {
      ensures((r: boolean) => r === forall(0, xs.length, (j) => xs[j] > 0));
      let ok = true;
      for (let i = 0; i < xs.length; i++) {
        if (xs[i] < 0) {
          ok = false;
          break;
        }
      }
      return ok;
    }`,
    { 'xs.length': expect.any(String) },
  ],
])('rejects a postcondition that only an unchecked candidate would prove', async (body, counterexample) => {
  const report = await verify([fixture(body)], { numericMode: 'safe-integer' });
  expect(report.verified).toEqual([]);
  expect(report.diagnostics).toEqual([
    expect.objectContaining({
      line: 3,
      message: 'Postcondition failed. No inferred invariant proves it. Write an invariant for the loop at line 5',
      counterexample: expect.objectContaining(counterexample),
    }),
  ]);
});

test('keeps inference within budget on a loop with many accumulators', async () => {
  const names = Array.from({ length: 10 }, (_, k) => 'a' + k);
  const file = fixture(`export function many(xs: readonly number[]): number {
    requires(xs.length <= 1000);
    requires(forall(0, xs.length, (j) => 0 <= xs[j] && xs[j] <= 7));
    ensures((r: number) => 0 <= r && r <= 7 * xs.length);
    ${names.map((n) => `let ${n} = 0;`).join(' ')}
    for (let i = 0; i < xs.length; i++) {
      ${names.map((n) => `${n} += xs[i];`).join(' ')}
    }
    return a0;
  }`);
  let queries = 0;
  const start = performance.now();
  const report = await verify([file], { numericMode: 'safe-integer', onQuery: () => queries++ });
  // At most 24 candidates per loop, guessed one template at a time across
  // the locals, and at most 8 rounds per function.
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toEqual(['many']);
  expect(queries).toBeLessThan(1000);
  expect(performance.now() - start).toBeLessThan(60_000);
});

test('infers the negated prefix fact behind an early return', async () => {
  const report = await verify(
    [
      fixture(`export function hasFixedPoint(xs: readonly number[]): boolean {
      ensures((r: boolean) => r === xs.some((x, k) => x === k));
      for (let i = 0; i < xs.length; i++) {
        if (xs[i] === i) return true;
      }
      return false;
    }`),
    ],
    { numericMode: 'safe-integer' },
  );
  expect(report.diagnostics).toEqual([]);
});

test('guesses nothing when the contract describes a different array', async () => {
  const report = await verify(
    [
      fixture(`export function below(xs: readonly number[], ys: readonly number[]): boolean {
      requires(xs.length === ys.length);
      ensures((r: boolean) => r === forall(0, xs.length, (j) => xs[j] < ys[j]));
      ensures((r: boolean) => r === xs.every((x, k) => x < ys[k]));
      for (let i = 0; i < ys.length; i++) {
        if (!(xs[i] < ys[i])) return false;
      }
      return true;
    }`),
    ],
    { numericMode: 'safe-integer' },
  );
  expect(report.diagnostics).toEqual([expect.objectContaining({ line: 4, message: 'Postcondition failed' })]);
});

test('certifies only the candidates that survive pruning', async () => {
  const file = fixture(`export function count(n: bigint): bigint {
    requires(0n <= n);
    ensures((r: bigint) => 0n <= r);
    let c = 0n;
    for (let i = 0n; i < n; i++) {
      if (i > 3n) c = c + 1n;
    }
    return c;
  }`);
  const report = await verify([file], { numericMode: 'safe-integer', requireCertificates: true });
  expect(report.diagnostics).toEqual([]);
});

test('keeps guessed quantifiers within their own budget', async () => {
  const claims = Array.from({ length: 30 }, (_, k) => `forall(0, xs.length, (j) => xs[j] !== ${k + 1})`);
  const report = await verify(
    [
      fixture(`export function none(xs: readonly number[]): boolean {
      requires(${claims.join(' && ')});
      ensures((r: boolean) => r === (${claims.join(' && ')}));
      for (let i = 0; i < xs.length; i++) {}
      return true;
    }`),
    ],
    { numericMode: 'safe-integer' },
  );
  expect(report.diagnostics).toEqual([]);
});

test('gives up on the remaining guesses after eight rounds', async () => {
  // Each round refutes only the next bound in the chain a0 = a1, ..., a9 += 2.
  const names = Array.from({ length: 10 }, (_, k) => 'a' + k);
  const report = await verify([
    fixture(`export function chain(): bigint {
      ${names.map((n) => `let ${n} = 0n;`).join(' ')}
      for (let i = 0n; i < 20n; i++) {
        ${names
          .slice(0, -1)
          .map((n, k) => `${n} = ${names[k + 1]};`)
          .join(' ')} a9 = a9 + 2n;
      }
      return a0;
    }`),
  ]);
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toEqual(['chain']);
});

test('infers the prefix specification of the first-match example', async () => {
  const source = readFileSync('examples/native/first.rts', 'utf8').replace(/ +(invariant|decreases) .*;\n/g, '');
  expect(source).not.toMatch(/invariant|decreases/);
  const file = join(dir, 'first.rts');
  writeFileSync(file, source);
  const report = await verify([file]);
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toEqual(['allZero', 'firstNonzero']);
});

test('infers uint32 accumulator bounds and rejects a write outside them', async () => {
  const hash = `export function hash(s: string): int {
    ensures((result: int) => result >= 0);
    let h = 0;
    for (let i = 0; i < s.length; i++) { h = (h * 31 + s.charCodeAt(i)) >>> 0; }
    return h;
  }`;
  const report = await verify([fixture(hash)], { numericMode: 'mixed' });
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toEqual(['hash']);
  const bad = hash.replace(
    'h = (h * 31 + s.charCodeAt(i)) >>> 0;',
    'h = (h * 31 + s.charCodeAt(i)) >>> 0; if (i === 0) h = 5000000000;',
  );
  const rejected = await verify([fixture(bad)], { numericMode: 'safe-integer' });
  expect(rejected.verified).not.toContain('hash');
});

test.each([
  ['remainder', 'h = (h * 100000000 + 1) % 101;', 'h = 1000000000;'],
  ['upper clamp', 'h = Math.min(h * 100000000 + 1, 100);', 'h = 1000000000;'],
  ['lower clamp', 'h = Math.max(h * 100000000 - 1, 0);', 'h = -1000000000;'],
])(
  'infers %s bounds and drops candidates invalidated by another write',
  async (_name, update, invalid) => {
    const source = `export function bounded(s: string): int {
    ${_name === 'lower clamp' ? 'ensures((r: int) => r <= 0);' : ''}
    let h = 0;
    for (let i = 0; i < s.length; i++) { ${update} }
    return h;
  }`;
    const report = await verify([fixture(source)], { numericMode: 'mixed' });
    expect(report.diagnostics).toEqual([]);
    expect(report.verified).toEqual(['bounded']);
    const bad = await verify([fixture(source.replace(update, `${update} if (i === 0) ${invalid}`))], {
      numericMode: 'mixed',
    });
    expect(bad.verified).toEqual([]);
    expect(bad.diagnostics.map((d) => d.message).join(' ')).toContain('Unsafe integer arithmetic');
  },
  30000,
);
