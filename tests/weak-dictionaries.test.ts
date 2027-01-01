import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
import { evaluate } from './adversarial-helpers.js';

// TypeScript accepts a `Record<string, unknown>` without a cast for a type with only optional members, whatever the
// dictionary holds. The functions that read such a member are refused if the code passes a dictionary this way.
const dir = mkdtempSync(join(tmpdir(), 'verifyscript-weak-dictionaries-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let index = 0;
const reader = `export interface Options { min?: number }
/** @ensures result === undefined || typeof result === 'number' */
export function minOf(options: Options): number | undefined { return options.min; }
export function build(key: string, value: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  out[key] = value;
  return out;
}
`;
async function check(code: string) {
  const file = join(dir, `weak${++index}.ts`);
  writeFileSync(file, reader + code);
  const errors = ts.getPreEmitDiagnostics(
    ts.createProgram([file], { strict: true, noEmit: true, types: [], target: ts.ScriptTarget.ES2022 }),
  );
  const { verified, diagnostics } = await verify([file]);
  return { verified, errors, messages: diagnostics.map(({ message }) => message).join('\n') };
}

test.each<[string, string, string]>([
  ['an argument', "export function use() { return minOf(build('min', 'x')); }", 'use()'],
  ['a typed constant', "export function use() { const o: Options = build('min', 'x'); return minOf(o); }", 'use()'],
  ['an assignment', "export function use() { let o: Options = {}; o = build('min', 'x'); return minOf(o); }", 'use()'],
  ['a result', "export function make(): Options { return build('min', 'x'); }", 'minOf(make())'],
  [
    'a literal dictionary',
    "export function use() { const d: Record<string, unknown> = { min: 'x' }; return minOf(d); }",
    'use()',
  ],
  ['an index signature', 'export function use(d: { [key: string]: string }) { return minOf(d); }', "use({ min: 'x' })"],
  [
    'a member of a literal',
    "export function make(): { o: Options } { return { o: build('min', 'x') }; }",
    'minOf(make().o)',
  ],
  [
    'an array',
    "export function make(): Options[] { const all = [build('min', 'x')]; return all; }",
    'minOf(make()[0]!)',
  ],
  [
    'a field of a class',
    "export class K { o: Options = {}; put(): void { this.o = build('min', 'x'); } }",
    '(() => { const k = new K(); k.put(); return minOf(k.o); })()',
  ],
  [
    'a closure',
    "export function use() { const d = build('min', 'x'); const f = () => minOf(d); return f(); }",
    'use()',
  ],
  [
    'a type parameter',
    "function through<T extends Options>(o: T) { return minOf(o); } export function use() { return through(build('min', 'x')); }",
    'use()',
  ],
  [
    'a function that returns one',
    "export function use() { const f: () => Options = () => build('min', 'x'); return minOf(f()); }",
    'use()',
  ],
  [
    'a named function that returns one',
    "function bad() { return build('min', 'x'); } export function use() { const f: () => Options = bad; return minOf(f()); }",
    'use()',
  ],
  ['a condition', "export function use(c: boolean) { return minOf(c ? build('min', 'x') : {}); }", 'use(true)'],
  [
    'a value that may be missing',
    'export function use(d?: Record<string, unknown>) { const o: Options | undefined = d; return minOf(o ?? {}); }',
    "use(build('min', 'x'))",
  ],
  ['a spread', "export function use() { const o: Options = { ...build('min', 'x') }; return minOf(o); }", 'use()'],
])('refuses the reader of an optional member after a dictionary in %s', async (_name, code, witness) => {
  const { verified, errors, messages } = await check(code);
  const { outputText } = ts.transpileModule(`${reader}${code}\nfunction run() { return ${witness}; }`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  });
  expect(evaluate(outputText, 'run').run()).toBe('x');
  expect(errors.map(({ messageText }) => messageText)).toEqual([]);
  expect(verified, messages).not.toContain('minOf');
});

test.each<[string, string]>([
  ['nothing', ''],
  ['a dictionary of numbers', 'export function use(d: Record<string, number>) { return minOf(d); }'],
  [
    'a dictionary with a known member',
    'export function use(d: { [key: string]: unknown; min: number }) { return minOf(d); }',
  ],
  [
    'a dictionary in a type without the member',
    "interface Other { size?: string } export function use(): Other { return build('size', 'x'); }",
  ],
  [
    'a dictionary in a dictionary',
    "export function use(): Record<string, unknown> { const d = build('min', 'x'); return d; }",
  ],
  ['a dictionary in a type that allows all', "export function use(): { min?: unknown } { return build('min', 'x'); }"],
  [
    'a new object from a dictionary',
    "export function use() { const { min } = build('min', 'x'); return minOf(typeof min === 'number' ? { min } : {}); }",
  ],
])('verifies the reader of an optional member after %s', async (_name, code) => {
  const { verified, messages } = await check(code);
  expect(verified, messages).toContain('minOf');
});
