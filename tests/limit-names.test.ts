import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/index.js';

const dir = mkdtempSync(join(tmpdir(), 'rattlescript-limits-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let count = 0;
function fixture(source: string, extension = '.js') {
  const file = join(dir, `limits${count++}${extension}`);
  writeFileSync(file, source);
  return file;
}
writeFileSync(join(dir, 'lib.js'), 'export const Int32 = { MAX_VALUE: 5 };\nexport default Int32;\n');

const confused = (name = 'Int32') =>
  `The name ${name} would be confused with the contract limits ${name}.MIN_VALUE and ${name}.MAX_VALUE`;
const widths = [8, 16, 32, 64];
const names = [...widths.flatMap((n) => [`Int${n}`, `Uint${n}`]), 'Float16', 'Float32', 'Float64'];

// Each contract holds for the built-in limit and fails for a user's `Int32`.
const tags = '/** @returns {number}\n * @ensures result === Int32.MAX_VALUE */\n';
const body = '{ return 2147483647; }';
const js = `${tags}export function f() ${body}\n`;
const method = `export class C {\n${tags}m() ${body}\n}\n`;
const ts = `/** @ensures result === Int32.MAX_VALUE */\nexport function f(): number ${body}\n`;
const tsMethod = `export class C {\n/** @ensures result === Int32.MAX_VALUE */\nm(): number ${body}\n}\n`;
const rts = `export function f(): number ensures result === Int32.MAX_VALUE; ${body}\n`;

async function rejects(files: string[], isolated = false, name = 'Int32') {
  const report = await verify(files, { isolated });
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.map((d) => d.message)).toContain(confused(name));
}

test('the limits need no declaration', async () => {
  for (const source of [js, method])
    for (const isolated of [false, true])
      expect((await verify([fixture(source)], { isolated })).diagnostics).toEqual([]);
  for (const source of [ts, tsMethod]) expect((await verify([fixture(source, '.ts')])).diagnostics).toEqual([]);
  expect((await verify([fixture(rts, '.rts')])).diagnostics).toEqual([]);
});

test.each([
  'class Int32 { static MAX_VALUE = 5; }',
  'function Int32() {}',
  'function Int32() {}\nInt32.MAX_VALUE = 5;',
  "import { Int32 } from './lib.js';",
  "import Int32 from './lib.js';",
  "import * as Int32 from './lib.js';",
  'const Int32 = { MAX_VALUE: 5 };',
  'const { Int32 } = { Int32: { MAX_VALUE: 5 } };',
])('rejects %s in JavaScript and TypeScript', async (own) => {
  for (const source of [js, method])
    for (const isolated of [false, true]) await rejects([fixture(own + '\n' + source)], isolated);
  for (const source of [ts, tsMethod]) await rejects([fixture(own + '\n' + source, '.ts')]);
});

test.each([
  'enum Int32 { MAX_VALUE = 5 }',
  'namespace Int32 { export const MAX_VALUE = 5; }',
  'import Int32 = Other.Int32;',
  'declare const Int32: { MAX_VALUE: 5 };',
  'declare global { const Int32: { MAX_VALUE: 5 } }',
])('rejects %s in TypeScript', async (own) => {
  for (const source of [ts, tsMethod]) await rejects([fixture(own + '\n' + source, '.ts')]);
});

test('rejects a local name, a global property and the name of the checked function', async () => {
  for (const source of [
    js.replace('{ return 2', '{ const Int32 = 5; return 2'),
    js.replace('f()', 'Int32()'),
    // TypeScript and JavaScript read a property of the global object by its bare name.
    'globalThis.Int32 = { MAX_VALUE: 5 };\n' + js,
    'function install() { window.Int32 = { MAX_VALUE: 5 }; }\n' + js,
    // The limit is still read with a space before the dot.
    'function Int32() {}\n' + js.replace('Int32.', 'Int32 .'),
  ])
    for (const isolated of [false, true]) await rejects([fixture(source)], isolated);
});

test.each([
  'function Int32(): number { return 1; }',
  'spec function Int32(): boolean { return true; }',
  'class Int32 {}',
  'enum Int32 { MAX_VALUE = 5 }',
  "import { Int32 } from './lib.rts';",
  'const Int32 = 5;',
])('rejects %s in a native file', async (own) => {
  writeFileSync(join(dir, 'lib.rts'), 'export spec function Int32(): boolean { return true; }');
  const file = fixture(rts + own, '.rts');
  await rejects([file]);
  // The position is that of the source before its clauses are rewritten.
  const [diagnostic] = (await verify([file])).diagnostics;
  expect(diagnostic).toMatchObject({ file, line: 2, column: own.indexOf('Int32') + 1 });
});

test('rejects every limit name', async () => {
  for (const name of names)
    for (const isolated of [false, true])
      await rejects([fixture(`function ${name}() {}\n` + js.replaceAll('Int32', name))], isolated, name);
});

test('rejects a global value from a declaration file', async () => {
  for (const own of [
    'declare const Int32: { readonly MAX_VALUE: 5 };',
    'declare enum Int32 { MAX_VALUE = 5 }',
    'export {};\ndeclare global { class Int32 { static MAX_VALUE: 5 } }',
  ]) {
    const globals = fixture(own, '.d.ts');
    await rejects([fixture(js), globals]);
    await rejects([fixture(js), globals], true);
    await rejects([fixture(rts, '.rts'), globals]);
    await rejects([fixture(`/// <reference path="${globals}" />\n${ts}`, '.ts')]);
  }
  // An export of a module and a type are not values in scope.
  for (const other of ['export declare const Int32: { MAX_VALUE: 5 };', 'interface Int32 { MAX_VALUE: 5 }'])
    for (const isolated of [false, true])
      expect((await verify([fixture(js), fixture(other, '.d.ts')], { isolated })).verified).toEqual(['f']);
});

test('rejects an imported class whose invariant uses its own Int32', async () => {
  const dependency = (own: string) =>
    fixture(`${own}
/** @invariant this.x <= Int32.MAX_VALUE */
export class B {
  /** @type {number} */ x = 0;
}`);
  const user = (path: string) =>
    fixture(`import { B } from '${'./' + path.split(/[\\/]/).at(-1)}';
export class D {
  /** @param {B} b
   * @returns {number}
   * @ensures result <= Int32.MAX_VALUE */
  n(b) { return b.x; }
}`);
  expect((await verify([user(dependency(''))], { isolated: true })).verified).toEqual(['D.n']);
  await rejects([user(dependency('function Int32() {}\nInt32.MAX_VALUE = 5;'))], true);
});

test('allows the names where no contract can use a limit', async () => {
  const own = `/** @param {number} Int32\n * @returns {number}\n * @requires Int32 > 1\n * @ensures result > 1 */
export function f(Int32) { return Int32; }`;
  for (const isolated of [false, true]) expect((await verify([fixture(own)], { isolated })).diagnostics).toEqual([]);
});
