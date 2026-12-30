import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, join } from 'node:path';
import ts from 'typescript';
import { afterAll, expect, test, vi } from 'vitest';
import { watch } from '../packages/cli/src/watch.js';
import { loadProject, type ProjectSettings } from '../packages/core/src/project.js';
import { compile, suggestProperties, verify, verifyWithTests, type Options } from '../packages/core/src/verify.js';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'verifyscript-extensions-')));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let id = 0;

function write(files: Record<string, string>) {
  const dir = join(root, String(++id));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  return dir;
}

const config = (compilerOptions: object = {}) =>
  JSON.stringify({
    compilerOptions: {
      target: 'es2022',
      module: 'nodenext',
      types: [],
      allowJs: true,
      outDir: 'out',
      ...compilerOptions,
    },
  });

function load(files: Record<string, string>, settings: ProjectSettings = {}, options: object = {}) {
  const dir = write({ 'package.json': '{"type":"module"}', 'tsconfig.json': config(options), ...files });
  return { dir, ...loadProject([], { project: dir, ...settings }) };
}

async function check(files: Record<string, string>, options: object = {}, settings: Options = {}) {
  const { files: inputs, compilerOptions, dir } = load(files, {}, options);
  const report = await verify(inputs, { compilerOptions, ...settings });
  const messages = report.diagnostics.map((d) => basename(d.file) + ': ' + d.message);
  return { dir, verified: report.verified.toSorted(), messages };
}

const typed = (name: string, value: string, claim = value) =>
  `/** @ensures result === ${claim} */\nexport function ${name}(): bigint { return ${value}; }\n`;
const plain = (name: string, value: string, claim = value) =>
  `/** @returns {bigint} @ensures result === ${claim} */\nexport function ${name}() { return ${value}; }\n`;
const extensions = ['.ts', '.mts', '.cts', '.js', '.mjs', '.cjs'];
const source = (extension: string) => (extension.endsWith('ts') ? typed : plain);

test.each(extensions)('checks a named %s file', async (extension) => {
  const dir = write({
    ['good' + extension]: source(extension)('good', '1n'),
    ['bad' + extension]: source(extension)('bad', '1n', '2n'),
  });
  expect((await verify([join(dir, 'good' + extension)])).verified).toEqual(['good']);
  const bad = join(dir, 'bad' + extension);
  const report = await verify([bad]);
  expect(report).toMatchObject({
    verified: [],
    diagnostics: [{ file: bad, line: 1, message: 'Postcondition failed' }],
  });
});

test('a project includes all of them, and --isolated takes the JavaScript ones', () => {
  const files = Object.fromEntries(extensions.map((e) => ['f' + e.slice(1) + e, source(e)('f', '1n')]));
  const names = (settings: ProjectSettings) =>
    load(files, settings)
      .files.map((file) => extname(file))
      .toSorted();
  expect(names({})).toEqual(extensions.toSorted());
  expect(names({ only: '.js' })).toEqual(['.cjs', '.js', '.mjs']);
});

// Compile as tsc does, so that Node runs the files that the checked imports name.
function build(dir: string) {
  const { fileNames, options } = ts.getParsedCommandLineOfConfigFile(
    join(dir, 'tsconfig.json'),
    {},
    {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic: () => {},
    },
  )!;
  const program = ts.createProgram(fileNames, options);
  program.emit();
}
const run = (dir: string, expression: string, file = 'main.mjs') =>
  execFileSync(
    process.execPath,
    ['--input-type=module', '-e', `import * as m from ${JSON.stringify('./out/' + file)}; console.log(${expression})`],
    { cwd: dir, encoding: 'utf8' },
  ).trim();

const main = (value: string) =>
  "import { a } from './math.js';\nimport { b } from './math.mjs';\nimport { c } from './math.cjs';\n" +
  typed('sum', 'a() * 100n + b() * 10n + c()', value);
const math = { 'math.ts': typed('a', '1n'), 'math.mts': typed('b', '2n'), 'math.cts': typed('c', '3n') };

