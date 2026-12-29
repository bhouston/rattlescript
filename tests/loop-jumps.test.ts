import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { compile, verify } from '../packages/core/src/verify.js';

// `break` leaves with the state at the jump, assuming neither the invariant nor
// the negated test. `continue` is a back edge: in a counted `for` or `for...of`
// it first runs the update, then owes the invariant and progress. Each
// counterexample below would pass if one of those rules were wrong.
const dir = mkdtempSync(join(tmpdir(), 'verifyscript-jump-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
function fixture(text: string, ext = 'ts') {
  const file = join(dir, 'input' + ++id + '.' + ext);
  writeFileSync(file, text);
  return file;
}
const prelude = "import { decreases, ensures, forall, invariant, requires } from '@verifyscript/core';\n";
async function check(body: string) {
  const report = await verify([fixture(prelude + body)], { numericMode: 'safe-integer' });
  return {
    verified: report.verified,
    diagnostics: report.diagnostics.map(({ line, column, message }) => ({ line, column, message })),
  };
}

test.each([
  [
    'a linear search breaks with an invariant that fails at the break',
    `export function f(xs: readonly number[], v: number): number {
      ensures((r: number) => (r === -1 && forall(0, xs.length, (j) => xs[j] !== v)) || (0 <= r && r < xs.length && xs[r] === v));
      let found = -1;
      for (let i = 0; i < xs.length; i++) {
        invariant(0 <= i && i <= xs.length && found === -1 && forall(0, i, (j) => xs[j] !== v));
        if (xs[i] === v) {
          found = i;
          break;
        }
      }
      return found;
    }`,
  ],
  [
    'a while loop breaks before its guard fails',
    `export function f(n: number): number {
      requires(n >= 0);
      ensures((r: number) => (0 <= r && r <= 5) || r === n);
      let i = 0;
      while (i < n) {
        invariant(0 <= i && i <= n && i <= 5);
        decreases(n - i);
        if (i === 5) break;
        i++;
      }
      return i;
    }`,
  ],
  [
    'a for continue runs the update, so the measure decreases',
    `export function f(xs: readonly number[]): number {
      requires(xs.length <= 1000 && forall(0, xs.length, (j) => 0 <= xs[j] && xs[j] <= 100));
      ensures((r: number) => 0 <= r && r <= 100 * xs.length);
      let t = 0;
      for (let i = 0; i < xs.length; i++) {
        invariant(0 <= i && i <= xs.length && 0 <= t && t <= 100 * i);
        decreases(xs.length - i);
        if (xs[i] < 50) continue;
        t += xs[i];
      }
      return t;
    }`,
  ],
  [
    'a skip filter infers its scan clauses across continue',
    `export function f(xs: readonly number[]): number {
      let c = 0;
      for (let i = 0; i < xs.length; i += 2) {
        invariant(0 <= c && c <= i);
        if (xs[i] === 0) continue;
        c++;
      }
      return c;
    }`,
  ],
  [
    'for...of continue advances the hidden index',
    `export function f(xs: readonly bigint[]): number {
      ensures((r: number) => 0 <= r && r <= xs.length);
      let c = 0;
      for (const [i, x] of xs.entries()) {
        invariant(0 <= c && c <= i);
        if (x <= 0n) continue;
        c++;
      }
      return c;
    }`,
  ],
  [
    'for...of continue without a visible index',
    `export function f(xs: readonly bigint[]): bigint {
      ensures((r: bigint) => r >= 0n);
      let t = 0n;
      for (const x of xs) {
        invariant(t >= 0n);
        if (x < 0n) continue;
        t += x;
      }
      return t;
    }`,
  ],
  [
    'an inner break exits only the inner loop',
    `export function f(xs: readonly number[]): number {
      ensures((r: number) => r === xs.length);
      let rows = 0;
      for (let i = 0; i < xs.length; i++) {
        invariant(0 <= i && i <= xs.length && rows === i);
        for (const x of xs) {
          if (x === 0) break;
        }
        rows++;
      }
      return rows;
    }`,
  ],
])('verifies when %s', async (_, body) => {
  expect((await check(body)).diagnostics).toEqual([]);
});

test.each([
  [
    'a while continue before the increment',
    `export function f(n: number): number {
      requires(n >= 0);
      let i = 0;
      while (i < n) {
        invariant(0 <= i && i <= n);
        decreases(n - i);
        if (i % 2 === 0) continue;
        i++;
      }
      return i;
    }`,
    { line: 8, column: 26, message: 'Loop measure did not strictly decrease at continue' },
  ],
  [
    'a postcondition that needs the negated guard after a break',
    `export function f(n: number): number {
      requires(n >= 0);
      ensures((r: number) => r === n);
      let i = 0;
      while (i < n) {
        invariant(0 <= i && i <= n);
        decreases(n - i);
        if (i === 3) break;
        i++;
      }
      return i;
    }`,
    { line: 4, column: 30, message: 'Postcondition failed' },
  ],
  [
    'an invariant broken only on the continue path',
    `export function f(n: number): number {
      requires(n >= 0);
      let c = 0;
      for (let i = 0; i < n; i++) {
        invariant(0 <= i && i <= n && c === i);
        if (i === 2) continue;
        c++;
      }
      return c;
    }`,
    { line: 7, column: 22, message: 'Loop invariant not preserved at continue' },
  ],
  [
    'an inner break taken as an outer exit',
    `export function f(xs: readonly number[]): number {
      ensures((r: number) => r === 0);
      let t = 0;
      for (let i = 0; i < xs.length; i++) {
        invariant(0 <= i && i <= xs.length && 0 <= t && t <= i);
        for (let j = 0; j < xs.length; j++) {
          break;
        }
        t++;
      }
      return t;
    }`,
    { line: 3, column: 30, message: 'Postcondition failed' },
  ],
  [
    'an inferred measure on a while continue',
    `export function f(xs: readonly number[]): number {
      let i = 0;
      while (i < xs.length) {
        if (xs[i] === 0) continue;
        i++;
      }
      return i;
    }`,
    {
      line: 5,
      column: 26,
      message: 'Supply an explicit loop decreases clause (Loop measure did not strictly decrease at continue)',
    },
  ],
])('rejects %s', async (_, body, diagnostic) => {
  const report = await check(body);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics).toContainEqual(diagnostic);
});

test.each([
  [
    'outer: for (let i = 0; i < 2; i++) { break outer; }',
    'Labels are unsupported. Move the inner loop to a function of its own, and return from it',
  ],
  [
    'for (let i = 0; i < 2; i++) { if (xs.every((x) => { break; })) n = 1; }',
    'TS1107 Jump target cannot cross function boundary.',
  ],
])('rejects %s', async (loop, message) => {
  const report = await check(`export function f(xs: readonly number[]): number {
      let n = 0;
      ${loop}
      return n;
    }`);
  expect(report.diagnostics.map((d) => d.message)).toEqual([message]);
});

test('native loops keep break and continue in the emitted JavaScript', async () => {
  const path = fixture(
    `export function find(xs: readonly number[], v: number): number
  ensures result === -1 || (0 <= result && result < xs.length && xs[result] === v);
{
  let found = -1;
  for (let i = 0; i < xs.length; i++)
    invariant 0 <= i && i <= xs.length && found === -1;
  {
    if (xs[i] === v) {
      found = i;
      break;
    }
  }
  return found;
}

export function positives(xs: readonly bigint[]): bigint
  ensures result >= 0n;
{
  let c = 0n;
  for (const x of xs)
    invariant c >= 0n;
  {
    if (x <= 0n) continue;
    c++;
  }
  return c;
}`,
    'vts',
  );
  const result = await compile([path], { numericMode: 'safe-integer' });
  expect(result.diagnostics).toEqual([]);
  const js = result.outputs[0]!.javascript;
  expect(js).toContain('break;');
  expect(js).toContain('continue;');
  const { find, positives } = await import('data:text/javascript,' + encodeURIComponent(js));
  expect(find([4, 5, 5], 5)).toBe(1);
  expect(find([4], 5)).toBe(-1);
  expect(positives([1n, -3n, 0n, 2n])).toBe(2n);
});
