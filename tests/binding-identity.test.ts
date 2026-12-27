import { dom } from './platforms.js';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { compile, verify } from '../packages/core/src/verify.js';

// A name in a proof must mean the binding that TypeScript resolves.
const dir = mkdtempSync(join(tmpdir(), 'rattlescript-binding-identity-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let index = 0;
function check(code: string, ext = 'ts', compilerOptions = {}) {
  const path = join(dir, ++index + '.' + ext);
  writeFileSync(path, code);
  // A relative type import must resolve to a supplied module.
  return verify(code.includes("'./range.js'") ? [path, join(dir, 'range.ts')] : [path], { compilerOptions });
}

// The arrow reads the inner x, which is not initialized yet, so Node throws.
// TypeScript reports early reads only outside nested functions.
const early = (declaration: string) => `import { ensures } from '@rattlescript/core';
export function f(xs: readonly bigint[], x: bigint): boolean {
  ensures((result: boolean) => result === xs.some((v) => v === x));
  let found = false;
  {
    ${declaration}
  }
  return found;
}
`;

test('does not read an outer binding in place of a later local', async () => {
  const read = 'found = xs.some((v) => v === x);';
  const report = await check(early(`${read}\n    const x = 2n;`));
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]!.message).toBe("Unknown or unsupported variable 'x'");
  expect((await check(early(`const y = 2n;\n    ${read}`))).verified).toEqual(['f']);
  expect((await check(early(`{ const x = 2n; }\n    ${read}`))).verified).toEqual(['f']);
});

// The DOM pack bounds startOffset. A plain object can hold -1.
const range = '{ readonly startOffset: number; readonly endOffset: number }';
const ts = (declaration: string) => `import { ensures } from '@rattlescript/core';
${declaration}
export function first(r: Range): number {
  ensures((result: number) => result >= 0);
  return r.startOffset;
}
`;
const js = (declaration: string) => `${declaration}
/** @param {Range} r
 * @returns {number}
 * @ensures result >= 0 */
export function first(r) { return r.startOffset; }
`;
writeFileSync(join(dir, 'range.ts'), `export interface Range ${range}\n`);
writeFileSync(join(dir, 'global.d.ts'), `interface Range ${range}\n`);
writeFileSync(join(dir, 'ambient.d.ts'), `export interface Range ${range}\n`);

test.each([
  ['interface', 'ts', ts(`export interface Range ${range}`)],
  ['type alias', 'ts', ts(`type Range = ${range};`)],
  ['import', 'ts', ts("import type { Range } from './range.js';")],
  ['typedef', 'js', js(`/** @typedef {${range}} Range */`)],
  ['JSDoc import', 'js', js("/** @import { Range } from './range' */")],
  ['JSDoc import of a declaration file', 'js', js("/** @import { Range } from './ambient' */")],
])('does not apply a contract pack to a module type of the same name: %s', async (_, ext, code) => {
  const report = await check(code, ext, dom);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.map((d) => d.message)).toEqual(['Postcondition failed']);
});

test('does not apply a contract pack to a type that a project declaration file also declares', async () => {
  const report = await check('/// <reference path="./global.d.ts" />\n' + ts(''), 'ts', dom);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.map((d) => d.message)).toEqual([
    'Range is a built-in object. Pass the values that the function needs instead',
  ]);
});

test('applies a contract pack to the global type', async () => {
  expect((await check(ts(''), 'ts', dom)).verified).toEqual(['first']);
  expect((await check(js(''), 'js', dom)).verified).toEqual(['first']);
});

test('does not let a module pose as the default library', async () => {
  const source = `import { ensures } from '@rattlescript/core';
export function f(Math: { readonly PI: number }): number {
  ensures((result: number) => result > 3);
  return Math.PI;
}
`;
  for (const directive of ['', '/// <reference no-default-lib="true"/>\n']) {
    const report = await check(directive + source);
    expect(report.verified).toEqual([]);
    expect(report.diagnostics[0]!.message).toBe('Expected the global Math object');
  }
});

let folders = 0;
function project(files: Record<string, string>) {
  const folder = join(dir, 'project' + ++folders);
  mkdirSync(folder);
  const paths = Object.entries(files).map(([name, code]) => {
    writeFileSync(join(folder, name), code);
    return join(folder, name);
  });
  return verify(paths);
}
const messages = (report: Awaited<ReturnType<typeof verify>>) => report.diagnostics.map((d) => d.message);

