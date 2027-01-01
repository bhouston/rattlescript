import ts from 'typescript';
import { exportClauses } from '../packages/core/src/jsdoc.js';
import { watchCLI } from './watch-cli.js';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test, vi } from 'vitest';
import { verify, verifyWithTests } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-obligations-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let index = 0;
function fixture(code: string, suffix = '.js') {
  const path = join(dir, ++index + suffix);
  writeFileSync(path, code);
  return path;
}
const messages = async (path: string, isolated = false) =>
  (await verify([path], { isolated })).diagnostics.map((d) => `${d.line}:${d.column} ${d.message}`);

const types = ' * @param {number} x\n * @returns {number}\n';
const body = 'export function f(x) { return -1; }\n';
const ordinary = 'is ignored in an ordinary comment. Use a JSDoc comment that starts with /**';

test('checks ordinary comments against the declaration and keeps native syntax separate', async () => {
  const typed = `/**\n${types} */\n${body}`;
  for (const [comment, position] of [
    ['// @ensures result > 0\n', '1:13'],
    ['/* @ensures result > 0 */\n', '1:13'],
    ['/*\n * @ensures result > 0\n */\n', '2:13'],
  ])
    expect(await messages(fixture(comment + typed))).toEqual([`${position} Postcondition failed`]);
  const verified = `/**\n${types} * @ensures result < 0\n */\n${body}`;
  expect(await messages(fixture('// @ensures result > 0\n' + verified), true)).toHaveLength(1);
  const native = 'export function f(x: bigint): bigint { return -1n; }';
  expect(await messages(fixture('/* @ensures result > 0n */\n' + native, '.vts'))).toEqual([
    `1:4 Contract tag @ensures ${ordinary}`,
  ]);
  expect(await messages(fixture('/** @ensure result > 0n */\n' + native, '.vts'))).toEqual([
    '1:5 Unknown contract tag @ensure. Did you mean @ensures?',
  ]);
});

test('keeps prose, strings and commented-out JSDoc', async () => {
  const source = `// @require https://example.com/lib.js\n// /**\n//  * @ensures result > 0\n//  */\n// See @ensures below.\n/**\n * @required\n${types} * @ensures result < 0\n */\n`;
  expect(await messages(fixture(source + body))).toEqual([]);
  expect(await messages(fixture(source + body), true)).toEqual([]);
  const native = 'export function f(): string ensures result === "// @ensures no"; { return "// @ensures no"; }';
  expect(await messages(fixture(native, '.vts'))).toEqual([]);
});

test.each(['// @ensure false', '/* @ensueres false */', '//@ensurse false', '/* @requiers false */'])(
  'reports the ordinary contract typo %s',
  async (comment) => {
    const code = comment + '\n/**\n' + types + ' * @ensures result < 0\n */\n' + body;
    for (const isolated of [false, true]) {
      const report = await verify([fixture(code)], { isolated });
      expect(report.verified).toEqual([]);
      expect(report.diagnostics).toEqual([
        expect.objectContaining({
          line: 1,
          column: comment.indexOf('@') + 1,
          message: expect.stringContaining('Unknown contract tag'),
        }),
      ]);
    }
  },
);

test('reports a contract tag with one wrong letter', async () => {
  for (const tag of ['enssures', 'ensurez', 'ensurse', 'ensure', 'ensurEsx'])
    expect(await messages(fixture(`/**\n${types} * @${tag} result > 0\n */\n${body}`))).toEqual([
      `4:4 Unknown contract tag @${tag}. Did you mean @ensures?`,
    ]);
});

test('reports a misspelled method tag once in either mode', async () => {
  const path = fixture(`export class C {
  /** @ensurs result === 1
   * @returns {number}
   * @ensures result === 1 */
  m() { return 1; }
}`);
  const report = await verifyWithTests([path], join(dir, 'generated.js'));
  expect(report.generation.reasons).toEqual([{ diagnostic: 0, reason: 'not-postcondition' }]);
  for (const isolated of [false, true])
    expect(await messages(path, isolated)).toEqual(['2:7 Unknown contract tag @ensurs. Did you mean @ensures?']);
});

