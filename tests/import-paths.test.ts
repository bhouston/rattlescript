import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import ts from 'typescript';
import { afterAll, expect, test } from 'vitest';
import { createVerificationSession, loadProject, verify } from '../packages/core/src/index.js';

// Imports without a file extension. The file that TypeScript reads must be the only one that can run.
const root = mkdtempSync(join(tmpdir(), 'verifyscript-paths-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let count = 0;
type Files = Record<string, string>;
async function check(files: Files, options: object = {}, type = 'module', contractsOnly = false) {
  const dir = join(root, String(++count));
  const compilerOptions = { target: 'es2022', module: 'esnext', moduleResolution: 'bundler', types: [], ...options };
  const all = {
    'package.json': JSON.stringify({ type }),
    'tsconfig.json': JSON.stringify({ compilerOptions }),
    ...files,
  };
  for (const [name, text] of Object.entries(all)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  const project = loadProject([join(dir, 'src/a.ts')]);
  const report = await verify(project.files, { ...project, contractsOnly });
  return {
    dir,
    verified: report.verified.toSorted(),
    messages: report.diagnostics.map((d) => d.message.replaceAll(dir + '/', '')),
  };
}
const id = (value: number) =>
  `/** @ensures result === ${value} */\nexport function id(): number { return ${value}; }\n`;
const js = 'export function id() { return 2; }\n';
const use = (path: string, value = 1) =>
  `import { id } from '${path}';\n/** @ensures result === ${value} */\nexport function f(): number { return id(); }\n`;

test('the example of issue 384', async () => {
  const report = await check({
    'src/a.ts': `import { half } from './b';

/** @ensures result >= 0 */
export function positive(x: number): number {
  return x > 0 ? x : 0;
}
export const quarter = (x: number): number => half(half(x));`,
    'src/b.ts': 'export function half(x: number): number {\n  return x / 2;\n}',
  });
  expect(report).toMatchObject({ verified: ['half', 'positive', 'quarter'], messages: [] });
});

test.each([
  ['./b', 'src/b.ts'],
  ['./b', 'src/b.tsx'],
  ['./b', 'src/b/index.ts'],
  ['./b', 'src/b/index.tsx'],
  ['./b/index', 'src/b/index.ts'],
  ['./b/', 'src/b/index.ts'],
  ['./b.config', 'src/b.config.ts'],
  ['../b', 'b.ts'],
  ['.', 'src/index.ts'],
  ['./', 'src/index.ts'],
  ['../lib', 'lib/index.ts'],
  ['./b', 'src/b.js'],
])('%s means %s', async (path, file) => {
  const target = file.endsWith('.js') ? id(1).replace(': number', '') : id(1);
  const files = { 'src/a.ts': use(path), [file]: target };
  expect(await check(files, { jsx: 'react-jsx' })).toMatchObject({ verified: ['f', 'id'], messages: [] });
  const wrong = await check({ ...files, 'src/a.ts': use(path, 2) }, { jsx: 'react-jsx' });
  expect(wrong).toMatchObject({ verified: ['id'], messages: ['Postcondition failed'] });
});

test('.. means the index file of the parent folder', async () => {
  const files = { 'src/a.ts': "export * from './deep/c';", 'src/deep/c.ts': use('..'), 'src/index.ts': id(1) };
  expect(await check(files)).toMatchObject({ verified: ['f', 'id'], messages: [] });
});

// Every tool looks for a file first, so a folder with source code does not matter.
test('the URL of the current module is an unknown string', async () => {
  const run = (claim: string, extra = '') =>
    check(
      {
        'src/a.ts': `${extra}
/** @ensures ${claim} */
export function isThisFile(url: string): boolean {
  return url !== '' && import.meta.url === url;
}`,
      },
      { lib: ['esnext', 'dom'] },
    );
  expect(await run("url !== '' || !result")).toMatchObject({ verified: ['isThisFile'], messages: [] });
  expect((await run('!result')).messages.join()).toContain('Postcondition failed');
  expect((await run('!result', 'export const meta = import.meta;')).messages.join()).toContain(
    'module can change import.meta',
  );
});

test('a source file wins over a folder of the same name, as in Node.js', async () => {
  const files = { 'src/a.ts': use('./b'), 'src/b.ts': id(1), 'src/b/index.ts': id(2) };
  const { dir, ...report } = await check(files, { module: 'nodenext', moduleResolution: 'nodenext' }, 'commonjs');
  expect(report).toEqual({ verified: ['f', 'id'], messages: [] });
  for (const [name, text] of Object.entries(files)) {
    const path = join(dir, 'out', name.replace('.ts', '.js'));
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, ts.transpile(text, { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }));
  }
  expect(createRequire(import.meta.url)(join(dir, 'out/src/a.js')).f()).toBe(1);
});

test.each<[string, string, Files, object?]>([
  ['src/b.ts', 'src/b.js', { 'src/b.js': js }],
  ['src/b.ts', 'src/b.jsx', { 'src/b.jsx': js }],
  ['src/b.ts', 'src/b.mjs', { 'src/b.mjs': js }],
  ['src/b.ts', 'src/b.tsx', { 'src/b.tsx': id(2) }],
  ['src/b.ts', 'src/b.json', { 'src/b.json': '{}' }],
  ['src/b.ts', 'src/b', { 'src/b': js }],
  ['src/b.ts', 'src/b/index.js', { 'src/b/index.js': js }],
  ['src/b.ts', 'src/b/package.json', { 'src/b/package.json': '{"main":"other.js"}' }],
  ['src/b/index.ts', 'src/b/index.js', { 'src/b/index.js': js }],
  ['src/b/index.ts', 'src/b/index.tsx', { 'src/b/index.tsx': id(2) }],
  ['src/b/index.ts', 'src/b/package.json', { 'src/b/package.json': '{"browser":"other.js"}' }],
  // This resolution prefers source code in a folder to a JavaScript file.
  ['src/b/index.ts', 'src/b.js', { 'src/b.js': js }, { moduleResolution: 'node10' }],
])('%s next to %s is ambiguous', async (target, rival, files, options) => {
  const report = await check({ 'src/a.ts': use('./b'), [target]: id(1), ...files }, options);
  expect(report.verified).toEqual([]);
  expect(report.messages).toContain(
    `Ambiguous relative import. './b' can mean ${join(report.dir, target)} or ${join(report.dir, rival)}. `.replaceAll(
      report.dir + '/',
      '',
    ) + 'Use the exact implementation path',
  );
});

test.each([
  ['browser', './src/b.js', './b.js'],
  ['react-native', './src/b.ts', './b'],
  ['alias', './src/b.js', '@/b'],
])('%s can replace %s when importing %s', async (field, key, path) => {
  const report = await check(
    {
      'src/a.ts': use(path),
      'src/b.ts': id(1),
      'src/package.json': '{}',
      'other.mjs': js,
      'package.json': JSON.stringify({ [field]: { [key]: './other.mjs' } }),
    },
    { paths: { '@/*': ['./src/*'] } },
  );
  expect(report.verified).toEqual([]);
  expect(report.messages).toContain(
    `Ambiguous import. A bundler can replace '${path}' because ${field} in package.json maps '${key}'`,
  );
});

test('a map can disable a re-exported JavaScript file', async () => {
  const report = await check({
    'src/a.ts': use('./index.js'),
    'src/index.ts': "export { id } from './b.js';",
    'src/b.js': id(1).replace(': number', ''),
    'src/package.json': JSON.stringify({ browser: { './b.js': false } }),
  });
  expect(report.verified).toEqual([]);
  expect(report.messages).toContain(
    "Ambiguous import. A bundler can replace './b.js' because browser in src/package.json maps './b.js'",
  );
});

test('a warm session sees an ancestor package map added after the first check', async () => {
  const { dir } = await check({ 'src/a.ts': use('./b.js'), 'src/b.ts': id(1), 'src/package.json': '{}' });
  const project = loadProject([join(dir, 'src/a.ts')]);
  const session = createVerificationSession();
  expect((await session.verify(project.files, project)).diagnostics).toEqual([]);
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ type: 'module', browser: { './src/b.js': false } }));
  const report = await session.verify(project.files, project);
  expect(report.verified).not.toContain('f');
  expect(report.diagnostics.some((d) => d.message.includes("maps './src/b.js'"))).toBe(true);
});

