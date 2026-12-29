import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
import { assert, ensures, requires } from '../packages/core/src/index.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;

function check(code: string) {
  const path = join(dir, 'case' + ++id + '.ts');
  writeFileSync(path, code);
  return verify([path], { numericMode: 'safe-integer' });
}

test('runtime preconditions and assertions throw, postconditions are static', () => {
  expect(() => requires(false)).toThrow('Precondition failed');
  expect(() => assert(false)).toThrow('Assertion failed');
  ensures(() => {
    throw new Error('must not evaluate');
  });
});

test('follows boolean paths and skips unreachable arithmetic', async () => {
  const report = await check(`
    import { ensures as post, assert as prove } from '@verifyscript/core';
    function next(x: number, enabled: boolean): number {
      post((r: number) => !enabled || r >= x);
      if (!enabled) return x;
      const max = 9007199254740991;
      prove(x === max || x + 1 > x);
      return x < max ? x + 1 : x;
    }`);
  expect(report).toEqual({ verified: ['next'], diagnostics: [] });
});

test('preserves exact bigint counterexamples and negative values', async () => {
  const { diagnostics } = await check(`
    import { requires, ensures } from '@verifyscript/core';
    function bad(x: bigint): bigint {
      requires(x === -123456789012345678901234567890n);
      ensures((r: bigint) => r >= 0n);
      return x;
    }`);
  expect(diagnostics[0]?.counterexample?.x).toBe('-123456789012345678901234567890');
});

test.each([
  ['contradiction', 'requires(x > 0n && x < 0n); return x;', /Unsatisfiable/],
  ['broken assertion', 'assert(x >= 0n); return x;', /Assertion failed/],
  ['recursion', 'return f(x);', /Recursive/],
  ['mutation', 'const y = x; y++; return y;', /TS2588/],
  ['loop', 'while (false) {} return x;', /Unsupported/],
  ['division by zero', 'return x / 0n;', /Division by zero/],
  ['late contract', 'const y = x; requires(y > 0n); return y;', /Unsupported/],
  ['type error', 'return true;', /TS2322/],
  ['type suppression', '// @ts-ignore\nreturn true;', /suppressions/],
  ['postcondition type', 'ensures((r: number) => r >= 0); return x;', /Result type/],
] as const)('rejects %s', async (_, body, expected) => {
  const report = await check(`
    import { assert, requires, ensures } from '@verifyscript/core';
    function f(x: bigint): bigint { ${body} }`);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]?.message).toMatch(expected);
});

test('checks intermediate values even when the final result is safe', async () => {
  const report = await check('function f(x: number): number { return (x + 1) - 1; }');
  expect(report.diagnostics[0]?.counterexample?.x).toBe(String(Number.MAX_SAFE_INTEGER));
});

test('missing and empty files cannot succeed silently', async () => {
  expect((await verify([join(dir, 'missing.ts')])).diagnostics).toHaveLength(1);
  expect((await check('')).diagnostics).toHaveLength(1);
});

test('follows relative imports once and verifies callers against imported contracts', async () => {
  const util = join(dir, 'util.ts');
  const caller = join(dir, 'caller.ts');
  writeFileSync(
    util,
    `
    import { requires } from '@verifyscript/core';
    export function dec(x: bigint): bigint {
      requires(x > 0n);
      return x - 1n;
    }`,
  );
  writeFileSync(
    caller,
    `
    import { dec } from './util.js';
    function bad(): bigint { return dec(0n); }`,
  );
  const report = await verify([caller]);
  expect(report.verified).toEqual(['dec']);
  expect(report.diagnostics[0]).toMatchObject({ file: caller, message: 'Precondition failed calling dec' });
  writeFileSync(
    caller,
    `
    import { dec } from './util.js';
    function ok(): bigint { return dec(1n); }`,
  );
  expect((await verify([caller, util])).verified.toSorted()).toEqual(['dec', 'ok']);
  writeFileSync(util, 'export function dec(x: bigint): bigint { while (true) {} }');
  const invalid = await verify([caller]);
  expect(invalid.verified).toEqual([]);
  expect(invalid.diagnostics[0]?.file).toBe(util);
});

test('rejects a TypeScript resolution that hides the JavaScript implementation', async () => {
  const input = join(dir, 'consumer.js');
  writeFileSync(join(dir, 'dep.js'), 'export function answer() { return 42n; }');
  writeFileSync(join(dir, 'dep.ts'), 'export function answer(): bigint { return 1n; }');
  writeFileSync(
    input,
    `
    import { answer } from './dep.js';
    import { assert } from '@verifyscript/core';
    export function run() { assert(answer() === 1n); return answer(); }
  `,
  );
  const result = await verify([input]);
  expect(result.verified).toEqual([]);
  expect(result.diagnostics[0]?.message).toMatch(/Ambiguous relative import/);
});