test('reports a misspelled field permission', async () => {
  const method = (tag: string, y: string) =>
    `export class B {\n  constructor() { this.x = 0; this.y = 0; }\n  /** @param {number} v\n   * @returns {void}\n   * @${tag} this.x\n   * @ensures Object.is(this.x, v) */\n  m(v) { this.x = v; ${y} }\n}`;
  expect(await messages(fixture(method('writes', '')))).toEqual([]);
  expect(await messages(fixture(method('write', 'this.y = v;')))).toEqual([
    '5:6 Unknown contract tag @write. Did you mean @writes?',
  ]);
});

test('does not read a binding named Int32 as the contract limits', async () => {
  const signature = 'export function f(Int32: { readonly MAX_VALUE: number }): number';
  const confused = 'The name Int32 would be confused with the contract limits Int32.MIN_VALUE and Int32.MAX_VALUE';
  expect(
    await messages(fixture(`/** @ensures result === Int32.MAX_VALUE */\n${signature} { return 2147483647; }`, '.ts')),
  ).toEqual(['2:19 ' + confused]);
  expect(
    await messages(fixture(`${signature} ensures result === Int32.MAX_VALUE; { return 2147483647; }`, '.vts')),
  ).toEqual(['1:19 ' + confused]);
  const limit = '/** @ensures result === Int32.MAX_VALUE */\nexport function f(): number { return 2147483647; }';
  expect(await messages(fixture(limit, '.ts'))).toEqual([]);
});

test('never drops a file whose name is reserved for a rewritten class', async () => {
  const typescript = fixture(
    'export class A { x: number = 1;\n /** @ensures result === 1 */\n m(): number { return 1; } }',
    '.ts',
  );
  const other = typescript + '.js';
  writeFileSync(other, 'export class B {\n /** @returns {number}\n * @ensures result === 1 */\n m() { return -1; } }');
  await expect(verify([typescript, other])).rejects.toThrow('Reserved compiler path already exists');
});

test('an interrupted watch exits with the status of the last run', async () => {
  const file = fixture(`/**\n${types} * @ensures result > 0\n */\n${body}`);
  const { child, interrupt } = watchCLI(file);
  let output = '';
  let errors = '';
  child.stderr.on('data', (data) => (errors += data));
  child.stdout.on('data', (data) => (output += data));
  try {
    await vi.waitFor(() => expect(output, errors).toMatch(/Watching for changes/), { timeout: 30000, interval: 50 });
    expect(await interrupt()).toEqual([1, null]);
  } finally {
    child.kill('SIGKILL');
  }
}, 60000);

test.each(['ts', 'js', 'isolated'])('reads attached contract spelling in %s', async (mode) => {
  const ts = mode === 'ts';
  const source = (tag: string, goal: string) =>
    `/**\n${types} * @Requires: x > 0\n * @${tag} ${goal}\n */\nexport function f(x${ts ? ': number' : ''}) { return x; }`;
  const check = (text: string) => verify([fixture(text, ts ? '.ts' : '.js')], { isolated: mode === 'isolated' });
  for (const tag of ['Ensures', 'ensures:', 'ENSURES :']) {
    const good = await check(source(tag, 'result > 0'));
    expect(good.verified).toEqual(['f']);
    expect(good.warnings?.map((w) => w.tag)).toEqual(['Requires', tag.split(/[: ]/)[0]]);
    expect(good.warnings?.[0]).toMatchObject({
      line: 4,
      column: 4,
      message: 'Use lowercase @requires without a colon instead of @Requires:',
    });
    if (tag === 'ensures:') expect(good.warnings?.[1]?.message).toBe('Remove the colon after @ensures');
    const bad = await check(source(tag, 'result < 0'));
    expect(bad.warnings?.length).toBe(2);
    expect(bad.verified).toEqual([]);
    expect(bad.diagnostics[0]).toMatchObject({
      line: 5,
      message: 'Postcondition failed',
      counterexample: expect.any(Object),
    });
  }
  expect((await check(source('Ensure:', 'result < 0'))).verified).toEqual([]);
});

test('only suggests spelling changes for VerifyScript tags in mixed JSDoc', async () => {
  const path = fixture(`/**
 * @param {boolean} n
 * @projectLabel
 * @Ensures: result === n
 */
export function keep(n) { return n; }

/** @setSelection: Move the cursor. */
function move() {}
/** @option: Hide the cursor. */
function hide() {}`);
  const report = await verify([path], { isolated: true });
  expect(report.verified).toEqual(['keep']);
  expect(report.diagnostics).toEqual([]);
  expect(report.warnings?.map((w) => w.tag)).toEqual(['Ensures']);
});