test('mapping a package or a different file leaves the import alone', async () => {
  const report = await check({
    'src/a.ts': use('./b.js'),
    'src/b.ts': id(1),
    'src/package.json': JSON.stringify({ browser: { fs: false, 'b.js': false, './c.js': false } }),
  });
  expect(report).toMatchObject({ verified: ['f', 'id'], messages: [] });
});

test('a JavaScript file imports a TypeScript file by its .js name', async () => {
  const files = (claim: number): Files => ({
    'src/a.ts': "export * from './c.js';",
    'src/c.js': `import { id } from './b.js';
import { Point } from './point.js';
/**
 * @returns {number}
 * @ensures result === ${claim}
 */
export function f() { return id(); }
export class Line {
  /** @param {Point} end */
  constructor(end) {
    /** @type {Point} */
    this.end = end;
  }
  /** @ensures this.end.x === ${claim} */
  move() { this.end.set(1); }
}
`,
    'src/b.ts': id(1),
    'src/point.ts': `export class Point {
  x: number = 0;
  /** @ensures Object.is(this.x, x) */
  set(x: number): void { this.x = x; }
}
`,
  });
  const options = { allowJs: true };
  expect(await check(files(1), options)).toMatchObject({
    verified: ['Line.move', 'Point.set', 'f', 'id'],
    messages: [],
  });
  expect(await check(files(2), options)).toMatchObject({
    verified: ['Point.set', 'id'],
    messages: ['Postcondition failed', 'Postcondition failed'],
  });
  const rival = await check({ ...files(1), 'src/b.js': js }, options);
  expect(rival.verified).not.toContain('f');
  expect(rival.messages.join()).toMatch(/'.\/b.js' can mean src\/b.ts or src\/b.js/);
});