test('each specifier means the file that TypeScript and Node load', async () => {
  const good = await check({ ...math, 'main.mts': main('123n') });
  expect(good).toMatchObject({ verified: ['a', 'b', 'c', 'sum'], messages: [] });
  build(good.dir);
  expect(run(good.dir, 'm.sum()')).toBe('123n');
  const bad = await check({ ...math, 'main.mts': main('321n') });
  expect(bad).toMatchObject({ verified: ['a', 'b', 'c'], messages: ['main.mts: Postcondition failed'] });
}, 60_000);

test('a CommonJS module imports another one', async () => {
  const use = "import { c } from './math.cjs';\n" + typed('twice', 'c() * 2n', '6n');
  const { dir, ...report } = await check({ 'math.cts': math['math.cts'], 'main.cts': use });
  expect(report).toEqual({ verified: ['c', 'twice'], messages: [] });
  build(dir);
  expect(run(dir, 'm.twice()', 'main.cjs')).toBe('6n');
});

test('JavaScript modules import each other', async () => {
  const use = "import { b } from './math.mjs';\n" + plain('twice', 'b() * 2n', '4n');
  expect(await check({ 'math.mjs': plain('b', '2n'), 'main.mjs': use })).toMatchObject({
    verified: ['b', 'twice'],
    messages: [],
  });
  const wrong = await check({ 'math.mjs': plain('b', '3n'), 'main.mjs': use });
  expect(wrong).toMatchObject({ verified: ['b'], messages: ['main.mjs: Postcondition failed'] });
});

const use = (specifier: string) => `import { b } from '${specifier}';\n` + typed('f', 'b()', '2n');
test.each<[string, Record<string, string>, object]>([
  // TypeScript reads math.mts and Node loads math.mjs.
  [
    'another implementation',
    { 'math.mts': typed('b', '2n'), 'math.mjs': plain('b', '3n'), 'main.mts': use('./math.mjs') },
    {},
  ],
  [
    'an alias',
    { 'lib/math.mts': typed('b', '2n'), 'lib/math.mjs': plain('b', '3n'), 'main.mts': use('@/math.mjs') },
    { paths: { '@/*': ['./lib/*'] } },
  ],
  ['a suffix', { 'math.web.mts': typed('b', '2n'), 'main.mts': use('./math.mjs') }, { moduleSuffixes: ['.web', ''] }],
  // Only math.js can mean math.ts.
  ['another module format', { 'math.ts': typed('b', '2n'), 'main.mts': use('./math.mjs') }, {}],
])('rejects an import that means %s', async (_, files, options) => {
  const { verified, messages } = await check(files, options);
  expect(verified).not.toContain('f');
  expect(messages.join('\n')).toMatch(/main\.mts: (?:Ambiguous|TS2307)/);
});

test('an import means the script beside a declaration', async () => {
  const files = { 'math.d.mts': 'export function b(): bigint;', 'math.mjs': plain('b', '3n') };
  expect(await check({ ...files, 'main.mts': use('./math.mjs') })).toMatchObject({
    verified: ['b'],
    messages: ['main.mts: Postcondition failed'],
  });
});

test('an alias can name the exact TypeScript file', async () => {
  const files = { 'lib/math.mts': typed('b', '2n'), 'lib/math.ts': typed('b', '3n'), 'main.mts': use('@/math.mts') };
  const options = { paths: { '@/*': ['./lib/*'] }, allowImportingTsExtensions: true, noEmit: true };
  const { compilerOptions, dir } = load(files, {}, options);
  expect(await verify([join(dir, 'main.mts')], { compilerOptions })).toEqual({ verified: ['b', 'f'], diagnostics: [] });
});

