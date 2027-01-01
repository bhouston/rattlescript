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
  [
    'Object.freeze',
    "export function use() { const o: Options = Object.freeze(build('min', 'x')); return minOf(o); }",
    'use()',
  ],
  [
    'a list that gets it with push',
    "export function use() { const all: Options[] = []; all.push(build('min', 'x')); return minOf(all[0]!); }",
    'use()',
  ],
  [
    'a map that gets it with set',
    "export function use() { const all = new Map<string, Options>(); all.set('a', build('min', 'x')); return minOf(all.get('a')!); }",
    'use()',
  ],
  [
    'a variable of the type {}',
    "export function use() { const e: {} = build('min', 'x'); const o: Options = e; return minOf(o); }",
    'use()',
  ],
  [
    'a variable of the type object',
    "export function use() { const e: object = build('min', 'x'); const o: Options = e; return minOf(o); }",
    'use()',
  ],
  [
    'a parameter of the type {}',
    "function pass(e: {}) { return minOf(e); } export function use() { return pass(build('min', 'x')); }",
    'use()',
  ],
  [
    'a type parameter that extends {}',
    "function pass<T extends {}>(e: T) { return minOf(e); } export function use() { return pass(build('min', 'x')); }",
    'use()',
  ],
  [
    'a type parameter that extends object',
    "function pass<T extends object>(e: T) { const all: T[] = [e]; const list: Options[] = all; return minOf(list[0]!); } export function use() { return pass(build('min', 'x')); }",
    'use()',
  ],
  [
    'two empty types',
    "interface None {} function pass(e: {}) { const n: None = e; return n; } export function use() { return minOf(pass(build('min', 'x'))); }",
    'use()',
  ],
  [
    'a variable that starts as an empty literal',
    "export function use() { let e = {}; e = build('min', 'x'); return minOf(e); }",
    'use()',
  ],
  [
    'a condition next to an empty literal',
    "export function use(c: boolean) { const e = c ? build('min', 'x') : {}; return minOf(e); }",
    'use(true)',
  ],
  [
    'a list next to an empty literal',
    "export function use() { const all = [build('min', 'x'), {}]; return minOf(all[0]!); }",
    'use()',
  ],
  [
    'a result next to an empty literal',
    "function pick(c: boolean) { if (c) return build('min', 'x'); return {}; } export function use() { return minOf(pick(true)); }",
    'use()',
  ],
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
  ['a list of the keys', 'export function use(d: Record<string, unknown>) { return Object.keys(d); }'],
  [
    'a list of the keys of a value that may be missing',
    'export function use(d?: Record<string, unknown>) { return Object.keys(d ?? {}); }',
  ],
])('verifies the reader of an optional member after %s', async (_name, code) => {
  const { verified, messages } = await check(code);
  expect(verified, messages).toContain('minOf');
});

const imageWith = (metadata: string) => `export function image(): { metadata: ${metadata} } {
    return { metadata: { min: 'x' } };
  }`;

test('a dictionary of metadata can supply an optional field without a cast (#3857)', async () => {
  const open = imageWith('Record<string, unknown>');
  const bad = open + '\nexport function use() { return minOf(image().metadata); }';
  const { outputText } = ts.transpileModule(reader + bad, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  });
  expect(evaluate(outputText, 'use').use()).toBe('x');
  for (const code of [open, bad]) {
    const result = await check(code);
    expect(result.errors.map(({ messageText }) => messageText)).toEqual([]);
    expect(result.messages).toContain('Field min is given a value of another type');
  }
  const precise = await check(imageWith('{ min: string }'));
  expect(precise.verified, precise.messages).toContain('minOf');
});