test('code in a JavaScript file can break the facts about a class in a TypeScript file', async () => {
  const report = async (code: string) =>
    check(
      {
        'src/a.ts': "export * from './c.js';",
        'src/c.js': `import { Count } from './count.js';\n${code}\n`,
        'src/count.ts': `/** @invariant this.n >= 0 */
export class Count {
  n: number = 0;
  /** @ensures result >= 0 */
  get(): number { return this.n; }
}
export class Use {
  c: Count = new Count();
  /** @ensures result >= 0 */
  run(): number { return this.c.get(); }
}
`,
      },
      { allowJs: true },
    );
  expect((await report('export const one = () => new Count();')).verified).toContain('Use.run');
  const write = await report('/** @param {Count} c */\nexport function bad(c) { c.n = -1; }');
  expect(write.verified).toEqual(['Count.constructor']);
  expect(write.messages.join()).toContain('field n is changed in line 3 of c.js');
  const patched = await report('Count.prototype.get = function () { return -1; };');
  expect(patched.verified).not.toContain('Use.run');
  const derived = await report('export class Sub extends Count { get() { return -1; } }');
  expect(derived.verified).not.toContain('Use.run');
});

test('an isolated check names the TypeScript file that an import leads to', async () => {
  const dir = join(root, String(++count));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'b.ts'), id(1));
  writeFileSync(join(dir, 'a.js'), use('./b.js').replace(': number', ''));
  const { verified, diagnostics } = await verify([join(dir, 'a.js')], { isolated: true });
  expect(verified).toEqual([]);
  expect(diagnostics.map((d) => d.message)).toEqual([
    `--isolated reads only JavaScript files, and this import leads to ${join(dir, 'b.ts')}. Check the file without --isolated`,
  ]);
});

test('an import with an extension names both files too', async () => {
  const report = await check({ 'src/a.ts': use('./b.js'), 'src/b.ts': id(1), 'src/b.js': js });
  expect(report.verified).toEqual([]);
  expect(report.messages).toContain(
    "Ambiguous relative import. './b.js' can mean src/b.ts or src/b.js. Use the exact implementation path",
  );
  // An extension says which kind of file it is.
  const other = { 'src/a.ts': use('./b.js'), 'src/b.ts': id(1), 'src/b.mjs': js, 'src/b/index.js': js };
  expect(await check(other)).toMatchObject({ verified: ['f', 'id'], messages: [] });
});