// As declared by @types/node.
const node = 'declare var module: any;\ndeclare var exports: any;\ndeclare function require(id: string): any;\n';
test.each([
  ['cjs', plain('f', '1n').replace('export ', '') + 'module.exports = { f };'],
  ['cjs', plain('f', '1n').replace('export ', '') + 'exports.f = f;'],
  ['cjs', "const other = require('./other.cjs');\n" + plain('f', '1n')],
  ['cjs', plain('f', "require('./other.cjs').one", '1n')],
  ['cjs', "require('./other.cjs');\n" + plain('f', '1n')],
  ['cts', "import other = require('./other.cjs');\n" + typed('f', '1n')],
  ['cts', typed('f', '1n').replace('export ', '') + 'export = f;'],
  ['cts', typed('f', "require('./other.cjs').one", '1n')],
  ['cts', "const other = require('./other.cjs');\n" + typed('f', '1n')],
  ['cts', typed('f', '1n') + 'module.exports = { f: () => 2n };'],
])('rejects unmodelled CommonJS in .%s: %s', async (extension, code) => {
  const dir = write({ ['f.' + extension]: code, 'node.d.ts': node, 'other.cjs': 'exports.one = 2n;' });
  const file = join(dir, 'f.' + extension);
  for (const module of [ts.ModuleKind.ESNext, ts.ModuleKind.NodeNext])
    for (const inputs of [[file], [file, join(dir, 'node.d.ts')]]) {
      const report = await verify(inputs, { compilerOptions: { module, configFilePath: join(dir, 'tsconfig.json') } });
      expect(report.diagnostics.map((d) => d.file)).toContain(file);
      expect(report.verified).toEqual([]);
    }
  if (extension === 'cts') return;
  const isolated = await verify([file], { isolated: true });
  expect(isolated).toMatchObject({ verified: [], diagnostics: [{ message: /^CommonJS require and module\.exports/ }] });
});

test('isolated mode accepts .mjs and .cjs', async () => {
  const code = "import { x } from 'somewhere';\nx.require();\n" + plain('f', '1n') + 'x();';
  for (const name of ['f.mjs', 'f.cjs']) {
    const file = join(write({ [name]: code }), name);
    expect((await verify([file], { isolated: true })).verified).toEqual(['f']);
    writeFileSync(file, code.replace('return 1n', 'return 2n'));
    const { diagnostics } = await verify([file], { isolated: true });
    expect(diagnostics).toMatchObject([{ file, message: 'Postcondition failed' }]);
  }
});

const box = 'export class Box {\n  /** @type {int} */\n  size = 0;\n';
const reader = `export class Reader {
  /**
   * @param {Box} box
   * @returns {int}
   * @requires 0 <= box.size
   * @ensures result >= 0
   */
  read(box) { return box.size; }
}
`;
test('isolated methods read the classes of .mjs modules', async () => {
  for (const imported of ["import { Box } from './Box.mjs';\n", '']) {
    const dir = write({ 'Box.mjs': box + '}', 'Reader.mjs': imported + reader });
    const file = join(dir, 'Reader.mjs');
    expect(await verify([file], { isolated: true })).toEqual({ verified: ['Reader.read'], diagnostics: [] });
    // A getter can return another value on each read.
    writeFileSync(join(dir, 'Box.mjs'), box.replace('size = 0;', 'n = 0;\n  get size() { return this.n--; }') + '}');
    expect((await verify([file], { isolated: true })).verified).toEqual([]);
  }
});

const counter = readFileSync('examples/classes/counter.ts', 'utf8');
const overflow = '0 <= step && step <= this.limit - this.count';
test.each(['mts', 'cts'])(
  'checks classes in .%s',
  async (extension) => {
    const file = join(write({ ['counter.' + extension]: counter }), 'counter.' + extension);
    const report = await verify([file]);
    expect(report.diagnostics).toEqual([]);
    expect(report.verified).toContain('Counter.increment');
    expect(counter).toContain(overflow);
    writeFileSync(file, counter.replace(overflow, '0 <= step').replace(/^\/\*\* @invariant.*\n/m, ''));
    const { diagnostics } = await verify([file]);
    expect(diagnostics).toContainEqual(
      expect.objectContaining({ file, line: 13, message: 'Unsafe integer arithmetic' }),
    );
  },
  60_000,
);

const sensor = 'interface Sensor {\n  /** @range 0 10 */\n  readonly level: number;\n}\n';
const level = (bound: number) =>
  `/** @ensures 0 <= result && result <= ${bound} */\nexport function level(s: Sensor): number { return s.level; }\n`;