const d = "build('min', 'x')";
// An ordinary use of a dictionary, and the same with one step more that gives it to the reader.
test.each<[string, string, string]>([
  [
    'Object.entries',
    'export function use(d: Record<string, unknown>) { return Object.entries(d); }',
    `export function use() { const all: [string, Options][] = Object.entries({ a: ${d} }); return minOf(all[0]![1]); }`,
  ],
  [
    'Object.values',
    'export function use(d: Record<string, unknown>) { return Object.values(d); }',
    `export function use() { const all: Options[] = Object.values({ a: ${d} }); return minOf(all[0]!); }`,
  ],
  [
    'Object.getOwnPropertyNames',
    'export function use(d: Record<string, unknown>) { return Object.getOwnPropertyNames(d); }',
    `export function use() { const names = Object.getOwnPropertyNames(${d}); const o: Options = ${d}; return names.length ? minOf(o) : 1; }`,
  ],
  [
    'a loop over the keys',
    'export function use(d: Record<string, unknown>) { let n = 0; for (const key of Object.keys(d)) if (d[key]) n++; return n; }',
    `export function use() { const d = ${d}; for (const key of Object.keys(d)) if (d[key]) return minOf(d); return 1; }`,
  ],
  [
    'JSON.stringify',
    'export function use(d: Record<string, unknown>) { return JSON.stringify(d); }',
    `export function use() { const o: Options = ${d}; return JSON.stringify(o) ? minOf(o) : 1; }`,
  ],
  [
    'a spread into a new object',
    'export function use(d: Record<string, unknown>) { return { ...d, size: 1 }; }',
    `export function use() { return minOf({ ...${d}, size: 1 } as Record<string, unknown>); }`,
  ],
  [
    'a generic helper',
    'function count<T extends object>(o: T) { return Object.keys(o).length; } export function use(d: Record<string, unknown>) { return count(d); }',
    `function read<T extends object>(o: T) { return minOf(o); } export function use() { return read(${d}); }`,
  ],
  [
    'a generic helper that returns its argument',
    'function same<T extends {}>(o: T): T { return o; } export function use(d: Record<string, unknown>) { return same(d); }',
    `function same<T extends {}>(o: T): T { return o; } export function use() { return minOf(same(${d})); }`,
  ],
  [
    'an own function with the parameter {}',
    'function isEmpty(o: {}) { return Object.keys(o).length === 0; } export function use(d: Record<string, unknown>) { return isEmpty(d); }',
    `function read(o: {}) { return Object.keys(o).length === 0 ? 1 : minOf(o); } export function use() { return read(${d}); }`,
  ],
  [
    'the operator in',
    "export function use(d: Record<string, unknown>) { return 'min' in d; }",
    `export function use() { const d = ${d}; return 'min' in d ? minOf(d) : 1; }`,
  ],
  [
    'a member after typeof',
    "export function use(d: Record<string, unknown>) { return typeof d.min === 'number' ? minOf({ min: d.min }) : 0; }",
    `export function use() { const d = ${d}; return typeof d.min === 'string' ? minOf(d) : 1; }`,
  ],
  [
    'an empty literal for the reader',
    'export function use(d: Record<string, unknown>) { const none = {}; return Object.keys(d).length ? minOf({}) : minOf(none); }',
    `export function use() { let none = {}; if (Object.keys(none).length === 0) none = ${d}; return minOf(none); }`,
  ],
])('verifies the reader next to %s and refuses it when it gets the dictionary', async (_name, good, bad) => {
  const ordinary = await check(good);
  expect(ordinary.errors.map(({ messageText }) => messageText)).toEqual([]);
  expect(ordinary.verified, ordinary.messages).toContain('minOf');
  const wrong = await check(bad);
  const { outputText } = ts.transpileModule(`${reader}${bad}\nfunction run() { return use(); }`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  });
  expect(evaluate(outputText, 'run').run()).toBe('x');
  expect(wrong.errors.map(({ messageText }) => messageText)).toEqual([]);
  expect(wrong.verified, wrong.messages).not.toContain('minOf');
});

test.each(['?', ''])('a dictionary returned as T can supply min%s', async (optional) => {
  const source = `type O = { min${optional}: number };
/** @ensures result === undefined || typeof result === "number" */
export function min(o: O): number | undefined { return o.min; }
function make<T>(k: string): T { const d: Record<string, unknown> = {}; d[k] = 'x'; return d as T; }
export const run = () => min(make<O>('min'));`;
  const file = join(dir, `generic${++index}.ts`);
  writeFileSync(file, source);
  const { verified, diagnostics } = await verify([file]);
  expect(verified).not.toContain('min');
  expect(diagnostics.map((diagnostic) => diagnostic.message).join(' ')).toContain(
    'Field min can have a value of another type',
  );
});

test('a dictionary returned as an unrelated type does not supply min', async () => {
  const { verified, messages } = await check(`
function make<T>(): T { return build('other', 'x') as T; }
export const other = make<{other: string}>();`);
  expect(verified, messages).toContain('minOf');
});
