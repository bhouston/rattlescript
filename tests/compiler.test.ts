import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, test, expect } from 'vitest';
import { compile } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'rattlescript-compile-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
async function build(text: string) {
  const file = join(dir, 'test.rts');
  writeFileSync(file, text);
  return compile([file]);
}

test('emits executable modules with contracts only in comments and no dependencies', async () => {
  const report = await compile([
    'examples/native/clamp.rts',
    'examples/native/scan.rts',
    'examples/native/triangular.rts',
  ]);
  expect(report.diagnostics).toEqual([]);
  expect(report.outputs).toHaveLength(3);
  for (const output of report.outputs) {
    expect(output.javascript).toMatch(/\* @(?:requires|ensures) /);
    expect(output.javascript.replace(/\/\*\*.*?\*\//gs, '')).not.toMatch(
      /import|rattlescript|assert|requires|ensures|invariant|decreases/,
    );
    expect(output.declarations).toContain('export declare function');
    expect(output.declarations).not.toMatch(/import|rattlescript|invariant/);
    const module = await import(/* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(output.javascript));
    if (output.name === 'clamp') {
      expect(module.clamp(-4n, 0n, 3n)).toBe(0n);
      expect(module.clamp(5n, 0n, 3n)).toBe(3n);
    } else if (output.name === 'scan') {
      expect(module.findNonzero([])).toBe(0);
      expect(module.findNonzero([0n, 0n, -5n])).toBe(2);
    } else expect(module.triangular(10n)).toBe(55n);
  }
});

test('failed proof blocks all emission', async () => {
  const result = await compile(['examples/native/clamp.rts', 'examples/failing/broken.rts']);
  expect(result.diagnostics[0]?.message).toBe('Postcondition failed');
  expect(result.outputs).toEqual([]);
});

test('tracks the original line and column after contract insertion', async () => {
  const report = await build('export function f(x: bigint): bigint\n  ensures result > x;\n{ return x; }');
  expect(report.diagnostics[0]).toMatchObject({ line: 2, column: 11, message: 'Postcondition failed' });
});

test('unbraced proof assertions can be erased without changing control flow', async () => {
  const result = await build(
    'export function f(x: bigint): bigint { if(x > 0n) assert x >= 0n; else return -x; return x; }',
  );
  expect(result.diagnostics).toEqual([]);
  expect(result.outputs[0]?.javascript).toMatch(/if.*\{\s*\}\s*else/);
});

test.each([
  'ensures true',
  'ensures ;',
  'ensures false);',
  'invariant true;',
  'requires true; ensures missing > x;',
  'ensures result > x; decreases true;',
])('rejects invalid or ill-typed native clause %s', async (clause) => {
  const report = await build('export function f(x: bigint): bigint ' + clause + ' { return x; }');
  expect(report.diagnostics.length).toBeGreaterThan(0);
  expect(report.outputs).toEqual([]);
});
