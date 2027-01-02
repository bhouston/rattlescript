import { expectProofPair } from './proof-pair.js';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { loadProject } from '../packages/core/src/project.js';
import { sameInferredType } from '../packages/core/src/untrusted.js';
import { verify } from '../packages/core/src/verify.js';

const root = mkdtempSync(join(tmpdir(), 'verifyscript-models-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

async function project(code: string, files: Record<string, string> = {}) {
  const dir = mkdtempSync(join(root, 'project-'));
  const config = { compilerOptions: { target: 'es2022', module: 'nodenext', types: [], strict: true } };
  for (const [name, text] of Object.entries({
    'a.ts': code,
    'tsconfig.json': JSON.stringify(config),
    'package.json': '{"type":"module"}',
    ...files,
  }))
    writeFileSync(join(dir, name), text);
  const { files: inputs, compilerOptions } = loadProject([], { project: dir });
  const report = await verify(inputs, { compilerOptions, contractsOnly: true });
  return { verified: report.verified, messages: report.diagnostics.map((d) => d.message) };
}

const height = `
const rows: Record<number, number> = { [DWAB]: 256, [-2]: 4 };
/** @ensures result === (compression === 9 ? 256 : compression === -2 ? 4 : 1) */
export function height(compression: number): number { return rows[compression] ?? 1; }`;
test('numeric table keys use their initialized values, including across modules', async () => {
  for (const report of [
    await project('const DWAB = 9;' + height),
    await project("import { DWAB } from './constants.js';" + height, { 'constants.ts': 'export const DWAB = 9;' }),
  ])
    expect(report).toEqual({ verified: ['height'], messages: [] });
});
test('a table key cannot be inferred from a type, or from a mutable value', async () => {
  for (const key of ['let DWAB = 9;', 'const DWAB = 8 as number as 9;', 'const DWAB = Number("8");'])
    expect((await project(key + height)).verified).toEqual([]);
});

const read = `
/**
 * @requires Number.isSafeInteger(i) && i >= 0 && i < bytes.length
 * @ensures result >= 0 && result <= 255
 */
export function readByte(bytes: Uint8Array, i: number): number { return bytes[i]!; }`;
test('assigning array length cannot replace the typed-array getter', async () => {
  expect(await project(read + '\nexport function reset(values: number[]) { values.length = 0; }')).toEqual({
    verified: ['readByte'],
    messages: [],
  });
});
test('definitions and deletions still threaten the typed-array getter', async () => {
  for (const mutation of ['Object.defineProperty(target,"length",{value:10})', 'delete target.length'])
    expect((await project(read + '\nexport function change(target: any) { ' + mutation + '; }')).verified).toEqual([]);
});

const size = `import { InputError as Bad } from './error.js';
/** @ensures result >= 0 */
export function size(x: number): number {
  if (!(x >= 0)) throw new Bad('negative');
  return x;
}`;
test('an imported empty error subclass inherits the built-in constructor', async () => {
  expect(await project(size, { 'error.ts': 'export class InputError extends Error {}' })).toEqual({
    verified: ['size'],
    messages: [],
  });
});
test('custom error code and unsafe arguments still fail', async () => {
  for (const code of [
    'export class InputError extends Error {constructor(m:string){super(m); throw 1;}}',
    'export class InputError extends Error { x=1; }',
    'export class InputError extends Error {}; (InputError as any) = Error;',
  ])
    expect((await project(size, { 'error.ts': code })).verified).toEqual([]);
  expect(
    (
      await project(size + '\nexport function patch() { Object.setPrototypeOf(Bad, class {}); }', {
        'error.ts': 'export class InputError extends Error {}',
      })
    ).verified,
  ).toEqual([]);
  expect(
    (
      await project(size.replace('x: number', 'x: number, a: string[]').replace("'negative'", 'a[0]!'), {
        'error.ts': 'export class InputError extends Error {}',
      })
    ).verified,
  ).toEqual([]);
});

test('a changed superclass can execute application code before the catch', async () => {
  const code = `import { Bad } from './error.js';
export function corrupt(x: { n: number }) {
  const alias = Bad;
  Object.setPrototypeOf(alias, class { constructor() { x.n = 0; } });
}
/** @ensures result === 1 */
export function size(x: { n: number }): number {
  if (x.n !== 1) return 1;
  try { throw new Bad('negative'); } catch { return x.n; }
}`;
  const report = await project(code, { 'error.ts': 'export class Bad extends Error {}' });
  expect(report.verified).toEqual([]);
  expect(report.messages.join()).toContain('constructor of this error may have changed');
});

test('checker-specific literal ordering does not hide undefined or change a string literal', () => {
  expect(sameInferredType('(u: U) => "lx" | "fc"', '(u: U) => "fc" | "lx"')).toBe(true);
  expect(sameInferredType('(u: U) => "lx" | "fc"', '(u: U) => "fc" | "lx" | undefined')).toBe(false);
  expect(sameInferredType('"x | y"', '"y | x"')).toBe(false);
  const map = '{ readonly a: "a"; readonly b: "b"; }';
  expect(sameInferredType(map, '{ readonly b: "b"; readonly a: "a"; }')).toBe(true);
  expect(sameInferredType(map, '{ readonly b: "a"; readonly a: "b"; }')).toBe(false);
  expect(sameInferredType('{ f(): 1; f(): 2; }', '{ f(): 2; f(): 1; }')).toBe(false);
});

test('an error constructor may pass one of its string parameters to super', async () => {
  const source = `class BadInput extends Error {
 constructor(readonly code: string, message: string) { super(message); }
}
/** @ensures target: result.length > 0 */
export function subject(value: string): string {
 if (value.length === 0) throw new BadInput('empty', 'empty');
 return value;
}`;
  await expectProofPair({
    source,
    property: 'result.length > 0',
    replacement: 'result.length === 0',
    witness: { value: expect.any(String) },
  });
  expect((await project(source.replace('super(message);', 'super(message); this.code = message;'))).verified).toEqual(
    [],
  );
});

test('a thrown error can set its name to a literal', async () => {
  const source = `class BadInput extends Error {
    override readonly name = 'BadInput';
  }
  /** @ensures target: result === text */
  export function subject(text: string): string {
    if (text === '') throw new BadInput('empty');
    return text;
  }`;
  await expectProofPair({
    source,
    property: 'result === text',
    replacement: 'result !== text',
    witness: { text: expect.any(String) },
  });
  expect((await project(source.replace("'BadInput'", "'BadInput'.trim()"))).verified).toEqual([]);
});

test.each(['const counter = new Counter(); return counter.count;', 'return new Counter().count;'])(
  'a scalar read on a local instance: %s',
  async (body) => {
    const source = `class Counter {
    count: number;
    constructor() { this.count = 0; }
  }
  /** @ensures target: result >= 0 */
  export function subject(): number { ${body} }`;
    await expectProofPair({ source, property: 'result >= 0', replacement: 'result > 0', witness: {} });
    expect(
      (await project(source.replace('this.count = 0;', 'this.count = 0; return {count:-1};'))).verified,
    ).not.toContain('subject');
  },
);

test('checker-specific record order preserves every readonly field and its domain', () => {
  const a = '{ readonly name: string; readonly id?: number | undefined; }';
  const b = '{ readonly id?: number | undefined; readonly name: string; }';
  expect(sameInferredType(a, b)).toBe(true);
  expect(
    sameInferredType(
      'readonly { readonly tag: "a" | "b"; readonly value: ' + a + '; }[]',
      'readonly { readonly value: ' + b + '; readonly tag: "b" | "a"; }[]',
    ),
  ).toBe(true);
  expect(sameInferredType(a, b.replace(' | undefined', ''))).toBe(false);
  expect(sameInferredType(a, b.replace('number', 'string'))).toBe(false);
  expect(sameInferredType(a, b.replace('id?', 'id').replace('name:', 'name?:'))).toBe(false);
  expect(sameInferredType(a.replaceAll('readonly ', ''), b.replaceAll('readonly ', ''))).toBe(false);
  for (const [first, second] of [
    ['readonly a: 1;', 'readonly a: 2;'],
    ['readonly [a]: 1;', 'readonly b: 2;'],
    ['readonly [a: string]: number;', 'readonly b: 2;'],
    ['readonly a: 1;', 'readonly "a": 2;'],
    ['readonly a: 1;', 'b(): 2;'],
  ])
    expect(sameInferredType(`{ ${first} ${second} }`, `{ ${second} ${first} }`)).toBe(false);
});