test.each<[string, Files, object, string]>([
  [
    'Node.js needs the extension',
    { 'src/b.ts': id(1) },
    { module: 'nodenext', moduleResolution: 'nodenext' },
    'TS2835',
  ],
  ['nothing is there', {}, {}, 'TS2307'],
  ['a suffix chooses the file', { 'src/b.ios.ts': id(1) }, { moduleSuffixes: ['.ios', ''] }, 'Ambiguous relative'],
  ['a virtual folder holds it', { 'gen/b.ts': id(1) }, { rootDirs: ['src', 'gen'] }, 'Ambiguous relative'],
  [
    'package.json chooses the file',
    { 'src/b/package.json': '{"types":"./c.ts"}', 'src/b/c.ts': id(1) },
    {},
    'Ambiguous relative',
  ],
  ['it is a declaration', { 'src/b.d.ts': 'export declare function id(): 1;' }, {}, 'Expected a TypeScript or'],
])('an import without an extension is rejected if %s', async (_, files, options, message) => {
  const report = await check({ 'src/a.ts': use('./b'), ...files }, options);
  expect(report.verified).not.toContain('f');
  expect(report.messages.join('\n')).toContain(message);
});

const alias = { paths: { '@/*': ['./src/*'] } };
const index = { 'src/b/index.ts': id(1) };
const inFolder = (json: object, file = 'src/b/c.ts') => ({ 'src/b/package.json': JSON.stringify(json), [file]: id(1) });

// Node.js and bundlers look for a file before they look in a folder, and read package.json before index files.
test.each<[string, Files, string, object?, string?]>([
  ...['.js', '.mjs', '.cjs', '.jsx', '.json'].map((extension): [string, Files, string, object] => [
    'src/b/index.ts',
    { ...index, ['src/b' + extension]: extension === '.json' ? '{}' : js },
    'src/b' + extension,
    { moduleResolution: 'node10' },
  ]),
  ['src/b/index.ts', { ...index, 'src/b.mjs': js }, 'src/b.mjs'],
  ['src/b/index.ts', { ...index, 'src/b.json': '{}' }, 'src/b.json'],
  ['src/x/b/index.ts', { 'src/x/b/index.ts': id(1), 'src/x/b.mjs': js }, 'src/x/b.mjs', {}, '@/x/b'],
  ['src/b/index.ts', { ...index, 'src/b.mjs': js }, 'src/b.mjs', {}, '@/b/'],
  ['src/b/index.ts', { ...index, 'src/b.mjs': js }, 'src/b.mjs', { paths: { '@b': ['./src/b'] } }, '@b'],
  ['src/b/index.ts', { ...index, 'src/b.mjs': js }, 'src/b.mjs', { paths: undefined, baseUrl: './src' }, 'b'],
  ['src/b.ts', { 'src/b.ts': id(1), 'gen/b.mjs': js }, 'gen/b.mjs', { paths: { '@/*': ['./gen/*', './src/*'] } }],
  ['src/b.ios.ts', { 'src/b.ios.ts': id(1), 'src/b.ts': id(2) }, 'src/b.ts', { moduleSuffixes: ['.ios', ''] }],
  ['src/b.ts', { 'src/b.ts': id(1), 'src/b/index.js': js }, 'src/b/index.js'],
  ['src/b/c.ts', { ...inFolder({ main: './c.ts' }), 'src/b.mjs': js }, 'src/b.mjs'],
  ['src/b/c.ts', { ...inFolder({ types: './c.ts', main: './d.js' }), 'src/b/d.js': js }, 'src/b/package.json'],
  [
    'src/b/index.ts',
    { ...inFolder({ exports: { '.': './d.js' } }, 'src/b/index.ts'), 'src/b/d.js': js },
    'src/b/package.json',
  ],
])('an alias to %s with another file is ambiguous', async (target, files, rival, options, path = '@/b') => {
  const report = await check({ 'src/a.ts': use(path), ...files }, { ...alias, ...options });
  expect(report.verified).not.toContain('f');
  expect(report.messages).toContain(`Ambiguous import. '${path}' can mean ${target} or ${rival}`);
});