describe('numeric types that a module only mentions', () => {
  const returns = (type: string, value = '0.5') =>
    `/** @returns {${type}} */\nexport function f() { return ${value}; }\n`;
  const mentions = 'export const x = 1; // int\n';

  test.each([
    ['int', '0.5'],
    ['uint8', '0.5'],
    ['uint32', '0.5'],
    ['NonNegativeInteger', '0.5'],
    ['float32', '0.1'],
    ['float64', '0.5'],
    ['FiniteNumber', '1 / 0'],
    ['NormalizedFloat', '2.5'],
  ])('%s cannot be imported', async (name, value) => {
    const report = await project({
      'a.js': `/** @import { ${name} } from './b.js' */\n${returns(name, value)}`,
      'b.js': `export const x = 1; // ${name}\n`,
    });
    expect(report.verified).toEqual([]);
    expect(messages(report)).toContain(`TS2459 Module '"./b.js"' declares '${name}' locally, but it is not exported.`);
  });

  test.each<[string, Record<string, string>, RegExp]>([
    ['a renamed import', { 'a.js': `/** @import { int as Q } from './b.js' */\n${returns('Q')}` }, /^TS2459 /],
    ['an import type', { 'a.js': returns("import('./b.js').int") }, /^TS2694 /],
    ['a typedef', { 'a.js': `/** @typedef {import('./b.js').int} int */\n${returns('int')}` }, /^TS2694 /],
    ['a namespace import', { 'a.js': `import * as B from './b.js';\n${returns('B.int')}` }, /^TS2694 /],
    [
      'a third file',
      { 'a.js': `/** @import { int } from './c.js' */\n${returns('int')}`, 'c.js': "export * from './b.js';\n" },
      /^TS2305 /,
    ],
    [
      'an exported value of the same name',
      { 'a.js': `/** @import { int } from './b.js' */\n${returns('int')}`, 'b.js': 'export const int = 2;\n' },
      /^The module does not export this type/,
    ],
  ])('%s does not reach one', async (_, files, message) => {
    const report = await project({ 'b.js': mentions, ...files });
    expect(report.verified).toEqual([]);
    expect(messages(report)).toContainEqual(expect.stringMatching(message));
  });

  test('a module can export a type with the name of a numeric type', async () => {
    const files = { 'a.js': `/** @import { int } from './b.js' */\n${returns('int', "'a'")}` };
    const own = '/** @typedef {string} int */\nexport const x = 1;\n';
    expect((await project({ ...files, 'b.js': own })).verified).toEqual(['f']);
    expect((await project({ ...files, 'b.js': "export * from './c.js'; // int\n", 'c.js': own })).verified).toEqual([
      'f',
    ]);
  });

  test.each(['const', 'export const'])('%s can share the name of a numeric type', async (declare) => {
    expect((await check(`${declare} int = 2;\n${returns('int', 'int')}`, 'js')).verified).toEqual(['f']);
    const report = await check(`${declare} int = 0.5;\n${returns('int', 'int')}`, 'js');
    expect(report.verified).toEqual([]);
    expect(messages(report)).toEqual(['Conversion to int requires a safe integer']);
  });
});

describe('a value that shares the name of a type', () => {
  const spec = 'spec function isByte(v: bigint): boolean { return 0n <= v && v <= 255n; }\n';
  const alias = 'type Byte = bigint where isByte;\n';
  const constant = 'const Byte = 7n;\n';
  const helper = 'function Byte(): bigint { return 7n; }\n';

  test.each([
    ['constant before', constant + alias],
    ['constant after', alias + constant],
    ['function before', helper + alias],
    ['function after', alias + helper],
  ])('keeps a refinement: %s', async (_, declarations) => {
    const uses = `export function f(): Byte { return 300n; }
export function g(): bigint { const y: Byte = 300n; return y; }
function h(x: Byte): bigint { return x; }
export function k(): bigint { return h(300n); }
export function good(): Byte { return 255n; }
`;
    const report = await check(spec + declarations + uses, 'rts');
    expect(report.verified.filter((name) => name !== 'Byte')).toEqual(['isByte', 'h', 'good']);
    expect(messages(report)).toEqual([
      'Return type invariant failed: Byte',
      'Type invariant failed: Byte',
      'Precondition failed calling h',
    ]);
  });

  test('keeps a refinement named like its own predicate', async () => {
    const own = spec.replace('isByte', 'Byte') + alias.replace('isByte', 'Byte');
    const report = await check(own + 'export function f(): Byte { return 300n; }\n', 'rts');
    expect(report.verified).toEqual(['Byte']);
    expect(messages(report)).toEqual(['Return type invariant failed: Byte']);
  });

  test.each([
    ['ts', "import { type int, ensures } from '@rattlescript/core';\n"],
    ['js', "/** @import { int } from '@rattlescript/core' */\n"],
  ])('keeps an imported numeric type in .%s', async (ext, imported) => {
    const code = (value: string) =>
      ext === 'ts'
        ? `export function f(): int { ensures((r: number) => r === int); return ${value}; }\n`
        : `/** @returns {int}\n * @ensures result === int */\nexport function f() { return ${value}; }\n`;
    for (const start of [imported + 'const int = 2;\n', 'const int = 2;\n' + imported]) {
      expect(await check(start + code('int'), ext)).toEqual({ verified: ['f'], diagnostics: [] });
      const report = await check(start + code('0.5'), ext);
      expect(report.verified).toEqual([]);
      expect(messages(report)).toContain('Conversion to int requires a safe integer');
    }
  });

  test('is not used for the type in generated comments', async () => {
    const path = join(dir, 'shared.rts');
    writeFileSync(path, spec + constant + alias + 'export function f(x: Byte): Byte { return x; }\n');
    const { outputs } = await compile([path]);
    expect(outputs[0]!.javascript).toContain('@param {bigint} x');
  });
});