test.each(['.d.ts', '.d.mts', '.d.cts'])('reads contracts from a %s file', async (extension) => {
  const files = { ['sensor' + extension]: sensor, 'pack.d.ts': `/// <reference path="./sensor${extension}" />\n` };
  const mode = { numericMode: 'safe-integer' } as const;
  expect(await check({ ...files, 'a.mts': level(10) }, {}, mode)).toMatchObject({ verified: ['level'], messages: [] });
  expect((await check({ ...files, 'a.mts': level(9) }, {}, mode)).messages).toEqual(['a.mts: Postcondition failed']);
  const dir = write({ ...files, 'a.ts': level(10) });
  const [use, pack, index] = ['a.ts', 'sensor' + extension, 'pack.d.ts'].map((name) => join(dir, name));
  const approve = async (contracts: string[], input = pack!) =>
    (await verify([use!, input], { ...mode, approvedContracts: contracts })).verified;
  expect(await approve(['es', pack!])).toEqual(['level']);
  expect(await approve(['es'])).toEqual([]);
  // A referenced file is loaded and approved with the one that names it.
  expect(await approve(['es', index!], index)).toEqual(['level']);
});

test('build writes the extension that TypeScript writes', async () => {
  const dir = write({
    'package.json': '{"type":"module"}',
    'one.vts': 'export function one(): bigint ensures result === 1n; { return 1n; }',
    'two.ts': 'export const two = 2;',
  });
  const names: string[] = [];
  const options = { outDir: dir, declaration: true, module: ts.ModuleKind.NodeNext, types: [] };
  ts.createProgram([join(dir, 'two.ts')], options).emit(undefined, (name) => names.push(basename(name)));
  expect(names.toSorted()).toEqual(['two.d.ts', 'two.js']);
  expect((await compile([join(dir, 'one.vts')])).outputs).toMatchObject([{ name: 'one' }]);
  for (const name of ['a.ts', 'a.mts', 'a.cts', 'a.mjs'])
    await expect(compile([join(dir, name)])).rejects.toThrow('Build expects .vts source files');
});

test('generated tests import .mts files', async () => {
  const dir = write({ 'f.mts': typed('f', '1n', '2n') });
  const output = join(dir, 'f.test.mjs');
  const { tests } = await verifyWithTests([join(dir, 'f.mts')], output);
  expect(tests).toContain('"./f.mts"');
  writeFileSync(output, tests!);
  expect(() => execFileSync(process.execPath, [output], { stdio: 'pipe' })).toThrow(/Command failed/);
  writeFileSync(join(dir, 'f.mts'), typed('f', '2n'));
  execFileSync(process.execPath, [output], { stdio: 'pipe' });
});

test('property suggestions accept .mjs and reject TypeScript', async () => {
  const dir = write({ 'f.mjs': plain('f', '1n') });
  expect(await suggestProperties(join(dir, 'f.mjs'))).toEqual([]);
  await expect(suggestProperties(join(dir, 'f.mts'))).rejects.toThrow('Property suggestions require JavaScript');
});

test('watch follows ./math.mjs to math.mts', async () => {
  const dir = write({ 'math.mts': typed('b', '2n'), 'main.mts': use('./math.mjs') });
  const exitCode = process.exitCode;
  const stop = new AbortController();
  using log = vi.spyOn(console, 'log').mockImplementation(() => {});
  using _error = vi.spyOn(console, 'error').mockImplementation(() => {});
  const printed = (line: string) =>
    vi.waitFor(() => expect(log.mock.calls.map(([text]) => text)).toContain(line), 20000);
  const done = expect(watch(() => loadProject([join(dir, 'main.mts')]), {}, [], stop.signal)).rejects.toThrow(
    'aborted',
  );
  try {
    await printed('2 verified, 0 diagnostics');
    writeFileSync(join(dir, 'math.mts'), typed('b', '3n'));
    await printed('1 verified, 1 diagnostics');
  } finally {
    stop.abort();
    await done;
    process.exitCode = exitCode;
  }
}, 60_000);