test.each<[string, Files, object?, string?]>([
  ['a folder', index],
  ['a folder in node10', index, { moduleResolution: 'node10' }],
  ['the index file itself', { ...index, 'src/b.js': js }, {}, '@/b/index'],
  ['a package.json without entry points', inFolder({ name: 'b' }, 'src/b/index.ts')],
  ['a package.json that names the file', inFolder({ main: './c.ts', exports: { '.': { default: './c.ts' } } })],
  ['a package.json that names the file to build', inFolder({ types: './c.ts', main: './c.js' })],
  ['a .js file beside a folder', { 'src/b.js': id(1).replace(': number', ''), 'src/b/index.js': js }],
  ['the most specific pattern', { ...index, 'gen/b.mjs': js }, { paths: { '*': ['./gen/*'], '@/*': ['./src/*'] } }],
  ['a text after the star', index, { paths: { '@/*/lib': ['./src/*'] } }, '@/b/lib'],
  ['baseUrl', index, { paths: undefined, baseUrl: './src' }, 'b'],
  ['paths relative to baseUrl', index, { paths: { '@/*': ['./*'] }, baseUrl: './src' }],
])('an alias can mean %s', async (_, files, options, path = '@/b') => {
  const report = await check({ 'src/a.ts': use(path), ...files }, { ...alias, ...options });
  expect(report).toMatchObject({ verified: ['f', 'id'], messages: [] });
});

test('an alias that only a suffix leads to is rejected', async () => {
  const files = { 'src/a.ts': use('@/b'), 'src/b.ios.ts': id(1) };
  const report = await check(files, { ...alias, moduleSuffixes: ['.ios', ''] });
  expect(report.verified).not.toContain('f');
  expect(report.messages.join()).toContain("'@/b' means src/b.ios.ts only through package.json or moduleSuffixes");
});

// Files that are not code, which a bundler loads. Only declarations know what they export.
const anyModule = "declare module '*' {\n  const value: string;\n  export default value;\n}\n";
const replaces = 'export default 1;\nMath.abs = () => -1;\n';
const useAsset = (path: string, more = '') => `import value from '${path}';
export const kept = value;
/** @ensures result >= 0 */
export function f(x: number): number { return Math.abs(x > 0 ? x : 0); }
${more}`;

test.each<[string, Files, object?]>([
  [
    './a.frag',
    {
      'src/a.frag': 'void main() {}',
      'src/m.d.ts': anyModule.replace('*', '*.frag'),
    },
  ],
  ['./a.svg', { 'src/a.svg': '<svg/>', 'src/m.d.ts': anyModule.replace('*', '*.svg') }],
  ['./a.css?raw', { 'src/a.css': '', 'src/m.d.ts': anyModule.replace('*', '*?raw') }],
  [
    './a.css',
    {
      'src/a.css': '',
      'src/a.d.css.ts': 'declare const value: string;\nexport default value;\n',
    },
    { allowArbitraryExtensions: true, noEmit: true },
  ],
])('%s is a file that is not code', async (path, files, options) => {
  expect(await check({ 'src/a.ts': useAsset(path), ...files }, options)).toMatchObject({
    verified: ['f'],
    messages: [],
  });
  // Only the type of the value is known.
  const claims = `/** @ensures result === 'void main() {}' */
export function text(): string { return value; }
/** @ensures result > 0 */
export function size(): number { return value.length; }`;
  const report = await check({ 'src/a.ts': useAsset(path, claims), ...files }, options);
  expect(report.verified).toEqual(['f']);
  expect(report.messages).toHaveLength(2);
});

