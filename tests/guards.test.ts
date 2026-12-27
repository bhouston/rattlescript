import { node } from './platforms.js';
import { guardExports } from '../packages/core/src/guards.js';
import { lower } from '../packages/core/src/frontend.js';
import type { Diagnostic, Expr, Fn } from '../packages/core/src/ir.js';
import { parse } from '../packages/core/src/syntax.js';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { compile } from '../packages/core/src/verify.js';
import ts from 'typescript';

const dir = mkdtempSync(join(tmpdir(), 'rattlescript-guards-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const clamp = 'examples/native/clamp.rts';
const samples = 'examples/native/samples.rts';
const checked = { checkedExports: true };
function fixture(code: string) {
  const file = join(dir, 'guards.rts');
  writeFileSync(file, code);
  return file;
}
const load = (js: string) => import(/* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(js));

test('checks exported arguments and original clause locations, preserving default output', async () => {
  const normal = await compile([clamp]);
  expect(await compile([clamp], { checkedExports: false })).toEqual(normal);
  const { diagnostics, outputs } = await compile([clamp], checked);
  expect(diagnostics).toEqual([]);
  expect(outputs[0].declarations).toBe(normal.outputs[0].declarations);
  expect(normal.outputs[0].javascript).not.toContain('TypeError');
  const original = await load(normal.outputs[0].javascript);
  const guarded = await load(outputs[0].javascript);
  for (const x of [-4n, 1n, 7n]) expect(guarded.clamp(x, 0n, 3n)).toBe(original.clamp(x, 0n, 3n));
  expect(() => guarded.clamp(1n, 3n, 0n)).toThrow('clamp.rts:3:12 clamp precondition failed');
  expect(() => guarded.clamp(1, 0n, 2n)).toThrow('invalid argument x');
});

test('respects mixed numeric modes and rejects holes and accessors without invoking getters', async () => {
  const { outputs, diagnostics } = await compile([samples], checked);
  expect(diagnostics).toEqual([]);
  expect(outputs[0].arrayScans).toEqual(['sample.values', 'sum.values']);
  const { sample, sum } = await load(outputs[0].javascript);
  expect(sample([1.25], 0, 0.5)).toBe(0.625);
  expect(() => sample([0], 0.5, 1)).toThrow('invalid argument index');
  expect(() => sample([0], 0, 0.1)).toThrow('invalid argument gain');
  expect(() => sample([], 0, 1)).toThrow('precondition failed');
  expect(sum([Infinity, -Infinity])).toBeNaN();
  const getter = Object.defineProperty([], '0', {
    get() {
      throw new Error('should not read');
    },
  });
  const sparse: number[] = [];
  sparse.length = 2;
  for (const value of [sparse, getter, [0, '1'], { length: 0 }]) {
    expect(() => sum(value)).toThrow('invalid argument values');
  }
});

test('one public call scans an array once even when a private helper runs inside a loop', async () => {
  const file = fixture(`
    function item(xs: readonly int[], i: int): int
      requires 0 <= i && i < xs.length;
    { return xs[i]; }
    export function last(xs: readonly int[]): int {
      let i = 0;
      let value = 0;
      while(i < xs.length) {
        value = item(xs, i);
        i = i + 1;
      }
      return value;
    }`);
  const { outputs, diagnostics } = await compile([file], checked);
  expect(diagnostics).toEqual([]);
  expect(outputs[0].arrayScans).toEqual(['last.xs']);
  const { last } = await load(outputs[0].javascript);
  let scans = 0;
  const tracked = new Proxy([1, 2, 3], {
    getOwnPropertyDescriptor(target, key) {
      scans++;
      return Reflect.getOwnPropertyDescriptor(target, key);
    },
  });
  expect(last(tracked)).toBe(3);
  expect(scans).toBe(3);
  expect(() => last([0.5])).toThrow('invalid argument xs');
});

test('preserves conditional and guarded checks, including array reads and signed zero', async () => {
  const file = fixture(`
    export default function ok(xs: readonly float64[], flag: boolean): boolean
      requires implies(flag, xs.length > 0 && Object.is(xs[0], -0));
      requires flag ? Number.isFinite(xs[0]) : true;
    { return flag; }`);
  const { diagnostics, outputs } = await compile([file], checked);
  expect(diagnostics).toEqual([]);
  const ok = (await load(outputs[0].javascript)).default;
  expect(ok([], false)).toBe(false);
  expect(ok([-0], true)).toBe(true);
  expect(() => ok([0], true)).toThrow('precondition failed');
  expect(() => ok([], 1)).toThrow('invalid argument flag');
});

test('unsupported proofs and external object parameters block all emission', async () => {
  const report = await compile([clamp, 'examples/native/byte.rts'], checked);
  expect(report.outputs).toEqual([]);
  expect(report.diagnostics[0].message).toMatch(/Unsupported precondition/);
  const packed = await compile(['examples/platform/buffer.rts'], { ...checked, compilerOptions: node });
  expect(packed.outputs).toEqual([]);
  expect(packed.diagnostics[0].message).toMatch(/Checked exports require/);
});

test('CLI reports array scans and rejects checked exports on check', () => {
  const cli = ['--import', 'tsx', 'packages/cli/src/cli.ts'];
  const output = execFileSync(process.execPath, [...cli, 'build', '--checked-exports', '--outDir', dir, samples], {
    encoding: 'utf8',
  });
  expect(output).toContain('Checked export scans sample.values');
  expect(readFileSync(join(dir, 'samples.js'), 'utf8')).toContain('isSafeInteger');
  expect(spawnSync(process.execPath, [...cli, 'check', '--checked-exports', samples]).status).toBe(2);
});

test('emits negative infinity correctly and rejects shadowed guard globals', async () => {
  const file = fixture('export function neg(x: float64): float64 requires x === Number.NEGATIVE_INFINITY; {return x;}');
  const result = await compile([file], checked);
  expect(result.diagnostics).toEqual([]);
  const { neg } = await load(result.outputs[0].javascript);
  expect(neg(-Infinity)).toBe(-Infinity);
  expect(() => neg(Infinity)).toThrow('precondition failed');
  const shadow = fixture('export function id(globalThis: number): number {return globalThis;}');
  expect((await compile([shadow], checked)).diagnostics[0]?.message).toMatch(/shadow globalThis/);
});

test('emits executable Math guards alongside positive infinity and parameterless exports', async () => {
  const file = fixture(`
    export function accept(x:float64):float64
      requires x === Number.POSITIVE_INFINITY || Math.abs(x) <= 1;
    {return x;}
    export function constant():number {return 1;}
  `);
  const { outputs, diagnostics } = await compile([file], checked);
  expect(diagnostics).toEqual([]);
  const { accept, constant } = await load(outputs[0].javascript);
  expect(accept(Infinity)).toBe(Infinity);
  expect(accept(-1)).toBe(-1);
  expect(() => accept(-Infinity)).toThrow('precondition failed');
  expect(() => accept(NaN)).toThrow('precondition failed');
  expect(constant()).toBe(1);
});

test.each(['x > 0 && finite(x)', 'Number.isFinite(absolute(x))'])(
  'rejects proof-only operations anywhere in an export precondition: %s',
  async (condition) => {
    const file = fixture(`
    spec function finite(x:number):boolean {return Number.isFinite(x);}
    spec function absolute(x:number):number {return Math.abs(x);}
    export function accept(x:number):number requires ${condition}; {return x;}
  `);
    const report = await compile([file], { ...checked, numericMode: 'float64' });
    expect(report.outputs).toEqual([]);
    expect(report.diagnostics).toMatchObject([{ message: 'Unsupported precondition in checked export accept' }]);
  },
);

test('guard emission preserves a folded negative zero and rejects proof-only tolerances', async () => {
  const javascript = 'export function accept(x) {return x;}';
  const parsed = parse('accept.rts', javascript);
  if ('message' in parsed) throw new Error(parsed.message);
  const loc = { file: 'accept.rts', line: 1, column: 1 };
  const input: Expr = { kind: 'var', name: 'x', loc };
  const negativeZero: Expr = { kind: 'literal', value: -0, floating: true, loc };
  const fn: Fn = {
    loc,
    name: 'accept',
    params: [{ name: 'x', sort: 'float64' }],
    sort: 'float64',
    requires: [{ kind: 'binary', op: 'is', left: input, right: negativeZero, loc }],
    ensures: [],
    body: [{ kind: 'return', expr: input, loc }],
  };
  const output = guardExports(javascript, [fn], parsed);
  expect(output.diagnostics).toEqual([]);
  const { accept } = await load(output.javascript);
  expect(accept(-0)).toBe(-0);
  expect(() => accept(0)).toThrow('precondition failed');

  const tolerance: Expr = { kind: 'math', method: 'withinAbsolute', args: [input, negativeZero, negativeZero], loc };
  expect(guardExports(javascript, [{ ...fn, requires: [tolerance] }], parsed).diagnostics).toMatchObject([
    { message: 'Unsupported precondition in checked export accept' },
  ]);
  const proofOnly: Expr = { kind: 'call', name: 'finite', args: [input], loc };
  const binding: Expr = { kind: 'binding', name: 'local', value: proofOnly, body: input, loc };
  expect(guardExports(javascript, [{ ...fn, requires: [binding] }], parsed).diagnostics).toMatchObject([
    { message: 'Unsupported precondition in checked export accept' },
  ]);
});

test('checked export guards execute lowered callback bindings with branches and collision-free names', async () => {
  const text = `
    import { requires } from '@rattlescript/core';
    export function accept(xs: readonly bigint[], __rts_callback_1: bigint): bigint {
      requires(xs.every(x => {
        const y = x + __rts_callback_1;
        if (x > 0n) { const y = x + __rts_callback_1 + 1n; return y > 1n; }
        return y >= 0n;
      }));
      return __rts_callback_1;
    }`;
  const source = ts.createSourceFile('callback.ts', text, ts.ScriptTarget.ES2022, true);
  const options: ts.CompilerOptions = { types: [], target: ts.ScriptTarget.ES2022 };
  const host = ts.createCompilerHost(options);
  const read = host.getSourceFile.bind(host);
  host.getSourceFile = (file, ...args) => (file === source.fileName ? source : read(file, ...args));
  const program = ts.createProgram([source.fileName], options, host);
  const lowered = lower(source, program.getTypeChecker());
  expect(lowered.diagnostics).toEqual([]);
  const javascript = 'export function accept(xs, __rts_callback_1) { return __rts_callback_1; }';
  const parsed = { text, bind: () => {}, original: (d: Diagnostic) => d };
  const guarded = guardExports(javascript, lowered.functions, parsed);
  expect(guarded.diagnostics).toEqual([]);
  const { accept } = await load(guarded.javascript);
  expect(accept([1n, 0n], 0n)).toBe(0n);
  expect(accept([-1n], 1n)).toBe(1n);
  expect(() => accept([-1n], 0n)).toThrow('precondition failed');
  expect(() => accept([1n], -1n)).toThrow('precondition failed');
});

test('checked export guards evaluate string callback bindings', async () => {
  const text = `
    import { requires } from '@rattlescript/core';
    export function accept(xs: readonly bigint[]): bigint {
      requires(xs.every(x => { const label: string = x >= 0n ? 'yes' : 'no'; return label === 'yes'; }));
      return 1n;
    }`;
  const source = ts.createSourceFile('strings.ts', text, ts.ScriptTarget.ES2022, true);
  const options: ts.CompilerOptions = { types: [], target: ts.ScriptTarget.ES2022 };
  const host = ts.createCompilerHost(options);
  const read = host.getSourceFile.bind(host);
  host.getSourceFile = (file, ...args) => (file === source.fileName ? source : read(file, ...args));
  const program = ts.createProgram([source.fileName], options, host);
  const lowered = lower(source, program.getTypeChecker());
  expect(lowered.diagnostics).toEqual([]);
  const parsed = { text, bind: () => {}, original: (d: Diagnostic) => d };
  const guarded = guardExports('export function accept(xs) { return 1n; }', lowered.functions, parsed);
  expect(guarded.diagnostics).toEqual([]);
  const { accept } = await load(guarded.javascript);
  expect(accept([0n, 1n])).toBe(1n);
  expect(() => accept([-1n])).toThrow('precondition failed');
});
