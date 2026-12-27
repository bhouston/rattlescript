import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, test, expect } from 'vitest';
import { compile } from '../packages/core/src/verify.js';
import { forall, exists } from '../packages/core/src/index.js';

const dir = mkdtempSync(join(tmpdir(), 'rattlescript-spec-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
function build(text: string) {
  const file = join(dir, 'test.rts');
  writeFileSync(file, text);
  return compile([file]);
}

test('the emitted first-match code is independent of every proof construct', async () => {
  const { outputs, diagnostics } = await compile(['examples/native/first.rts']);
  expect(diagnostics).toEqual([]);
  const { javascript, declarations } = outputs[0];
  // Contracts stay in comments, without the specifications they use.
  expect(javascript + declarations).not.toMatch(/before|allZero|rattlescript|ghost/);
  expect((javascript + declarations).replace(/\/\*\*.*?\*\//gs, '')).not.toMatch(
    /before|allZero|forall|exists|rattlescript|ghost/,
  );
  const { firstNonzero } = await import(/* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(javascript));
  for (let length = 0; length <= 8; length++) {
    for (let bits = 0; bits < 1 << length; bits++) {
      const values = Array.from({ length }, (_, i) => ((bits >> i) & 1 ? -1n : 0n));
      const match = values.findIndex((x) => x !== 0n);
      expect(firstNonzero(values)).toBe(match < 0 ? length : match);
    }
  }
});

test('the first-match proof fails when the algorithm skips an initial match', async () => {
  const source = readFileSync('examples/native/first.rts', 'utf8');
  const report = await build(source.replace('let index = 0;', 'let index = items.length > 0 ? 1 : 0;'));
  expect(report.outputs).toEqual([]);
  expect(report.diagnostics[0].message).toMatch(/invariant failed on entry/i);
});

test.each([
  'return before;',
  'if (before === x) return x; return 0n;',
  'while (before > 0n) invariant true; decreases 1; { } return x;',
  'return valid(x) ? x : 0n;',
  'return exists(0, 1, i => i === 0) ? x : 0n;',
  'const y = before; return y;',
])('rejects proof data in executable code %s', async (body) => {
  const report = await build(`
 spec function valid(x:bigint):boolean {return x>=0n;}
 export function f(x:bigint):bigint { ghost const before=x; ${body} }`);
  expect(report.outputs).toEqual([]);
  expect(report.diagnostics[0]?.message).toMatch(/proof-only|Ghost values/);
});

test('checks definedness of proof-only declarations', async () => {
  for (const source of [
    'spec function f(d:bigint):bigint { return 1n/d; }',
    'export function f(d:bigint):bigint { ghost const x=1n/d; return d; }',
  ]) {
    const report = await build(source);
    expect(report.diagnostics[0]?.message).toBe('Division by zero');
    expect(report.outputs).toEqual([]);
  }
});

test('supports ghost snapshots and composition of earlier pure specifications', async () => {
  const report = await build(`
 spec function nonnegative(x:bigint):boolean {return x>=0n;}
 spec function positive(x:bigint):boolean {return x!==0n && nonnegative(x);}
 export function f(x:bigint):bigint
   ensures positive(result) || result===0n;
 {
  let a=x;
  ghost const original=a;
  if(a<0n) a=-a;
  assert a===original || a===-original;
  return a;
 }`);
  expect(report.diagnostics).toEqual([]);
  expect(report.outputs[0].javascript).not.toMatch(/original|positive/);
});

test('quantifier helpers obey half-open bounds and reject unsafe inputs', () => {
  expect(forall(0, 0, () => false)).toBe(true);
  expect(exists(1, 0, () => true)).toBe(false);
  expect(exists(-2, 2, (i) => i === -1)).toBe(true);
  expect(forall(-2, 2, (i) => i < 2)).toBe(true);
  expect(() => exists(0, Infinity, () => true)).toThrow(RangeError);
});