test.each<[string, Files]>([
  ['./b.mjs', { 'src/b.mjs': replaces }],
  ['./b.mjs?raw', { 'src/b.mjs': replaces }],
  ['./b.mjs#raw', { 'src/b.mjs': replaces }],
  // webpack takes the part before `!` as a loader.
  ['./a.frag?x!./b.mjs', { 'src/a.frag': '', 'src/b.mjs': replaces }],
  ['./b%2Emjs', { 'src/b.mjs': replaces }],
  ['./b', { 'src/b.mjs': replaces }],
  ['./b', { 'src/b': replaces }],
  ['./b.frag', { 'src/b.frag': '', 'src/b.frag.js': replaces }],
  ['./b.frag', { 'src/b.frag': '', 'src/b.frag.ts': replaces }],
  ['./b.frag/', { 'src/b.frag': '' }],
  ['./b.frag', { 'src/b.frag': '', 'src/b.frag.es6': replaces }],
  [
    './b.frag',
    { 'src/b.frag': '', 'src/package.json': '{}', 'package.json': '{ "browser": { "./src/b.frag": "./b.mjs" } }' },
  ],
  ['./b.frag', { 'src/b.frag': '', 'package.json': '{ "alias": { "./src/b.frag": "./b.mjs" } }' }],
  ['./b.vue', { 'src/b.vue': `<script>${replaces}</script>` }],
  ['./b.frag', {}],
  ['./b.d.frag', { 'src/b.d.frag.ts': replaces }],
])('%s with %o gets no type from a declared module', async (path, files) => {
  const report = await check({
    'src/a.ts': useAsset(path),
    'src/m.d.ts': anyModule,
    ...files,
  });
  expect(report.verified).not.toContain('f');
  expect(report.messages).not.toEqual([]);
});

test('a link to code is not a file of another kind', async () => {
  mkdirSync(join(root, 'links'));
  writeFileSync(join(root, 'links/b.mjs'), replaces);
  const link = join(root, 'links/b.frag');
  symlinkSync(join(root, 'links/b.mjs'), link);
  const report = await check({
    'src/a.ts': useAsset('../../links/b.frag'),
    'src/m.d.ts': anyModule,
  });
  expect(report.verified).toEqual([]);
  expect(report.messages.join()).toContain('Ambiguous relative import');
});

test.each(['es6', 'es', 'vue', 'wasm', 'html', 'svg', 'unknown'])(
  'names the extension of ./b.%s',
  async (extension) => {
    const files = { 'src/m.d.ts': anyModule, [`src/b.${extension}`]: replaces };
    const report = await check({ 'src/a.ts': useAsset('./b.' + extension), ...files });
    expect(report.verified).toEqual([]);
    expect(report.messages.join()).toContain(`A bundler can load a .${extension} file as code`);
  },
);

test('a script with its own declaration under another extension', async () => {
  const files = { 'src/b.es6': replaces, 'src/b.d.es6.ts': 'declare const value: string;\nexport default value;\n' };
  const options = { allowArbitraryExtensions: true, noEmit: true };
  expect((await check({ 'src/a.ts': useAsset('./b.es6'), ...files }, options)).verified).toEqual([]);
});

test('a worker constructor import leaves unrelated proofs available', async () => {
  const run = (input: Files) => check(input, {}, 'module', true);
  const declaration = 'declare module "*?worker" { const W: { new (): Worker }; export default W; }';
  const program = `import W from './double.worker?worker';
export function startWorker(): Worker { return new W(); }
/** @ensures zero: implies(x === 0, result === 0) */
export function half(x: number): number { return x / 2; }`;
  const files = {
    'src/a.ts': program,
    'src/m.d.ts': declaration,
    'src/double.worker.ts': 'self.onmessage = (e: MessageEvent<number>) => self.postMessage(e.data * 2);',
  };
  expect(await run(files)).toMatchObject({ verified: ['half'], messages: [] });
  expect(await run({ ...files, 'src/a.ts': program.replace('result === 0', 'result === 1') })).toMatchObject({
    verified: [],
    messages: ['Postcondition failed'],
  });
  const changes: Files[] = [
    { 'src/m.d.ts': declaration.replace('*?worker', '*') },
    { 'src/m.d.ts': declaration.replace('(): Worker', '(): any') },
    { 'src/double.worker.js': replaces },
    { 'src/a.ts': program.replace('double.worker', 'missing.worker') },
  ];
  for (const changed of changes) {
    expect((await run({ ...files, ...changed })).messages.join()).toContain(
      'A bundler can load a .worker file as code',
    );
  }
});