test('keeps label colons, colons in expressions and JSDoc in strings out of formatting warnings', async () => {
  const report = await verify([
    fixture(
      `/** @ensures positive: result === (x ? 1 : 0) */
export function f(x: boolean): number { return x ? 1 : 0; }
/** @ensures true */
export function g(): string { return '/** @Ensures: false */'; }`,
      '.ts',
    ),
  ]);
  expect(report.diagnostics).toEqual([]);
  expect(report.warnings).toBeUndefined();
});

test.each([
  '//@ensures result === x',
  '/*@ensures result === x */',
  '// @ensures result === x',
  '/* @ensures result === x */',
  '/** @requires x === x */\n/** @ensures result === x */',
  '// @requires x === x\n// @ensures result === x',
])('checks adjacent comments %s', async (source) => {
  const tsBody = '\nexport function f(x: string): string { return x; }';
  const jsBody = '\n/** @param {string} x\n * @returns {string} */\nexport function f(x) { return x; }';
  for (const [ext, fn, project] of [
    ['.ts', tsBody, false],
    ['.js', jsBody, false],
    ['.js', jsBody, true],
  ] as const) {
    const path = fixture(source + fn, ext);
    const good = await verify([path], { isolated: project });
    expect(good.diagnostics).toEqual([]);
    expect(good.verified).toEqual(['f']);
    const bad = fixture(source.replace('result === x', 'result !== x') + fn, ext);
    const report = await verify([bad], { isolated: project });
    const before = source.slice(0, source.indexOf('result')).split('\n');
    expect(report.verified).toEqual([]);
    expect(report.diagnostics).toEqual([
      expect.objectContaining({
        file: bad,
        line: before.length,
        column: before.at(-1)!.length + 1,
        message: 'Postcondition failed',
        counterexample: expect.any(Object),
      }),
    ]);
  }
});

test('an ordinary contract cannot activate a type or a second tag', async () => {
  for (const comment of [
    '// @ensures result > 0 @param {string} x',
    '/* @ensures result > 0 @trusted */',
    '// @ensures false */ throw 1; /*',
  ]) {
    expect(await messages(fixture(comment + '\n/**\n' + types + ' */\n' + body))).toContain(
      '1:4 Contract tag @ensures ' + ordinary,
    );
  }
});

test('every clause survives joining into a typed JSDoc', async () => {
  const source =
    '// @requires x > 0\n/* @ensures result > 0 */\n/**\n' +
    types +
    ' * @ensures result === x\n */\nexport function f(x) { return x; }';
  expect((await verify([fixture(source)])).verified).toEqual(['f']);
  expect(await messages(fixture(source.replace('result > 0', 'result < 0')))).toEqual(['2:13 Postcondition failed']);
});

test('compact clauses preserve original columns even after a second clause', async () => {
  const code = '/*@requires true */ /*@ensures result !== x */ export function f(x:string):string {return x;}';
  expect(await messages(fixture(code, '.ts'))).toEqual([`1:${code.indexOf('result') + 1} Postcondition failed`]);
});

test('compact comments map both host and compiler file names on Windows', () => {
  const input = ts.createSourceFile(
    'C:/src/check.ts',
    '//@ensures false\nexport function f() {}',
    ts.ScriptTarget.ES2022,
    true,
  );
  const path = 'C:\\src\\check.ts';
  const moved = exportClauses(input, path)!;
  for (const file of [input.fileName, path, 'C:/src/other.ts']) {
    const diagnostic = { file, line: 1, column: 13, message: 'Postcondition failed' };
    expect(moved.back(diagnostic)).toEqual({ ...diagnostic, column: file.endsWith('other.ts') ? 13 : 12 });
  }
});

test('a path at the start of a JSDoc line is prose', async () => {
  const code = `/**
 * The page uses the same limit, see
 * @/config/limits for the server.
 */
export const LIMIT = 10;

/**
 * @param {number} value
 * @ensures result <= 10 || Number.isNaN(result)
 */
export function limited(value) {
  return Math.min(value, LIMIT);
}`;
  const good = await verify([fixture(code)]);
  expect(good.diagnostics).toEqual([]);
  expect(good.verified).toEqual(['limited']);
  const bad = await verify([fixture(code.replace('<= 10', '< 10').replace('@/config', '@/ensures'))]);
  expect(bad.diagnostics[0]).toMatchObject({
    line: 9,
    column: 13,
    message: 'Postcondition failed',
    counterexample: expect.any(Object),
  });
});