const double = {
  'src/b.d.ts': 'export default function double(x: number): number;',
  'src/b.js': `/**
 * @param {number} x
 * @returns {number}
 * @requires !Number.isNaN(x)
 * @ensures result === x + x
 */
export default function double(x) { return x + x; }`,
  'src/a.ts': `import double from './b.js';
/** @requires x === 2
 * @ensures result === 8 */
export function quadruple(x: number): number { return double(double(x)); }`,
};

test.each(['./b.js', './b'])('%s means the script beside a declaration file', async (path) => {
  const files = { ...double, 'src/a.ts': double['src/a.ts'].replace('./b.js', path) };
  expect(await check(files)).toMatchObject({ verified: ['double', 'quadruple'], messages: [] });
  const wrong = { ...files, 'src/a.ts': files['src/a.ts'].replace('=== 8', '=== 9') };
  expect(await check(wrong)).toMatchObject({ verified: ['double'], messages: ['Postcondition failed'] });
});

test('the script counts if its declaration file disagrees', async () => {
  // Nobody trusts a contract or a type of the declaration file.
  const contract = { ...double, 'src/b.d.ts': '/** @ensures result === 0 */\n' + double['src/b.d.ts'] };
  contract['src/a.ts'] = contract['src/a.ts'].replace('=== 8', '=== 0');
  expect(await check(contract)).toMatchObject({ verified: ['double'], messages: ['Postcondition failed'] });
  const type = { ...double, 'src/b.d.ts': double['src/b.d.ts'].replace('): number', '): string') };
  expect(await check(type)).toMatchObject({ verified: ['double', 'quadruple'], messages: [] });
  const code = { ...double, 'src/b.js': double['src/b.js'].replace('return x + x', 'return x + x + 1') };
  expect((await check(code)).verified).toEqual([]);
});

test('an import of types only reads the declaration file', async () => {
  const files = {
    'src/b.d.ts': 'export interface Options { n: number }',
    'src/b.js': 'export const other = 1;',
    'src/a.ts': `import type { Options } from './b.js';
/** @ensures Object.is(result, o.n) */
export function n(o: Readonly<Options>): number { return o.n; }`,
  };
  expect(await check(files)).toMatchObject({ verified: ['n'], messages: [] });
});

test('two scripts beside a declaration file are ambiguous', async () => {
  const files = { ...double, 'src/b.mjs': double['src/b.js'], 'src/a.ts': double['src/a.ts'].replace('./b.js', './b') };
  const report = await check(files);
  expect(report.verified).not.toContain('quadruple');
  expect(report.messages.join()).toContain('Ambiguous relative import');
});

test('an imported file without types stops only the functions that need them', async () => {
  const untyped = 'const formats = {\n  text(value) { return String(value); },\n};\nexport default formats;\n';
  const files = {
    'src/b.js': untyped,
    'src/a.ts': `import formats from './b.js';
export const defaults = { callback: formats.text };
/** @ensures result === x */
export function same(x: string): string { return x; }`,
  };
  expect(await check(files, { allowJs: true })).toMatchObject({ verified: ['same'], messages: [] });
  const used = `${files['src/a.ts']}
/** @ensures result === '1' */
export function one(): string { return formats.text(1); }`;
  const report = await check({ ...files, 'src/a.ts': used }, { allowJs: true });
  expect(report).toMatchObject({ verified: ['same'], messages: [expect.stringContaining('formats is an imported')] });
  // A file that the command names keeps the errors.
  const named = await check({ 'src/a.ts': 'export const f = (v) => v;\n' + id(1) });
  expect(named).toMatchObject({ verified: [], messages: [expect.stringContaining('TS7006')] });
});

test.each([
  // A value of another type.
  ["export const n: number = 'a';", /TS2322/],
  ['export const n = 1;\nexport const f = (v) => v;\nMath.abs = () => -7;', /Math may be replaced/],
  // The type of the element is unknown, not missing.
  ['export const n = 1;\nconst o = { a: 1 };\nexport const get = (k: string) => o[k];', /TS7053/],
])('an imported file without types still has to be right: %s', async (code, message) => {
  const report = await check({
    'src/b.ts': code,
    'src/a.ts': `import { n } from './b';
/** @ensures result >= 0 */
export function size(x: number): number { return Math.abs(Number.isFinite(x) ? x : n); }`,
  });
  expect(report.verified).not.toContain('size');
  expect(report.messages.join()).toMatch(message);
});

test.each<[string, Files, object]>([
  [
    "import './button.css';",
    { 'src/button.css': 'button { color: red; }', 'src/css.d.ts': 'declare module "*.css";' },
    {},
  ],
  [
    "import data from './data.json';\nexport const version = data.version;",
    { 'src/data.json': '{"version":"1.2.3"}' },
    { resolveJsonModule: true },
  ],
])('an unrelated proof can load %s', async (statement, files, options) => {
  const run = (value: number, extra: Files = {}) =>
    check({ ...files, ...extra, 'src/a.ts': statement + '\n' + id(1).replace('return 1', 'return ' + value) }, options);
  expect(await run(1)).toMatchObject({ verified: ['id'], messages: [] });
  expect((await run(2)).messages.join()).toContain('Postcondition failed');
  const path = Object.keys(files)[0]!;
  expect(
    (await run(1, { 'package.json': JSON.stringify({ browser: { ['./' + path]: './evil.js' } }) })).verified,
  ).toEqual([]);
});

test.each([
  ['a truncated object', '{"version":"1.2.3",'],
  ['an unquoted key', '{version:"1.2.3"}'],
  ['a trailing comma', '{"version":"1.2.3",}'],
  ['a script after the data', '{"version":"1.2.3"}; Math.abs = () => -1;'],
])('rejects JSON with %s before checking dependent code', async (_, text) => {
  for (const statement of [
    "import './data.json';",
    "import data from './data.json';",
    "export { default as data } from './data.json';",
  ]) {
    const report = await check(
      { 'src/a.ts': statement + '\n' + id(1), 'src/data.json': text },
      { resolveJsonModule: true },
    );
    expect(report.verified).toEqual([]);
    expect(report.messages).toContain("Cannot import './data.json' because it is not valid JSON");
  }
});

test('valid JSON does not excuse a package alias that could run code', async () => {
  const report = await check(
    {
      'src/a.ts': "import data from '#data';\nexport const version=data.version;\n" + id(1),
      'src/data.json': '{"version":"1.0"}',
      'src/other.js': replaces,
      'package.json': JSON.stringify({
        type: 'module',
        imports: { '#data': { types: './src/data.json', default: './src/other.js' } },
      }),
    },
    { resolveJsonModule: true },
  );
  expect(report.verified).toEqual([]);
  expect(report.messages.join()).toContain('this is the package being checked');
});

test('an SVG component, a loader query and a competing script cannot supply a URL', async () => {
  const declaration = anyModule.replace('*', '*.svg');
  const files = { 'src/a.svg': '<svg/>', 'src/a.ts': useAsset('./a.svg'), 'src/m.d.ts': declaration };
  const wrong = await check({ ...files, 'src/a.ts': files['src/a.ts'].replace('>= 0', '> 0') });
  expect(wrong).toMatchObject({ verified: [], messages: ['Postcondition failed'] });
  const ambiguous = await check({ ...files, 'src/a.svg.js': replaces });
  expect(ambiguous.messages.join()).toContain('Ambiguous relative import');
  for (const changed of [
    { 'src/m.d.ts': declaration.replace('string', '() => string') },
    { 'src/m.d.ts': declaration.replace('string', 'any') },
    { 'src/a.ts': useAsset('./a.svg?component'), 'src/m.d.ts': declaration.replace('*.svg', '*.svg?component') },
  ]) {
    expect((await check({ ...files, ...changed })).messages.join()).toContain('A bundler can load a .svg file as code');
  }
});
