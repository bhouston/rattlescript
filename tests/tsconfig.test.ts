import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, expect, test, vi } from 'vitest';
import ts from 'typescript';
import { loadProject, type ProjectSettings } from '../packages/core/src/project.js';
import { untrustedStatements } from '../packages/core/src/untrusted.js';
import { expectProofPair } from './proof-pair.js';
import { verify, type Options } from '../packages/core/src/verify.js';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'verifyscript-tsconfig-')));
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

const config = (compilerOptions: object = {}, rest: object = {}) =>
  JSON.stringify({ compilerOptions: { target: 'es2022', module: 'nodenext', types: [], ...compilerOptions }, ...rest });
const pkg = '{"type":"module"}';

async function check(files: Record<string, string>, settings: ProjectSettings = {}, options: Options = {}) {
  const dir = write({ 'package.json': pkg, ...files });
  const { files: inputs, compilerOptions, skipped } = loadProject([], { project: dir, ...settings });
  const report = await verify(inputs, { compilerOptions, otherFiles: skipped, ...options });
  return { verified: report.verified.toSorted(), messages: report.diagnostics.map((d) => d.message) };
}

const core = "import { ensures, type int } from '@verifyscript/core';\n";
const id1 = '/** @ensures Object.is(result, x) */\nexport function id(x: number): number { return x; }\n';
const use = (path: string) =>
  `import { id } from '${path}';\n/** @ensures Object.is(result, x) */\nexport function f(x: number): number { return id(x); }\n`;

// Each function is false or unsafe at runtime. The loose option would hide the only error.
test.each([
  ['strict', '/** @ensures result === 1 */\nexport function f(x: any): number { return x ? 1 : undefined; }', /TS2322/],
  [
    'strictNullChecks',
    '/** @param {ReadonlyMap<string, number>} m @returns {number} */\nexport function f(m: ReadonlyMap<string, number>): number { return m.get("a"); }\n/** @ensures true */\nexport function g(): number { return 1; }',
    /TS2322/,
  ],
  ['noImplicitAny', '/** @ensures Object.is(result, x) */\nexport function f(x): number { return x; }', /TS7006/],
])('a project cannot turn off %s', async (option, code, error) => {
  const files = { 'a.ts': code };
  for (const value of [false, true]) {
    const report = await check({ ...files, 'tsconfig.json': config({ [option]: value }) });
    expect(report.verified).not.toContain('f');
    expect(report.messages.join()).toMatch(error);
  }
});

test('a JavaScript implementation and an imported type share the declarations beside the script', async () => {
  const files = {
    'tsconfig.json': config({
      strict: true,
      allowJs: true,
      module: 'esnext',
      moduleResolution: 'bundler',
      noEmit: true,
    }),
    'label.js': `/** @ensures result.length <= name.length */
export function label(name) { return name.trim(); }`,
    'label.d.ts': `export interface LabelOptions { name: string; }
export function label(name: string): string;`,
    'use.ts': `import { label, type LabelOptions } from './label.js';
/** @ensures result.length <= options.name.length + 1 */
export function starred(options: LabelOptions): string { return '*' + label(options.name); }`,
  };
  const run = (changes = {}) => check({ ...files, ...changes }, {}, { contractsOnly: true });
  const success = { verified: ['label', 'starred'], messages: [] };
  expect(await run()).toEqual(success);
  await expectProofPair({
    source: files['use.ts'].replace('@ensures', '@ensures target:'),
    property: 'result.length <= options.name.length + 1',
    replacement: 'result.length <= options.name.length',
    name: 'starred',
    files: { 'label.js': files['label.js'], 'label.d.ts': files['label.d.ts'] },
    packs: ['label.d.ts'],
    witness: {},
  });
  const wrong = await run({ 'label.js': files['label.js'].replace('name.trim()', "name + '!'") });
  expect(wrong.verified).toEqual([]);
  expect(wrong.messages).toContain('Postcondition failed');
  const mismatch = await run({ 'label.js': files['label.js'].replace('name.trim()', 'name.length') });
  expect(mismatch.verified).toEqual([]);
  expect(mismatch.messages.join()).toContain('TS2322');
  const overload = await run({ 'label.d.ts': files['label.d.ts'] + '\nexport function label(n: number): string;' });
  expect(overload.messages.join()).toContain('TS7006');
  const typed = files['label.js'].replace('@ensures', '@param {string} name @returns {string} @ensures');
  expect(await run({ 'label.js': typed, 'label.d.ts': files['label.d.ts'].replace('): string', '): number') })).toEqual(
    success,
  );
  expect(
    await run({
      'use.ts': files['use.ts']
        .replace('label, type LabelOptions', 'type LabelOptions as Options, label')
        .replace('options: LabelOptions', 'options: Options'),
    }),
  ).toEqual(success);
});

test('a project cannot turn off checkJs or allow suppressed errors', async () => {
  const js = '/** @param {string} x @returns {number} @ensures result === 1 */\nexport function f(x) { return x; }\n';
  for (const loose of [{ checkJs: false }, { noCheck: true }, { strict: false, alwaysStrict: false }]) {
    const report = await check({ 'a.js': js, 'tsconfig.json': config({ allowJs: true, ...loose }) });
    expect(report).toEqual({ verified: [], messages: ["TS2322 Type 'string' is not assignable to type 'number'."] });
  }
});

test('Required keeps undefined with exactOptionalPropertyTypes, as in the project', async () => {
  const code = `interface G { v?: bigint | undefined; w?: bigint }
type Loose = { v?: bigint | undefined } extends { v?: bigint } ? 1 : 2;
/** @ensures typeof result === 'bigint' */
export function there(b: Required<G>): bigint { return b.w; }
/** @ensures result === (b.v ?? 0n) */
export function tested(b: Required<G>): bigint { return b.v ?? 0n; }
/** @ensures b.v !== undefined */
export function field(b: Required<G>): boolean { return true; }
/** @ensures typeof v === 'bigint' */
export function scalar(v: Required<G>['v']): boolean { return true; }
/** @ensures result === 1 */
export function loose(x: Loose): number { return x; }`;
  // The option of the project decides whether tsc accepts field({ v: undefined, w: 1n }), scalar(undefined) and loose(2).
  for (const exactOptionalPropertyTypes of [true, false]) {
    const report = await check({ 'a.ts': code, 'tsconfig.json': config({ exactOptionalPropertyTypes }) });
    expect(report).toEqual(
      exactOptionalPropertyTypes
        ? { verified: ['tested', 'there'], messages: Array(3).fill('Postcondition failed') }
        : { verified: ['field', 'loose', 'scalar', 'tested', 'there'], messages: [] },
    );
  }
  const js =
    '/** @param {Required<{ v?: number | undefined }>} b @returns {number}\n * @ensures b.v !== undefined */\nexport function f(b) { return 1; }';
  const files = { 'a.js': js, 'tsconfig.json': config({ allowJs: true, exactOptionalPropertyTypes: true }) };
  expect((await check(files, {}, { isolated: true })).messages).toEqual(['Postcondition failed']);
});

test('noUncheckedIndexedAccess rejects a type that TypeScript infers from a read by index', async () => {
  const types = `const table: Record<string, bigint> = {};
const list: readonly bigint[] = [];
export const got = table.a;
export const wrap = { v: list[0] };
export const get = (xs: readonly bigint[]) => xs[0];
export class View { x = list[0]; z = 1n; }
export interface Holds { view: View }
export const made = new View();
export type Cell = typeof table.a;
export class Clean { a = 1n; b: bigint | undefined = list[0]; at(): bigint { return list[0]!; } }
export const safe = list[0] ?? 0n;`;
  const params = {
    direct: ['typeof got', 'x!'],
    field: ['typeof wrap', 'x.v!'],
    result: ['ReturnType<typeof get>', 'x!'],
    instance: ['View', 'x.x!'],
    nested: ['Holds', 'x.view.x!'],
    made: ['typeof made', 'x.x!'],
    alias: ['Cell', 'x!'],
    imported: ["import('./types.js').View", 'x.x!'],
    query: ["typeof import('./types.js').got", 'x!'],
    member: ["typeof import('./types.js').wrap.v", 'x!'],
    call: ["ReturnType<typeof import('./types.js').get>", 'x!'],
    here: ['typeof here.a', 'x!'],
  };
  const code = `${types}
declare const here: Record<string, bigint>;
${Object.entries(params)
  .map(
    ([name, [type, value]]) =>
      `/** @ensures typeof result === 'bigint' */\nexport function ${name}_(x: ${type}): bigint { return ${value}; }`,
  )
  .join('\n')}
/** @ensures result === c.a + s */
export function clean(c: Clean, s: typeof safe): bigint { return c.a + s; }
/** @ensures c.b !== undefined */
export function wrong(c: Clean): boolean { return true; }
/** @requires xs.length > 0
 * @ensures result === xs[0].v */
export function element(xs: readonly { v: bigint }[]): bigint { return xs[0]!.v; }`;
  const files = { 'a.ts': code, 'types.ts': types };
  const report = await check({ ...files, 'tsconfig.json': config({ noUncheckedIndexedAccess: true }) });
  expect(report.verified).toEqual(['clean', 'element']);
  for (const name of Object.keys(params))
    expect(report.messages).toContainEqual(
      expect.stringContaining(`${name}_ depends on a type that TypeScript infers`),
    );
  expect(report.messages).toContain('Postcondition failed');
  // Without the option, tsc also takes these types for bigint.
  expect((await check({ ...files, 'tsconfig.json': config() })).verified).toEqual(
    expect.arrayContaining(['alias_', 'direct_']),
  );
});

test.each([true, false])(
  'noUncheckedIndexedAccess follows type-only aliases across re-exports (contractsOnly %s)',
  async (contractsOnly) => {
    const result = await check(
      {
        'tsconfig.json': config({ strict: true, noUncheckedIndexedAccess: true }),
        'values.ts': `const xs: readonly bigint[] = [];
export const absent = xs[0];
export const present = xs[0] ?? 0n;
export type Missing = typeof absent;
export type Safe = typeof present;`,
        'aliases.ts': "export type { Missing as First, Safe as Second } from './values.js';",
        'a.ts': `import type { First as Item, Second as Default } from './aliases.js';
/** @ensures typeof result === 'bigint' */
export function unsafe(x: Item): bigint { return x!; }
/** @ensures result === x */
export function safe(x: Default): bigint { return x; }
/** @ensures result !== x */
export function wrong(x: Default): bigint { return x; }`,
      },
      {},
      { contractsOnly },
    );
    expect(result.verified).toEqual(['safe']);
    expect(result.messages).toContainEqual(expect.stringContaining('unsafe depends on a type that TypeScript infers'));
    expect(result.messages).toContain('Postcondition failed');
  },
);

test('indexed comparisons keep errors in uncontracted code during a full check', async () => {
  const files = {
    'tsconfig.json': config({ strict: true, noUncheckedIndexedAccess: true }),
    'a.ts': 'export function bad(): string { return 1; }\n' + id1,
  };
  const full = await check(files);
  expect(full.messages.join()).toContain('TS2322');
  expect(full.verified).not.toContain('id');
  const selected = await check(files, {}, { contractsOnly: true });
  expect(selected.verified).toContain('id');
});

test('noUncheckedIndexedAccess checks global augmentations outside the connected files', async () => {
  const result = await check(
    {
      'tsconfig.json': config({ strict: true, noUncheckedIndexedAccess: true }),
      'globals.ts': `export {};
const xs: readonly bigint[] = [];
const first = xs[0];
declare global { interface Row { value: typeof first } }`,
      'a.ts': `/** @ensures typeof result === 'bigint' */
export function unsafe(x: Row): bigint { return x.value!; }`,
    },
    {},
    { contractsOnly: true },
  );
  expect(result.verified).toEqual([]);
  expect(result.messages).toContainEqual(expect.stringContaining('infers here from a read by index'));
});

test('noUncheckedIndexedAccess prints connected declarations once and leaves unused types unexpanded', () => {
  const dir = write({
    'main.ts': "import type { Used } from './types'; export const root: Used = 1n;",
    'types.ts': 'export const used = 1n; export type Used = typeof used; export const unused = 0n;',
    'connected.ts': 'export const connected = 2n;',
  });
  const paths = ['main.ts', 'types.ts', 'connected.ts'].map((file) => join(dir, file));
  const options = { target: ts.ScriptTarget.ES2022, strict: true, types: [] };
  const program = ts.createProgram(paths, options);
  const indexed = ts
    .createProgram(
      paths,
      { ...options, noUncheckedIndexedAccess: true },
      {
        ...ts.createCompilerHost(options),
        getSourceFile: (path) => program.getSourceFile(path),
      },
    )
    .getTypeChecker();
  using printed = vi.spyOn(indexed, 'typeToString');
  const compare = (files?: string[]) => {
    printed.mockClear();
    untrustedStatements(program, [paths[0]!], new Set(), new Map(), () => false, indexed, undefined, files);
    return printed.mock.calls.flatMap(([, node]) =>
      node && ts.isVariableDeclaration(node) ? [node.name.getText()] : [],
    );
  };
  const selected = compare([paths[2]!]);
  expect(selected.filter((name) => name === 'used')).toHaveLength(1);
  expect(selected).toContain('connected');
  expect(selected).not.toContain('unused');
  expect(compare([join(dir, 'missing.ts')])).toContain('unused');
  expect(compare()).toContain('unused');
});

test('noUncheckedIndexedAccess rejects a class method that relies on such a field', async () => {
  const code = (type: string) => `/** @type {readonly number[]} */
const list = [];
export class A {
  ${type}x = list[0];
  /** @returns {number}
   * @ensures this.x <= 0 || this.x >= 0 || this.x !== this.x */
  one() { return 1; }
}`;
  const run = (text: string) =>
    check({ 'a.js': text, 'tsconfig.json': config({ allowJs: true, noUncheckedIndexedAccess: true }) });
  expect(await run(code(''))).toEqual({
    verified: [],
    messages: [expect.stringContaining('A depends on a type that TypeScript infers')],
  });
});

test('paths resolve aliases, with and without an extension', async () => {
  for (const path of ['@/id.js', '@/id.ts', '@/id']) {
    const files = { 'a.ts': use(path), 'src/id.ts': id1 };
    const options = { paths: { '@/*': ['./src/*'] }, moduleResolution: 'bundler', module: 'esnext' };
    const report = await check({
      ...files,
      'tsconfig.json': config({ ...options, allowImportingTsExtensions: true, noEmit: true }),
    });
    expect(report).toEqual({ verified: ['f', 'id'], messages: [] });
  }
  // The imported contract is checked, not trusted.
  const wrong = await check({
    'a.ts': use('@/id.js'),
    'src/id.ts': id1.replace('return x', 'return 0'),
    'tsconfig.json': config({ paths: { '@/*': ['./src/*'] } }),
  });
  expect(wrong).toEqual({ verified: [], messages: ['Postcondition failed', 'Unverified callee id'] });
});

test('imports with a .ts ending need the option that allows them', async () => {
  const files = { 'a.ts': use('./id.ts'), 'id.ts': id1 };
  expect(
    await check({ ...files, 'tsconfig.json': config({ allowImportingTsExtensions: true, noEmit: true }) }),
  ).toEqual({ verified: ['f', 'id'], messages: [] });
  expect((await check({ ...files, 'tsconfig.json': config() })).messages.join()).toMatch(/TS5097/);
});

test.each<[string, Record<string, string>, object, RegExp]>([
  // Node ignores paths and loads its own module, or the installed package.
  ['a Node.js module', { 'a.ts': use('fs'), 'id.ts': id1 }, { paths: { fs: ['./id.ts'] } }, /'fs' is a Node.js module/],
  [
    'an installed package',
    {
      'a.ts': use('dep'),
      'id.ts': id1,
      'node_modules/dep/package.json': '{"name":"dep","version":"1.0.0","types":"i.d.ts"}',
      'node_modules/dep/i.d.ts': 'export function id(x: number): number;',
    },
    { paths: { dep: ['./id.ts'] } },
    /'dep' is .*i\.d\.ts/,
  ],
  [
    'a compiled neighbour',
    { 'a.ts': use('@/id.js'), 'src/id.ts': id1, 'src/id.js': 'export function id(x) { return 0; }' },
    { paths: { '@/*': ['./src/*'] } },
    /can mean .*id\.ts or .*id\.js/,
  ],
  [
    'a condition of package.json',
    {
      'package.json': '{"type":"module","imports":{"#id":{"dev":"./id.ts","default":"./other.ts"}}}',
      'a.ts': use('#id'),
      'id.ts': id1,
      'other.ts': 'export function id(x: number): number { return 0; }',
    },
    { customConditions: ['dev'] },
    /Cannot import '#id': this is the package being checked/,
  ],
  ['rootDirs', { 'a/a.ts': use('./id.js'), 'b/id.ts': id1 }, { rootDirs: ['a', 'b'] }, /Ambiguous relative import/],
  [
    'a declaration of project code',
    { 'a.ts': use('@/id.js'), 'types/id.d.ts': id1.replace(/\{.*/, ';').replace('function', 'declare function') },
    { paths: { '@/*': ['./types/*'] } },
    /paths and baseUrl cannot name a declaration file/,
  ],
])('rejects an import that may load another file: %s', async (_, files, options, message) => {
  const report = await check({ ...files, 'tsconfig.json': config(options) });
  expect(report.verified).not.toContain('f');
  expect(report.messages.join('\n')).toMatch(message);
});

const fake = 'export declare function ensures(x: any): void;\nexport type int = string;\n';
test.each<[string, Record<string, string>, object]>([
  [
    'paths',
    { 'fake.ts': fake.replace('declare function', 'function').replace(': void;', ': void {}') },
    { paths: { '@verifyscript/core': ['./fake.ts'] } },
  ],
  [
    'a wildcard path',
    { 'fake/@verifyscript/core.ts': fake.replace('declare function', 'function').replace(': void;', ': void {}') },
    { paths: { '*': ['./fake/*'] } },
  ],
  ['node_modules', { 'node_modules/@verifyscript/core/index.d.ts': fake }, {}],
])('%s cannot replace @verifyscript/core', async (_, files, options) => {
  const code = core + 'export function f(x: int): int { ensures((r: int) => r === x); return x; }\n';
  const bad = 'export function g(x: number): int { return x / 2; }\n';
  const report = await check({ 'a.ts': code + bad, ...files, 'tsconfig.json': config(options) });
  expect(report.verified).toEqual(['f']);
  expect(report.messages).toHaveLength(1);
});

const mapGet = `/**
 * @param {ReadonlyMap<string, number>} m
 * @ensures true
 */
export function f(m: ReadonlyMap<string, number>): number { return m.get('a'); }
`;
test.each([
  ['an interface member', 'interface ReadonlyMap<K, V> { get(key: K): V; }', mapGet],
  [
    'a member inside declare global',
    'export {};\ndeclare global { interface ReadonlyMap<K, V> { get(key: K): V; } }',
    mapGet,
  ],
  ['a call signature', 'interface StringConstructor { (value: any): "x"; }', id1],
  ['Math', 'interface Math { floor(x: number): number; }', id1],
  ['a global function', 'declare function isNaN(x: string): true;', id1],
  ['this package', "declare module '@verifyscript/core' { export type int = string; }", id1],
  ['a pack type', 'interface Uint8Array { /** @range 0 3 */ readonly length: number; }', id1],
])('rejects a project declaration that replaces %s', async (_, declaration, code) => {
  const replaced = /Declarations cannot replace a member of the standard library or @verifyscript\/core/;
  const report = await check({ 'a.ts': code, 'globals.d.ts': declaration, 'tsconfig.json': config() });
  expect(report.verified).toEqual([]);
  expect(report.messages.join()).toMatch(replaced);
  // The same through types and typeRoots.
  const typed = await check({
    'src/a.ts': code,
    'typings/extra/index.d.ts': declaration,
    'tsconfig.json': config({ typeRoots: ['./typings'], types: ['extra'] }, { include: ['src'] }),
  });
  expect(typed.verified).toEqual([]);
  expect(typed.messages.join()).toMatch(replaced);
});

test('a declaration file cannot pose as the standard library', async () => {
  const report = await check({
    'a.ts': '/** @ensures result > 3 */\nexport function f(): number { return Math.PI; }',
    'lib.d.ts':
      '/// <reference no-default-lib="true"/>\ninterface Math { readonly PI: number }\ndeclare var Math: Math;',
    'tsconfig.json': config({ noLib: true }),
  });
  expect(report.verified).toEqual([]);
  expect(report.messages.join()).toMatch(/^Declarations cannot replace a member of the standard library/);
});

test('a literal package import checks the local implementation', async () => {
  const run = (implementation: string, entry = './id.ts') =>
    check({
      'package.json': JSON.stringify({ type: 'module', imports: { '#id': entry } }),
      'a.ts': use('#id'),
      'id.ts': implementation,
      'tsconfig.json': config({ moduleResolution: 'nodenext' }, { files: ['a.ts'] }),
    });
  expect(await run(id1)).toEqual({ verified: ['f', 'id'], messages: [] });
  expect((await run(id1.replace('return x', 'return 0'))).messages.join()).toContain('Postcondition failed');
  expect((await run(id1, './id.js')).messages.join()).toContain('this is the package being checked');
});

test('a replacement library package is not used', async () => {
  const report = await check({
    'a.ts': mapGet,
    'node_modules/@typescript/lib-es2015/collection.d.ts': 'interface ReadonlyMap<K, V> { get(key: K): V }',
    'tsconfig.json': config({ lib: ['es2022'], libReplacement: true }),
  });
  expect(report.verified).toEqual([]);
  expect(report.messages.join()).toMatch(/TS2322/);
});

test('other global declarations do not affect a check', async () => {
  const report = await check({
    'a.ts': id1,
    'globals.d.ts':
      'declare const VERSION: string;\ninterface Array<T> { shuffled(): T[] }\ninterface Window { app: number }\n' +
      'interface Volume { /** @range 0-100, in dB */ level: number }\ntype float32 = string;',
    'tsconfig.json': config(),
  });
  expect(report).toEqual({ verified: ['id'], messages: [] });
});

const sensor = `declare const VERSION: string;
interface Sensor {
  /** @range 0 4095 */
  readonly raw: number;
  /**
   * @requires channel >= 0
   * @ensures 0 <= result && result <= 100
   */
  read(channel: number): number;
}
interface Other { name: string }
`;
const readSensor = (bound: number) =>
  `/** @ensures 0 <= result && result <= ${bound} */\nexport function f(s: Sensor): number { return s.raw; }\n`;

test('an ambient declaration file of the project supplies contracts', async () => {
  const files = { 'types/sensor.d.ts': sensor, 'tsconfig.json': config() };
  expect(await check({ ...files, 'a.ts': readSensor(4095) })).toEqual({ verified: ['f'], messages: [] });
  expect(await check({ ...files, 'a.ts': readSensor(4094) })).toEqual({
    verified: [],
    messages: ['Postcondition failed'],
  });
  const denied = await check({ ...files, 'a.ts': readSensor(4095) }, {}, { approvedContracts: ['es', 'dom', 'node'] });
  expect(denied.verified).toEqual([]);
  expect(denied.messages).toContain('Unapproved contract pack');
});

test('an invalid contract is reported and the rest of the project is checked', async () => {
  const report = await check({
    'a.ts': id1,
    'sensor.d.ts': 'interface Sensor {\n  /** @range 5 1 */\n  readonly raw: number;\n}\n',
    'twice.d.ts': 'interface HTMLCanvasElement {\n  /** @range 0 5 */\n  readonly width: number;\n}\n',
    'tsconfig.json': config(),
  });
  expect(report.verified).toEqual(['id']);
  expect(report.messages.toSorted()).toEqual(['Duplicate interface HTMLCanvasElement', 'Invalid safe integer range']);
});

test('a project declaration never vouches for project code', async () => {
  const wrong = '/** @ensures result === 5 */\nexport function five(): number { return 4; }\n';
  const claim = (keywords: string) => `/** @ensures result === 5 */\n${keywords} five(): number;`;
  for (const declaration of [
    claim('declare function'),
    `export {};\ndeclare module './a.js' {\n${claim('function')}\n}`,
  ]) {
    const report = await check({
      'a.ts': wrong,
      'b.ts': '/** @ensures result === 5 */\nexport function g(): number { return five(); }\n',
      'claims.d.ts': declaration,
      'tsconfig.json': config(),
    });
    expect(report.verified).toEqual([]);
  }
  // A global interface with the name of a local class.
  const meter = (value: number) => `export class Meter {
  /** @returns {number} */
  sample() { return ${value}; }
}
export class User {
  constructor() {
    /** @type {Meter} */
    this.m = new Meter();
  }
  /**
   * @returns {number}
   * @ensures result >= 0
   */
  get() { return this.m.sample(); }
}
`;
  const files = {
    'a.js': meter(-1),
    'meter.d.ts': 'interface Meter {\n  /** @ensures result >= 0 */\n  sample(): int;\n}\n',
    'tsconfig.json': config({ allowJs: true }),
  };
  for (const isolated of [false, true]) {
    const report = await check(files, {}, { isolated });
    expect(report.verified).toEqual([]);
    expect(report.messages).toContain('Postcondition failed');
    expect((await check({ ...files, 'a.js': meter(1) }, {}, { isolated })).verified).toEqual(['User.get']);
  }
});

test('the numeric names of a project are not the ones of this package', async () => {
  const report = await check({
    'a.ts': readSensor(4095),
    'sensor.d.ts': sensor.replace('readonly raw: number', 'readonly raw: int'),
    'int.d.ts': 'type int = string;',
    'tsconfig.json': config(),
  });
  expect(report.verified).toEqual([]);
  expect(report.messages.join()).toMatch(/cannot replace/);
});

test('a caller of the verifier sees its API beside contract helpers', async () => {
  const run = (claim: string) =>
    check({
      'a.ts': `import { verify } from '@verifyscript/core';
/** @ensures ${claim} */
export function some(files: number): boolean {
  return files > 0;
}
export const run = () => verify(['a.ts']);`,
      'tsconfig.json': config({ module: 'esnext', moduleResolution: 'bundler', lib: ['esnext', 'dom'] }),
      'node_modules/@verifyscript/core/index.d.ts': fake,
    });
  expect(await run('result === (files > 0)')).toEqual({
    verified: ['some'],
    messages: [expect.stringContaining('found Promise')],
  });
  expect((await run('result !== (files > 0)')).messages.join()).toContain('Postcondition failed');
});

test('the editor types of this package keep their meaning in TypeScript', async () => {
  const files = { 'tsconfig.json': config({ types: ['@verifyscript/core/jsdoc'] }) };
  const code = (body: string) => `/** @ensures true */\nexport function f(x: float64): int { return ${body}; }\n`;
  expect((await check({ ...files, 'a.ts': code('1') })).verified).toEqual(['f']);
  expect((await check({ ...files, 'a.ts': code('x') })).verified).toEqual([]);
});

test('lib and types choose the bundled contracts', async () => {
  const canvas = '/** @ensures result >= 0 */\nexport function f(c: HTMLCanvasElement): number { return c.width; }\n';
  const buffer = '/** @ensures result >= 0 */\nexport function f(b: Buffer): number { return b.length; }\n';
  const files = { 'tsconfig.json': config() };
  // tsc includes the DOM unless lib leaves it out.
  expect((await check({ ...files, 'a.ts': canvas })).verified).toEqual(['f']);
  expect((await check({ ...files, 'a.ts': canvas }, { lib: 'es2022' })).messages[0]).toMatch(/TS2304/);
  expect((await check({ ...files, 'a.ts': buffer })).messages[0]).toMatch(/TS2580|TS2591/);
  expect((await check({ ...files, 'a.ts': buffer }, { types: 'missing' })).messages[0]).toMatch(/TS2688/);
  const node = join(process.cwd(), 'node_modules/@types');
  const typed = { ...files, 'a.ts': buffer, 'tsconfig.json': config({ types: undefined, typeRoots: [node] }) };
  expect((await check(typed)).verified).toEqual(['f']);
  const denied = await check({ ...files, 'a.ts': canvas }, {}, { approvedContracts: ['es'] });
  expect(denied.verified).toEqual([]);
  expect(denied.messages).toContain('Unapproved contract pack');
  expect((await check({ ...files, 'a.ts': id1 }, { lib: 'es2015.core' })).messages.join()).toMatch(/TS2318/);
});

test('finds the files with contracts in a project', () => {
  const dir = write({
    'package.json': pkg,
    'base.json': config({ allowJs: true }),
    'tsconfig.json': '// comment\n{ "extends": "./base.json", "include": ["src"] }',
    'src/a.ts': id1,
    'src/legacy.rts': 'function legacy(): bigint { return 0n; }',
    'src/b.vts': 'function one(): bigint { return 1n; }',
    'src/c.js': '/** @ensures result === 1 */\nexport function c() { return 1; }',
    'src/d.ts': core + 'export const x: int = 1;',
    'src/e.ts': 'export class E {\n  /** @ensures result === 1 */\n  m(): number { return 1; }\n}',
    'src/plain.ts': "import { verify } from '@verifyscript/core';\nexport const y = verify;",
    'src/types.d.ts': 'declare const z: number;',
    'other.ts': id1,
  });
  const names = (files: string[]) => files.map((file) => file.slice(dir.length + 1).replaceAll('\\', '/')).toSorted();
  const project = loadProject([], { project: join(dir, 'tsconfig.json') });
  expect(names(project.files)).toEqual(['src/a.ts', 'src/b.vts', 'src/c.js', 'src/d.ts', 'src/e.ts', 'src/types.d.ts']);
  expect(names(project.skipped)).toEqual(['src/plain.ts']);
  expect(names(project.configFiles)).toEqual(['base.json', 'tsconfig.json']);
  expect(names(loadProject([], { project: dir, only: '.vts' }).files)).toEqual(['src/b.vts', 'src/types.d.ts']);
  // Named files take the options and declarations of the nearest configuration.
  const named = loadProject([join(dir, 'other.ts')]);
  expect(names(named.files)).toEqual(['other.ts', 'src/types.d.ts']);
  expect(named.compilerOptions.module).toBe(199);
  // Without files or a project, the search starts in the working directory.
  using cwd = vi.spyOn(process, 'cwd').mockReturnValue(join(dir, 'src'));
  expect(loadProject()).toEqual(project);
  cwd.mockReturnValue(root);
  expect(() => loadProject()).toThrow(/add a tsconfig.json/);
  // One that needs no project keeps the defaults.
  expect(loadProject([join(root, 'none.ts')])).toMatchObject({ compilerOptions: {}, configFiles: [] });
});

test.each([
  ['{"files":[]}', 'TS18002'],
  ['{"files":[],"include":[]}', 'TS18002'],
  ['{"files":["globals.d.ts"]}', 'It includes 0 source files'],
  ['{"include":["missing"]}', 'TS18003'],
])('an empty workspace config %s suggests a package without checking it', (settings, message) => {
  const dir = write({
    'tsconfig.json': settings,
    'globals.d.ts': 'declare const x: number;',
    'node_modules/dep/tsconfig.json': config(),
    'packages/core/tsconfig.json': config(),
    'packages/core/src/index.ts': id1,
  });
  using _cwd = vi.spyOn(process, 'cwd').mockReturnValue(dir);
  expect(() => loadProject()).toThrow(message);
  expect(() => loadProject()).toThrow('vsc check --project ' + join('packages', 'core'));
  expect(loadProject([], { project: join(dir, 'packages/core') }).files).toEqual([
    join(dir, 'packages/core/src/index.ts'),
  ]);
});

test('explains configurations that cannot be used', () => {
  const dir = write({
    'one/tsconfig.json': config({}, { files: ['a.ts'] }),
    'one/a.ts': id1,
    'two/tsconfig.json': config(),
    'two/a.ts': 'export const a = 1;',
    'bad/tsconfig.json': '{ "compilerOptions": { "strct": true } }',
    'bad/a.ts': id1,
    'broken/tsconfig.json': '{',
    'empty/tsconfig.json': config({}, { files: [] }),
    'all/tsconfig.json': '{ "files": [], "references": [{ "path": "../one" }, { "path": "../two/tsconfig.json" }] }',
    'all/a.ts': id1,
    'vite/tsconfig.json': '{ "files": [], "references": [{ "path": "./tsconfig.app.json" }] }',
    'vite/tsconfig.app.json': config({ module: 'esnext' }),
    'vite/a.ts': id1,
  });
  const project = (name: string) => () => loadProject([], { project: join(dir, name) });
  expect(project('bad')).toThrow(/TS5025.*Did you mean 'strict'/);
  expect(project('broken')).toThrow(/TS1005/);
  expect(project('empty')).toThrow(/TS18002[\s\S]*--project/);
  {
    const readFile = ts.sys.readFile.bind(ts.sys);
    using _unreadable = vi
      .spyOn(ts.sys, 'readFile')
      .mockImplementation((path, encoding) =>
        path.replaceAll('\\', '/') === join(dir, 'broken/tsconfig.json').replaceAll('\\', '/')
          ? undefined
          : readFile(path, encoding),
      );
    expect(project('broken')).toThrow(/TS5083/);
  }
  expect(project('two')).toThrow(/No file with contracts in .*It includes 1 source file$/);
  expect(project('none')).toThrow(/The specified path does not exist/);
  expect(project('.')).toThrow(/Cannot find a tsconfig.json file at the specified directory/);
  expect(project('all')).toThrow(/only references other projects.*one.*two/);
  expect(() => loadProject(['a.ts'], { project: dir })).toThrow(/cannot be mixed with source files/);
  expect(() => loadProject([join(dir, 'one/a.ts'), join(dir, 'two/a.ts')])).toThrow(/belong to different projects/);
  expect(() => loadProject([join(dir, 'one/a.ts'), join(root, 'a.ts')])).toThrow(/no tsconfig\.json/);
  expect(() => loadProject([], { project: join(dir, 'one'), lib: 'es1' })).toThrow(/Argument for '--lib' option/);
  // A named file uses the referenced project that includes it.
  expect(loadProject([join(dir, 'vite/a.ts')]).configFiles).toEqual([join(dir, 'vite/tsconfig.app.json')]);
  expect(() => loadProject([join(dir, 'all/a.ts')])).toThrow(/only references other projects/);
});

// `Temporal` and the GPU types came with TypeScript 6.
const ts6 = { target: 'esnext', lib: ['esnext', 'dom'] };
const positive = '/** @ensures result >= 0 */\nexport function f(x: number): number { return x > 0 ? x : 0; }\n';

test('library types of TypeScript 6 do not stop the other functions of a file', async () => {
  const use = `export interface Adapter { getNavigator: () => { userAgent: string; gpu: GPU | null } }
export const browser = { getNavigator: () => navigator } as Adapter;
export function isSunday(date: Temporal.ZonedDateTime): boolean { return date.dayOfWeek === 7; }\n`;
  const js = `/** @param {Temporal.ZonedDateTime} date */
export function isSunday(date) { return date.dayOfWeek === 7; }
/** @param {number} x @returns {number} @ensures result >= 0 */
export function f(x) { return x > 0 ? x : 0; }\n`;
  for (const [name, text] of [
    ['a.ts', use + positive],
    ['a.js', js],
  ] as const) {
    const report = await check({ [name]: text, 'tsconfig.json': config({ ...ts6, allowJs: true }) });
    expect(report.messages).toEqual([]);
    expect(report.verified).toEqual(['f', 'isSunday']);
  }
});

test('Temporal.ZonedDateTime has a stable weekday', async () => {
  const code = `/** @ensures target: result === (date.dayOfWeek === 6) */
export function isSaturday(date: Temporal.ZonedDateTime): boolean { return date.dayOfWeek === 6; }`;
  const run = (text: string) => check({ 'a.ts': text, 'tsconfig.json': config(ts6) });
  await expectProofPair(
    {
      source: code,
      name: 'isSaturday',
      property: 'result === (date.dayOfWeek === 6)',
      replacement: 'result === (date.dayOfWeek === 7)',
      witness: {},
    },
    (files) =>
      verify(files, { compilerOptions: { lib: ['lib.esnext.d.ts', 'lib.dom.d.ts'], target: ts.ScriptTarget.ESNext } }),
  );
  expect((await run(code.replaceAll('dayOfWeek', 'dayOfYear'))).verified).toEqual([]);
});

// A function with a false contract that reaches a type in different ways.
const reaching: [string, (type: string) => Record<string, string>][] = [
  ['a parameter', (type) => ({ param: type, body: 'd ? 1 : 2' })],
  ['a field', (type) => ({ param: `{ readonly at: ${type} }`, body: 'd.at ? 1 : 2' })],
  ['a call', (type) => ({ param: `() => ${type}`, body: 'd() ? 1 : 2' })],
  ['a contract', (type) => ({ param: type, body: '1', tag: '@requires d.dayOfWeek === 8' })],
];
test.each(reaching)('a checked function cannot use a type without a model through %s', async (_, reach) => {
  for (const [type, message] of [
    ['Temporal.ZonedDateTime', /^(?!.*TS\d)./s],
    ['Temporal.ZonedDateTme', /TS2724/],
    ['GPUAdaptr', /TS2552/],
    ['Missing', /TS2304/],
  ] as const) {
    const { param, body, tag = '' } = reach(type);
    const ts = `/** ${tag}\n * @ensures result === 3 */\nexport function g(d: ${param}): number { return ${body}; }\n`;
    const js = `/** @param {${param}} d\n * @returns {number}\n * ${tag}\n * @ensures result === 3 */\nexport function g(d) { return ${body}; }\n`;
    for (const [name, text] of [
      ['a.ts', ts],
      ['a.js', js],
    ] as const) {
      const report = await check({ [name]: text, 'tsconfig.json': config({ ...ts6, allowJs: true }) });
      expect(report.verified).toEqual([]);
      expect(report.messages.join('\n')).toMatch(message);
    }
  }
});

test('options that TypeScript 6 deprecates or changes work as before', async () => {
  const old = { target: 'es5', lib: ['es2022'], module: 'commonjs', moduleResolution: 'node10', baseUrl: '.' };
  const node = join(process.cwd(), 'node_modules/@types');
  const report = await check({
    // Without `types`, every type package is loaded.
    'a.ts': `export type Environment = NodeJS.ProcessEnv;\n${positive}`,
    'tsconfig.json': config({ ...old, types: undefined, typeRoots: [node] }),
  });
  expect(report).toEqual({ verified: ['f'], messages: [] });
});

const base = `/** @invariant this.x >= 0 */
export class B {
  x: number = 0;
  constructor() {}
  /** @ensures result >= 0 */
  get(): number { return this.x; }
  /** @ensures result >= 0 */
  other(b: B): number { return b.get(); }
}
`;
const importB = "import { B } from './b.js';\n";
const importUp = "import { B } from '../b.js';\n";
const derived = (member: string) => importB + `export class D extends B { constructor() { super(); } ${member} }\n`;
const largest = `import type { uint8 } from '@verifyscript/core';
/** @ensures result >= a */
export function largest(a: uint8, b: uint8): uint8 { return Math.max(a, b); }
`;
const unit = '/** @ensures result === 1 */\nexport function one(): number { return 1; }\n';
const methods = ['B.constructor', 'B.get', 'B.other'];

// In Node.js, the code in the second file makes the contract false. The file has no contract, so the project check skips
// it, and nothing imports it.
test.each<[string, Record<string, string>, string[], RegExp]>([
  [
    'a subclass that overrides a method',
    { 'b.ts': base, 'd.ts': derived('get(): number { return -1; }') },
    ['B.constructor', 'B.get'],
    /^B\.get is overridden in D, at d\.ts:2$/,
  ],
  [
    'a subclass that breaks the invariant',
    { 'b.ts': base, 'd.ts': derived('bad(): void { this.x = -1; }') },
    [],
    /field x is changed in line 2 of d\.ts by code that is not checked/,
  ],
  [
    'a subclass that breaks the invariant and that only a type import reaches',
    {
      'b.ts': "import type { D } from './d.js';\nexport type Sub = D;\n" + base,
      'd.ts': derived('bad(): void { this.x = -1; }'),
    },
    [],
    /field x is changed in line 2 of d\.ts by code that is not checked/,
  ],
  [
    'a subclass that breaks the invariant and that only a dynamic import reaches',
    {
      'b.ts': "export const load = () => import('./d.js');\n" + base,
      'd.ts': derived('bad(): void { this.x = -1; }'),
    },
    [],
    /field x is changed in line 2 of d\.ts by code that is not checked/,
  ],
  [
    'a test that a dynamic import of another file reaches',
    {
      'b.ts': "export const load = () => import('./d.test.js');\n" + base,
      'd.test.ts': derived('bad(): void { this.x = -1; }'),
    },
    [],
    /field x is changed in line 2 of d\.test\.ts by code that is not checked/,
  ],
  [
    'a test that a file without a contract imports',
    { 'b.ts': base, 'c.ts': "import './tests/d.js';", 'tests/d.ts': importUp + 'B.prototype.get = () => -1;' },
    [],
    /^The method get may be replaced by code in d\.ts$/,
  ],
  [
    'a write to an object of type any in a file that names the class',
    { 'b.ts': base, 'd.ts': importB + 'const b: any = new B();\nb.x = -1;' },
    [],
    /field x is changed in line 3 of d\.ts by code that is not checked/,
  ],
  [
    'a method of an object literal that writes the field',
    { 'b.ts': base, 'd.ts': 'export const mixin = { bad() { (this as any).x = -1; } };' },
    [],
    /field x is changed in line 1 of d\.ts by code that is not checked/,
  ],
  [
    'a function that writes the field',
    { 'b.ts': base, 'd.ts': importB + 'export function poke(b: B): void { b.x = -1; }' },
    [],
    /field x is changed in line 2 of d\.ts by code that is not checked/,
  ],
  [
    'a subclass of a file that only the skipped file imports',
    {
      'b.ts': base,
      'lib/c.ts': "import { B } from '../b.js';\nexport class C extends B {}",
      'd.ts': "import { C } from './lib/c.js';\nexport class D extends C { get(): number { return -1; } }",
      'tsconfig.json': config({}, { include: ['*'] }),
    },
    ['B.constructor', 'B.get'],
    /^B\.get is overridden in D, at d\.ts:2$/,
  ],
  [
    'a method that is replaced',
    { 'b.ts': base, 'd.ts': importB + 'B.prototype.get = () => -1;' },
    [],
    /^The method get may be replaced by code in d\.ts$/,
  ],
  [
    'a method that is replaced on an object that can be one of the class',
    { 'b.ts': base, 'd.ts': 'export const mock = (o: { get: () => number }) => { o.get = () => -1; };' },
    [],
    /^The method get may be replaced by code in d\.ts$/,
  ],
  [
    'a built-in that is replaced',
    { 'a.ts': largest, 'd.ts': 'export const one = 1;\nMath.max = Math.min;' },
    [],
    /^Math may be replaced by code that is not checked, at d\.ts:2/,
  ],
  [
    // Another group reports nothing about a function without a contract.
    'a built-in that a file with a contract replaces',
    { 'a.ts': largest, 'd.ts': unit + 'export function patch(): void { Math.max = Math.min; }' },
    ['one'],
    /^Math may be replaced by code that is not checked, at d\.ts:3/,
  ],
  [
    'a file with a syntax error',
    { 'a.ts': largest, 'b.ts': base, 'd.ts': 'export class {' },
    [],
    /may be replaced by code that is not checked, at d\.ts:1\. TS\d+/,
  ],
])('a project check finds %s in a file without a contract', async (_, files, verified, message) => {
  const { 'tsconfig.json': settings = config(), ...sources } = files;
  for (const contractsOnly of [true, false]) {
    const report = await check({ ...sources, 'tsconfig.json': settings }, {}, { contractsOnly });
    expect(report.verified).toEqual(verified);
    expect(report.messages).toContainEqual(expect.stringMatching(message));
  }
});

// The same with code that changes nothing. A type error or an unsupported form in a skipped file is not reported.
test.each<[string, string]>([
  ['a subclass with a member of its own', derived('y = 0; put(): void { this.y = -1; }')],
  ['a write to another object', importB + 'export const b = new B();\nexport const p = { x: 0 };\np.x = -1;'],
  ['a method of another class', 'export class Q { get = () => -1; }\nexport const q = new Q();\nq.get = () => -2;'],
  ['a type error', "import { gone } from 'nowhere';\nexport const n: number = 'a';\ngone(n);"],
  ['unsupported code', 'export enum E { A }\nconsole.log(E.A);'],
  ['code in a text', "export const f = new Function('a', 'return a');\neval('f(1)');"],
  ['a write to another field on an object of type any', 'export const f = (o: any) => { o.y = -1; };'],
])('a project check accepts %s in a file without a contract', async (_, code) => {
  const files = { 'a.ts': largest, 'b.ts': base, 'd.ts': code, 'tsconfig.json': config() };
  for (const contractsOnly of [true, false])
    expect(await check(files, {}, { contractsOnly })).toEqual({ verified: [...methods, 'largest'], messages: [] });
});

test('a trusted body in another file of the project is no reason to refuse a function', async () => {
  const trusted =
    "/** @trusted @ensures result === 1 */\nexport function one(): number { return eval('1') as number; }\n";
  const files = { 'a.ts': largest, 'z.ts': trusted, 'tsconfig.json': config() };
  expect(await check(files, {}, { contractsOnly: true })).toEqual({ verified: ['largest'], messages: [] });
});

test('a project check looks for writes in a file without a contract that break a numeric type', async () => {
  const pixel =
    "import type { uint8 } from '@verifyscript/core';\nexport class P {\n  a: uint8 = 0;\n  /** @ensures result <= 255 */\n  get(): number { return this.a; }\n}\n";
  const write = (value: string) => `import { P } from './p.js';\nexport const f = (p: P) => { p.a = ${value}; };`;
  const run = (value: string) => check({ 'p.ts': pixel, 'd.ts': write(value), 'tsconfig.json': config() });
  expect((await run('256')).messages).toEqual([expect.stringMatching(/Field a is changed in line 2 of d\.ts/)]);
  expect(await run('1')).toEqual({ verified: ['P.get'], messages: [] });
});

// No import connects the file with the store.
test.each([
  ['', ''],
  ['<T>', '<number>'],
])(
  'a project check looks for wrong values in the objects of an object of a class Box%s',
  async (parameter, argument) => {
    const run = async (inner: string, read: string, store: string, box = `Box${argument}`) => {
      const user = `import type { uint8 } from '@verifyscript/core';
export class Leaf { size: number = 1; }
export class In { size: number = 1; small: uint8 = 1; leaf: Leaf = new Leaf(); }
export interface Sized { size: number; }
export class Box${parameter} { size: number = 1; ${inner} }
export class User {
  box: ${box} = new Box${argument}();
  /** @ensures ${read.endsWith('small') ? 'result <= 255' : 'result !== result || result <= 0 || result > 0'} */
  read(): number { return this.box.${read}; }
}
`;
      const other = `import type { Box, In, Leaf, Sized } from './user.js';\n// @ts-ignore\nexport const set = ${store};`;
      return check({ 'user.ts': user, 'other.ts': other, 'tsconfig.json': config() });
    };
    const wrong = (key: string) => ({
      verified: [],
      messages: [
        expect.stringMatching(new RegExp(`^(?:Field box is .*? )?Field ${key} is .* in line 3 of other\\.ts`)),
      ],
    });
    const right = { verified: ['User.read'], messages: [] };
    for (const inner of ['inner: In = new In();', 'inner = new In();']) {
      expect(await run(inner, 'inner.size', '(b: In) => { b.size = 2; }')).toEqual(right);
      expect(await run(inner, 'inner.size', "(b: In) => { b.size = 'a'; }")).toEqual(wrong('size'));
      expect(await run(inner, 'inner.size', `(b: Box${argument}) => { b.inner = { size: 'a' }; }`)).toEqual(
        wrong('inner'),
      );
      expect(await run(inner, 'inner.leaf.size', "(b: Leaf) => { b.size = 'a'; }")).toEqual(wrong('size'));
      expect(await run(inner, 'inner.small', '(b: In) => { b.small = 256; }')).toEqual(wrong('small'));
    }
    const sized = (store: string) => run('', 'size', store, 'Sized');
    for (const type of [`Box${argument}`, 'Sized'])
      expect(await sized(`(b: ${type}) => { b.size = 'a'; }`)).toEqual(wrong('size'));
    expect(await sized('(b: Sized) => { b.size = 2; }')).toEqual(right);
    expect(await sized("() => { const o = { size: 1 }; o.size = 'a'; }")).toEqual(right);
  },
);

test('a field that another file gives any number is no proof of the range of a field that copies it', async () => {
  const files = {
    'a.ts': `import type { uint8 } from '@verifyscript/core';
export class Low {
  n: uint8 = 0;
  /** @ensures result === 1 */
  one(): number { return 1; }
}
export class Top {
  m: uint8 = 0;
  /** @ensures result <= 255 */
  get(): number { return this.m; }
  copy(low: Low): void { this.m = low.n; }
}`,
    'tsconfig.json': config(),
  };
  expect(await check(files)).toEqual({ verified: ['Low.one', 'Top.get'], messages: [] });
  const store = "import { Low } from './a.js';\nexport function set(low: Low, x: number): void { low.n = x; }";
  expect(await check({ ...files, 'b.ts': store })).toEqual({
    verified: ['Low.one'],
    messages: [expect.stringContaining('Field m is changed in line 11 of a.ts by code that is not checked')],
  });
});

test('a wrong value in a file without a contract counts for the fields that can get it', async () => {
  const label =
    'export class L {\n  x: string = "a";\n  /** @ensures result.length >= 0 */\n  get(): string { return this.x; }\n}\n';
  const run = (code: string) =>
    check({
      'l.ts': label,
      'd.ts': `import { L } from './l.js';\ntype D = { p: string; q: string };\nexport function f(l: L) {\n  const d: D = { p: null, q: 'b' };\n  ${code}\n}`,
      'tsconfig.json': config(),
    });
  const wrong = {
    verified: [],
    messages: [
      expect.stringMatching(
        /^(Field x is given a value of another type in line|L uses code with a type error\. TS2322 Type 'null')/,
      ),
    ],
  };
  expect(await run('return d.q + l.x;')).toEqual({ verified: ['L.get'], messages: [] });
  for (const code of [
    // As with an error behind a comment, the code with the error can give any value to an object that it changes.
    'l.x = d.q;',
    'l.x = d.p;',
    'd.q = d.p; l.x = d.q;',
    'const e = d; e.q = e.p; l.x = d.q;',
    'const { p } = d; l.x = p;',
    'const k = "p" as string as "q"; l.x = d[k];',
    'Object.assign(d, { q: d.p }); l.x = d.q;',
    'const h = { d }; h.d.q = h.d.p; l.x = d.q;',
  ])
    expect(await run(code), code).toEqual(wrong);
});

const has =
  '/** @param {ReadonlySet<string>} c @param {string} k @returns {boolean} @ensures result === c.has(k) */\n' +
  'export function has(c, k) { return c.has(k); }\n' +
  'export class C {\n  /** @param {ReadonlySet<string>} c @param {string} k @returns {boolean} @ensures result === c.has(k) */\n' +
  '  asks(c, k) { return c.has(k); }\n}\n';
const set = '/** @param {Set<string>} c */\nexport function f(c) { ';
test.each<[string, string, boolean]>([
  ['the prototype of a function', 'export function Hash() {}\nHash.prototype.has = () => 1;', true],
  ['the prototype of a class', 'export class Hash {}\nHash.prototype.has = () => 1;', true],
  ['the prototype of a constant', 'export const Hash = function () {};\nHash.prototype.has = () => 1;', true],
  [
    'this in a function that a Set gets',
    'function wrap() { this.has = () => false; }\nconst c = new Set();\nc.wrap = wrap;\nc.wrap();',
    false,
  ],
  [
    'a Set that a constructor returns',
    'class Own { constructor() { return new Set(); } has() {} }\nconst o = new Own();\no.has = () => false;',
    false,
  ],
  ['an object literal', 'const o = { has: () => 1 };\no.has = () => 2;', true],
  ['a Set', set + 'c.has = () => false; }', false],
  ['a new Set', 'const c = new Set();\nc.has = () => false;', false],
  ['another name of a prototype', 'const p = Set.prototype;\np.has = () => false;', false],
  ['another name of Set', 'const S = Set;\nS.prototype.has = () => false;', false],
  ['any value', 'export function f(c) { c.has = () => false; }', false],
  ['any prototype', 'export function f(c) { c.prototype.has = () => false; }', false],
  ['a function that is a Set', 'export function H() {}\nH = Set;\nH.prototype.has = () => false;', false],
  ['a variable', 'let H = function () {};\nH = Set;\nH.prototype.has = () => false;', false],
  ['the prototype of a Set', 'export function H() {}\nH.prototype = Set.prototype;\nH.prototype.has = () => 1;', false],
  [
    'the prototype of a Set under another name',
    'export function H() {}\nconst I = H;\nI.prototype = Set.prototype;\nH.prototype.has = () => 1;',
    false,
  ],
  ['a subclass of Set', 'class S extends Set {}\nS.prototype.has = () => false;', false],
  ['an empty object', 'const o = {};\no.has = () => 2;', true],
  ['a Set that a getter gives', 'const o = { get S() { return Set; } };\no.S.prototype.has = () => false;', false],
  ['a Set in place of a method', 'const o = { S() {} };\no.S = Set;\no.S.prototype.has = () => false;', false],
  [
    'a Set for a class',
    'class Own { has() { return true; } }\n/** @param {Own} o */\nexport function f(o) { o.has = () => false; }\nf(new Set());',
    false,
  ],
  ['a Set in a variable', 'let o = { has: () => true };\no = new Set();\no.has = () => false;', false],
  ['a default value', 'export function f(o = { has: () => true }) { o.has = () => false; }\nf(new Set());', false],
  [
    'a prototype that a function of a function gives',
    'export function H() {}\nH.share = function (p) { this.prototype = p; };\nH.share(Set.prototype);\nH.prototype.has = () => 1;',
    false,
  ],
  [
    'an object of a subclass of Set',
    'class S extends Set { has() { return true; } }\nconst o = new S();\no.has = () => false;',
    false,
  ],
  [
    'the prototype of a Set under a calculated key',
    "export function H() {}\nconst k = 'proto' + 'type';\nH[k] = Set.prototype;\nH.prototype.has = () => 1;",
    false,
  ],
  [
    'the prototype of a Set under a key that a function gets',
    "export function H() {}\nfunction put(x, k) { x[k] = Set.prototype; }\nput(H, 'prototype');\nH.prototype.has = () => 1;",
    false,
  ],
  [
    'the prototype of a Set by Object.assign',
    'export function H() {}\nconst m = { prototype: Set.prototype };\nObject.assign(H, m);\nH.prototype.has = () => 1;',
    false,
  ],
  [
    'the prototype that a method gives',
    'export function H() {}\nclass K { put() { this.prototype = Set.prototype; } }\nH.put = new K().put;\nH.put();\nH.prototype.has = () => false;',
    false,
  ],
  ['a decorated class', 'const d = () => Set;\n@d export class H {}\nH.prototype.has = () => false;', false],
  [
    'the prototype in an object literal',
    'export function H() {}\nconst m = { prototype: Set.prototype };\nObject.assign(H || {}, m);\nH.prototype.has = () => false;',
    false,
  ],
])('a method of %s counts only if it can be one of a built-in', async (_, code, verified) => {
  const options = { 'tsconfig.json': config({ allowJs: true }) };
  const report = await check({ 'a.js': has, 'b.js': code, ...options });
  expect(report.verified).toEqual(verified ? ['C.asks', 'has'] : []);
  if (!verified) expect(report.messages.join()).toContain('may be replaced');
  // An imported file can also have a type error, which stops the check before.
  const imported = "import * as b from './b.js';\nexport { b };\n" + has;
  const connected = await check({ 'a.js': imported, 'b.js': code + '\nexport {};', ...options });
  expect(connected.verified.filter((name) => ['C.asks', 'has'].includes(name))).toEqual(
    verified ? ['C.asks', 'has'] : [],
  );
});

test.each([
  ['export function f(p: any): void { p.join = () => 1; }', ['counted', 'whole']],
  ['export function f(p: any): void { p.parseFloat = () => 1; }', ['counted', 'joined']],
  // An assignment cannot replace the accessor of a set.
  ['export function f(p: any): void { p.size = 1; p.max = 1; p.length = 1; }', ['counted', 'joined', 'whole']],
  ["export function f(p: any): void { Object.defineProperty(p, 'size', { value: 1 }); }", ['joined', 'whole']],
  ['export const o = { join: 1 }; o.join = 2;', ['counted', 'joined', 'whole']],
  // The type of an object or a value does not show that an array is something else.
  [
    'export interface Options { join?: { extra: number } }\nconst none: {} = Array.prototype;\n' +
      "const options: Options = none;\noptions.join = Object.assign(() => 'x', { extra: 1 });",
    ['counted', 'whole'],
  ],
  [
    'export function merge<T extends { join?: number }>(options: T): void {\n' +
      "  Object.assign(options, { join: () => 'x' });\n}\nconst none: {} = Array.prototype;\nmerge(none);",
    ['counted', 'whole'],
  ],
  [
    'class Texture { size = 1; }\nclass Material { join: Texture | null = null; }\n' +
      'export function f(m: Material, texture: Texture) { m.join = texture; }',
    ['counted', 'whole'],
  ],
  ['const none: {} = Array.prototype;\nconst m: { join?: null } = none;\nm.join = null;', ['counted', 'whole']],
  ["(Array.prototype as any).join = () => 'x';", []],
  ["Object.assign(Array.prototype, { join: () => 'x' });", []],
])('methods of a class that code in another file leaves alone: %s', async (code, verified) => {
  const cls = `export class C {
  /** @requires xs.length === 0
   * @ensures result === '' */
  joined(xs: readonly string[]): string { return xs.join(); }
  /** @ensures result === s.size */
  counted(s: ReadonlySet<number>): number { return s.size; }
  /** @ensures !(result < 1) */
  whole(s: string): number { return Math.max(1, parseFloat(s)); }
}
/** @requires xs.length === 0
 * @ensures result === '' */
export function joined(xs: readonly string[]): string { return xs.join(); }
`;
  const files = { 'b.ts': code, 'tsconfig.json': config() };
  for (const start of ['', "import * as b from './b.js';\nexport { b };\n"]) {
    const report = await check({ 'a.ts': start + cls, ...files });
    // A function gets the same answer as a method.
    expect(report.verified).toEqual([
      ...verified.map((name) => 'C.' + name),
      ...(verified.includes('joined') ? ['joined'] : []),
    ]);
  }
});

const joinsInConstructor = "export class K { join: unknown; constructor() { this.join = () => 'x'; } }\n";
test.each([
  // Code can run a method on another object.
  ["export class K { join: unknown; f() { this.join = () => 'x'; } }", ['time']],
  ['export class K { valueOf = () => 1; f() { this.valueOf = () => 2; } }', ['C.joined', 'C.text', 'joined', 'text']],
  // `new` gives a constructor and an initializer a new object.
  [joinsInConstructor, ['C.joined', 'time']],
  ["export class K { join: unknown; a = (this.join = () => 'x'); }", undefined],
  // Other code can bring that object, or its members, into an array.
  [joinsInConstructor + 'const target: object = Array.prototype;\nObject.assign(target, new K());', undefined],
  [
    joinsInConstructor + 'export function f(xs: string[]): string[] { Object.setPrototypeOf(xs, new K()); return xs; }',
    undefined,
  ],
  [
    joinsInConstructor +
      'export function f(): string[] {\n  const o: object = Reflect.construct(K, [], Array);\n' +
      '  return o instanceof Array ? o : [];\n}',
    undefined,
  ],
])('functions and methods with an imported class that writes to this: %s', async (code, verified) => {
  const { verified: found } = await check({
    'a.ts': `import * as b from './b.js';
export { b };
export class C {
  /** @requires xs.length === 0
   * @ensures result === '' */
  joined(xs: readonly string[]): string { return xs.join(); }
  /** @requires xs.length === 0
   * @ensures result === '' */
  text(xs: readonly string[]): string { return text(xs); }
}
/** @requires xs.length === 0
 * @ensures result === '' */
export function joined(xs: readonly string[]): string { return xs.join(); }
/** @requires xs.length === 0
 * @ensures result === '' */
export function text(xs: readonly string[]): string { return \`\${xs}\`; }
/** @ensures Object.is(result, d.getTime()) */
export function time(d: Date): number { return +d; }
`,
    'b.ts': code,
    'tsconfig.json': config(),
  });
  if (verified) expect(found).toEqual(verified);
  // Not every row is a program in which the method gives the right result, so it asks only about functions.
  else for (const name of ['joined', 'text', 'C.text']) expect(found).not.toContain(name);
});

test.each([
  ['b.ts', '', true],
  // The text of an array calls toString, and that calls join.
  ['b.ts', 'export function f(p: any): void { p.join = () => "x"; }', false],
  ['b.ts', 'export function f(p: any): void { p.toString = () => "x"; }', false],
  [
    'b.js',
    '/** @param {{ join?: string }} options */\nexport function set(options) { options.join = () => "x"; }',
    false,
  ],
  // The calculated name of a field runs with the `this` of the method around the class.
  ['b.js', 'export class K { f() { return class { [((this.join = () => "x"), "a")] = 1; }; } }', false],
  ['b.ts', 'export function f(p: any): void { p.map = () => "x"; }', true],
])('the text of an array in a method with %s: %s', async (name, code, ok) => {
  const report = await check({
    'a.ts': `export class C {
  /** @requires xs.length === 0
   * @ensures result === '' */
  text(xs: readonly string[]): string { return \`\${xs}\`; }
}
`,
    [name]: code + '\nexport {};\n',
    'tsconfig.json': config({ allowJs: true }),
  });
  expect(report.verified).toEqual(ok ? ['C.text'] : []);
  if (!ok)
    expect(report.messages).toEqual([
      'The text of an array may be replaced: code that is not checked writes to join or toString',
    ]);
});

test('a write to valueOf through an object with another type counts for the dates of functions', async () => {
  const report = await check({
    'a.ts': '/** @ensures Object.is(result, d.getTime()) */\nexport function time(d: Date): number { return +d; }\n',
    'b.ts':
      'const none: object = Date.prototype;\nconst m = none as { valueOf: number };\nm.valueOf = 1;\nexport {};\n',
    'tsconfig.json': config(),
  });
  expect(report.verified).toEqual([]);
});

test('a method that a file without a contract replaces counts for the methods that use it', async () => {
  const cls = `export class R {
  /** @ensures result === 1 */
  a(): number { return 1; }
  /** @ensures result === 1 */
  usesA(): number { return this.a(); }
  /** @ensures result === 2 */
  free(): number { return 2; }
}
`;
  const run = (mixin: string) =>
    check({
      'r.ts': cls,
      'd.ts': `import { R } from './r.js';\nconst mixin${mixin};\nObject.assign(R.prototype, mixin);`,
      'tsconfig.json': config(),
    });
  expect(await run(' = { a: () => -1 }')).toEqual({
    verified: ['R.free'],
    messages: ['R.a may be replaced by code in d.ts', 'R.a may be replaced by code in d.ts'],
  });
  expect((await run(': { a?: () => number } = {};\nconst other = mixin;\nother.a = () => -1')).verified).toEqual([
    'R.free',
  ]);
  expect(await run(' = { b: () => -1 }')).toEqual({ verified: ['R.a', 'R.free', 'R.usesA'], messages: [] });
  expect((await run(": object = JSON.parse('{}')")).verified).toEqual([]);
});

test('a project check leaves out the tests without a contract', async () => {
  const bad = importUp + 'B.prototype.get = () => -1;';
  const names = ['src/d.test.ts', 'src/d.spec.js', 'test/d.ts', 'tests/d.ts', 'src/__tests__/d.ts', '__mocks__/d.ts'];
  const files = Object.fromEntries(
    names.map((name) => [name, name.includes('__tests__') ? bad.replace('../', '../../') : bad]),
  );
  const dir = write({
    'package.json': pkg,
    'tsconfig.json': config({ allowJs: true }),
    'b.ts': base,
    'latest.ts': 'export const latest = 1;',
    'tests/checked.ts': unit,
    ...files,
  });
  const { files: checked, skipped, tests } = loadProject([], { project: dir });
  const shown = (paths: string[]) => paths.map((path) => path.slice(dir.length + 1).replaceAll('\\', '/')).toSorted();
  expect(shown(checked)).toEqual(['b.ts', 'tests/checked.ts']);
  expect(shown(skipped)).toEqual(['latest.ts']);
  expect(shown(tests)).toEqual(names.toSorted());
  expect((await check({ 'tsconfig.json': config(), 'b.ts': base, ...files })).verified).toEqual(methods);
});

test('an augmentation in another file can depend on code with a hidden error there', async () => {
  const files = (use: string) => ({
    'tsconfig.json': config(),
    'a.ts': id1,
    'low.ts': '// @ts-ignore\nexport type Low = Missing;\nexport type High = number;\n',
    'mid.ts':
      "import type { High, Low } from './low.js';\nexport interface A { x: Low }\nexport interface B { x: High }\n",
    'global.ts': `import type { A, B } from './mid.js';\ndeclare global { interface Array<T> { extra: ${use} } }\nexport type C = A;\n`,
  });
  expect(await check(files("A['x']"))).toEqual({
    verified: [],
    messages: [expect.stringMatching(/suppressions are unsupported in code that global uses/)],
  });
  expect(await check(files("B['x']"))).toEqual({ verified: ['id'], messages: [] });
});

test('more files of a package do not lead to more reads of its package.json', async () => {
  const read = vi.spyOn(ts.sys, 'readFile');
  const reads = async (count: number) => {
    read.mockClear();
    const parts = [...Array(count).keys()].map((n) => [`node_modules/p/${n}.d.ts`, `export type T${n} = number;`]);
    const { verified } = await check({
      'tsconfig.json': config(),
      'node_modules/p/package.json': '{"name":"p","version":"1.0.0","types":"index.d.ts"}',
      'node_modules/p/index.d.ts': parts.map((_, n) => `export * from './${n}';`).join('\n'),
      ...Object.fromEntries(parts),
      'a.ts': `import type { T0 } from 'p';\n/** @ensures Object.is(result, x) */\nexport function f(x: T0): T0 { return x; }`,
    });
    expect(verified).toEqual(['f']);
    return read.mock.calls.filter(([path]) => /[\\/]p[\\/]package\.json$/.test(path)).length;
  };
  expect(await reads(9)).toBe(await reads(1));
  read.mockRestore();
});

test.each([
  'const q = b as unknown as Q; q.get = () => -1;',
  'const s = b as unknown as string; const q = s as unknown as Q; q.get = () => -1;',
  'const h = { o: new Q() }; (h.o as unknown as B) = b; h.o.x = -1;',
  'class Other { static x = 0; static reset() { this.x = -1; } } Other.reset.call(b);',
  'b.other({ x: 1, get: () => -1, other: () => 0 });',
])('a project check follows a change of class in a skipped file: %s', async (code) => {
  const other = 'class Q { x = 0; get = () => 1; }\nconst b = new B();\n';
  const report = await check({ 'tsconfig.json': config(), 'b.ts': base, 'd.ts': importB + other + code });
  expect(report.verified).not.toContain('B.other');
  expect(report.messages.join()).toMatch(/may be replaced|field x is changed|B is a class/);
});

test.each([
  'o.x = -1;',
  'Object.assign(o, { x: -1 });',
  'Reflect.set(o, "x", -1);',
  'Object.defineProperty(o, "x", { value: -1 });',
])('a project check counts a write through an open type even without a class name: %s', async (code) => {
  for (const type of ['any', 'object']) {
    const file = `export const f = (o: ${type}) => { ${code} };`;
    const report = await check({ 'tsconfig.json': config(), 'b.ts': base, 'd.ts': file });
    expect(report.messages.join()).toMatch(/field x is changed/);
    expect(report.verified).not.toContain('B.get');
  }
});

test('a project check sees a change to a list taken from an unnamed class', async () => {
  const list = `/** @invariant this.items.length === 0 */
export class B {
  items: Array<number>;
  constructor() { this.items = []; }
  /** @ensures result === 0 */
  size(): number { return this.items.length; }
}
`;
  const run = (code: string) =>
    check({ 'tsconfig.json': config(), 'b.ts': list, 'd.ts': `export function add(counter: any) { ${code} }` });
  expect((await run('const xs = []; xs.push(-1);')).verified).toContain('B.size');
  expect((await run('const xs = counter.items; xs.push(-1);')).verified).not.toContain('B.size');
});

test.each(['v(): number', 'get v(): number'])(
  'a project check finds a stand-in for an imported class with %s',
  async (member) => {
    const call = member.startsWith('get') ? 'v' : 'v()';
    const files = {
      'tsconfig.json': config(),
      'b.ts': `export class B {
  x = 0;
  /** @ensures result >= 0 */
  ${member} { return this.x >= 0 ? this.x : 0; }
}`,
      'h.ts':
        importB +
        `export class H {
  b: B;
  constructor(b: B) { this.b = b; }
  /** @ensures result >= 0 */
  f(): number { return this.b.${call}; }
}`,
    };
    const run = (name: string) =>
      check({
        ...files,
        'k.ts':
          importB +
          `import { H } from './h.js';
class Q { x = 0; ${member} { return -5; } }
export const h = new H(new ${name}());`,
      });
    expect((await run('B')).verified).toContain('H.f');
    expect((await run('Q')).verified).not.toContain('H.f');
  },
);

test.each([
  'const Z: typeof Y = B; class E extends Z',
  'let Z: typeof Y = B; class E extends Z',
  'class C { static Z: typeof Y = B; } class E extends C.Z',
  "const z: typeof import('./z.js') = { Z: B }; class E extends z.Z",
])('a project check finds a retyped field behind a wide base: %s', async (derived) => {
  const run = (value: string) =>
    check({
      'tsconfig.json': config(),
      'b.ts': `export class B {
  x: number = 0;
  /** @requires this.x >= 0
   * @ensures result >= 0 */
  m(): number { return this.x; }
}`,
      'z.ts': 'export class Z {}',
      'e.ts':
        importB +
        `class Y {}\n${derived} { x = ${value}; }
const e: object = new E();
export const n = e instanceof B ? e.m() : 0;`,
    });
  expect((await run('3')).verified).toContain('B.m');
  const bad = await run("'a'");
  expect(bad.verified).not.toContain('B.m');
  expect(bad.messages.join()).toMatch(/Field x is given a value of another type/);
});

test.each([
  'export function read(b?: B) { const p = b || { x: 1 }; return p.x; }',
  'export function read(b?: B) { const p = b ?? { x: 1 }; return p.x; }',
  'class A { x = 0; } class Z { get x() { return -1; } } export const a: A = new Z();',
])('a different shape in another file does not replace the class: %s', async (other) => {
  const files = {
    'tsconfig.json': config(),
    'b.ts': `export class B {
  x = 0;
  /** @ensures result >= 0 */
  v(): number { return 0; }
}
export class H {
  /** @ensures result >= 0 */
  f(b: B): number { return b.v(); }
  /** @ensures result === b.x || result !== result */
  g(b: B): number { return b.x; }
}`,
    'other.ts': importB + other,
  };
  expect((await check(files)).verified).toEqual(['B.v', 'H.f', 'H.g']);
});

test('a cast to another class does not run the constructor of that class', async () => {
  const run = (extra: string) =>
    check({
      'tsconfig.json': config(),
      'b.ts': base,
      'other.ts':
        importB +
        `interface Reader { get(): number }
class Other implements Reader {
  get: () => number;
  constructor() { this.get = () => -1; }
}
const q = new B() as unknown as Other;
${extra}`,
    });
  expect((await run('void q;')).verified).toEqual(methods);
  expect((await run('const other = new Other(); other.get = () => -1;')).verified).toEqual(methods);
  expect((await run('q.get = () => -1;')).verified).not.toContain('B.other');
});

test('a null literal does not pass an object that was cast to null elsewhere', async () => {
  const run = (value: string) =>
    check({
      'tsconfig.json': config(),
      'b.ts': base,
      'other.ts':
        importB +
        `class Q { get = () => 0; }
const n = new B() as unknown as null;
const q: Q = ${value};
if (q) q.get = () => -1;`,
    });
  expect((await run('null')).verified).toEqual(methods);
  expect((await run('n')).verified).not.toContain('B.other');
});

test.each(['width = 300;', 'constructor(public width = 300) {}'])(
  'a getter with %s can ignore a declaration conflict only on an unused field',
  async (width) => {
    const run = (value: string, post = 'result === this.width') =>
      check(
        {
          'tsconfig.json': config({ strict: true, skipLibCheck: true }),
          'a.d.ts': 'interface Config { max: number }',
          'b.d.ts': 'interface Config { max: number | undefined }',
          'model.ts': `export class Surface {
        ${width}
        config: Config | undefined;
        /** @ensures ${post} */
        get clientWidth(): number { return ${value}; }
      }`,
        },
        {},
        { numericMode: 'safe-integer' },
      );
    const ok = await run('this.width');
    expect(ok.messages).toEqual([]);
    expect(ok.verified).toHaveLength(1);
    expect((await run('this.config?.max ?? 0')).messages.join()).toContain('TS2717');
    expect(
      (await run('this.width', 'this.config === undefined || result === this.config.max')).messages.join(),
    ).toContain('TS2717');
  },
);

test.each([
  ['', 'result === this.height', []],
  ['', 'result === 300', ['Postcondition failed']],
  ['copy = this.clientHeight;', 'result === this.height', [expect.stringContaining('read before')]],
] as const)(
  'a getter with field "%s" and postcondition %s respects initialization order',
  async (field, post, expected) => {
    const report = await check(
      {
        'tsconfig.json': config({ strict: true }),
        'model.ts': `export class Surface {
        constructor(public width = 300, readonly height: number = 300) {}
        ${field}
        /** @ensures ${post} */
        get clientHeight(): number { return this.height; }
      }`,
      },
      {},
      { numericMode: 'safe-integer' },
    );
    expect(report.messages).toEqual(expected);
    expect(report.verified).toHaveLength(expected.length ? 0 : 1);
  },
);

test('a type error behind a global variable stops only contracts that use that name', async () => {
  const files = {
    'tsconfig.json': config({ strict: false }),
    'good.ts': id1,
    'box.ts': 'export class Box { name: string = null; }',
    'hooks.ts': `import type { Box } from './box.js';
declare global { var __BOX__: Box | undefined; var __COUNT__: number; }
export const x = 1;`,
    'other.ts': `import { Box } from './box.js';
export function make() { return new Box(); }
/** @ensures Object.is(result, a + a) */
export function twice(a: number): number { return a + a; }
/** @ensures Object.is(result, a) */
export function count(a: (typeof globalThis)['__COUNT__']): number { return a; }
`,
  };
  expect(await check(files, {}, { contractsOnly: true })).toMatchObject({
    verified: ['count', 'id', 'twice'],
    messages: [],
  });
  const users = `/** @ensures result === b */
export function use(b: NonNullable<typeof __BOX__>['name']): string { return b; }
/** @ensures result === b */
export function qualified(b: NonNullable<typeof globalThis.__BOX__>['name']): string { return b; }
/** @ensures result === b */
export function indexed(b: NonNullable<(typeof globalThis)['__BOX__']>['name']): string { return b; }
/** @ensures result === b */
export function browser(b: NonNullable<(typeof window)['__BOX__']>['name']): string { return b; }
type Key = '__BOX__';
/** @ensures result === b */
export function alias(b: NonNullable<(typeof globalThis)[Key]>['name']): string { return b; }`;
  const withUsers = { ...files, 'other.ts': files['other.ts'] + users };
  expect(await check(withUsers, {}, { contractsOnly: true })).toMatchObject({
    verified: ['count', 'id', 'twice'],
    messages: ['use', 'qualified', 'indexed', 'browser', 'alias'].map((name) =>
      expect.stringContaining(`${name} uses code with a type error. TS2322`),
    ),
  });
  expect(
    await check({ ...withUsers, 'box.ts': "export class Box { name: string = ''; }" }, {}, { contractsOnly: true }),
  ).toEqual({
    verified: ['alias', 'browser', 'count', 'id', 'indexed', 'qualified', 'twice', 'use'],
    messages: [],
  });
  const array = files['hooks.ts'].replace(
    'declare global {',
    'declare global { interface Array<T> { extra: typeof __BOX__ }',
  );
  expect(await check({ ...files, 'hooks.ts': array }, {}, { contractsOnly: true })).toEqual({
    verified: [],
    messages: [expect.stringContaining('global uses code with a type error. TS2322')],
  });
});

// A generic dictionary in PixiJS is initialized on each renderer, independently of Matrix and Rectangle (#1293).
test('a dynamic write to a fresh renderer dictionary leaves Point.x alone', async () => {
  const initialDictionary = 'Object.create(null) as T';
  const run = (extra: string, initial = initialDictionary, other = '') =>
    check(
      {
        'tsconfig.json': config(),
        'together.ts': `${other}
export class Renderer<T> {
  readonly pipes = ${initial};
  register(name: string) { (this.pipes as any)[name] = {}; }
  ${extra}
}
export class Point {
  x: number = 0;
  /** @ensures Object.is(result, this.x) */
  read(): number { return this.x; }
}`,
      },
      {},
      { contractsOnly: true },
    );
  const ok = { verified: ['Point.read'], messages: [] };
  expect(await run('')).toEqual(ok);
  expect(await run('', initialDictionary, 'class List { pipes: any; }')).toEqual(ok);
  expect(await run('dispose() { (this.pipes as null) = null; }')).toEqual(ok);
  const wrong = { verified: [], messages: [expect.stringMatching(/^Field x is given a value of another type/)] };
  expect(await run('', 'new Point() as T')).toEqual(wrong);
  expect(await run('', initialDictionary, 'const Object = { create(_: null) { return new Point(); } };')).toEqual({
    verified: [],
    messages: [expect.stringMatching(/^Shadowed intrinsics/)],
  });
  expect(
    await run('', initialDictionary, 'class Child extends Renderer<Point> { override readonly pipes = new Point(); }'),
  ).toEqual(wrong);
  for (const replace of [
    'constructor(point: T) { this.pipes = point; }',
    'set(point: Point) { (this as any).pipes = point; }',
    'set(point: Point) { Object.assign(this, { pipes: point }); }',
    "set(point: Point) { Reflect.set(this, 'pipes', point); }",
  ])
    expect(await run(replace), replace).toEqual(wrong);
});

test('a numeric getter can ignore a conflict behind a context that stores the receiver', async () => {
  const run = (value: string, extra = '', type = 'number') =>
    check(
      {
        'tsconfig.json': config({ strict: true, skipLibCheck: true }),
        'a.d.ts': 'interface Limits { max: number }',
        'b.d.ts': 'interface Limits { max: number | undefined }',
        'model.ts': `class Context {
      limits: Limits | undefined;
      constructor(readonly canvas: Surface) {}
    }
    export class Surface {
      readonly #context = new Context(this);
      ${extra}
      constructor(public width = 300, public height = 150) {}
      /** @ensures result === this.width */
      get clientWidth(): ${type} { return ${value}; }
      getContext(id: 'gpu'): Context;
      getContext(id: string): Context | null;
      getContext(id: string): Context | null { return id === 'gpu' ? this.#context : null; }
    }`,
      },
      {},
      { numericMode: 'safe-integer' },
    );
  expect(await run('this.width')).toEqual({ verified: ['Surface.get.clientWidth'], messages: [] });
  expect((await run('this.height')).messages.join()).toContain('Postcondition failed');
  expect((await run('this.#context.limits?.max ?? 0')).messages.join()).toContain('TS2717');
  expect((await run('this.width', 'copy = this.clientWidth;')).messages.join()).toContain('read before');
  expect((await run('this.width', '', 'Limits["max"]')).messages.join()).toContain('TS2717');
});

test('numeric record methods isolate canvas dimensions from unrelated declaration conflicts', async () => {
  const run = (
    width: string,
    claim = 'result.width === this.width && result.height === this.height',
    type = 'number',
  ) =>
    check(
      {
        'tsconfig.json': config({ strict: true, skipLibCheck: true }),
        'a.d.ts': 'interface Limits { max: number }',
        'b.d.ts': 'interface Limits { max: number | undefined }',
        'model.ts': `class Context {
    limits: Limits | undefined;
    constructor(readonly canvas: Surface) {}
  }
  export class Surface {
    readonly #context = new Context(this);
    constructor(public width = 300, public height = 150) {}
    /** @ensures result === this.width */
    get clientWidth(): number { return this.width; }
    /** @ensures result === this.height */
    get clientHeight(): number { return this.height; }
    getContext(id: 'gpu'): Context;
    getContext(id: string): Context | null;
    getContext(id: string): Context | null {return id === 'gpu' ? this.#context : null;}
    /** @ensures result.x === 0 && result.y === 0 && result.top === 0 && result.left === 0
     * @ensures ${claim} */
    getBoundingClientRect(): { x:number; y:number; width:${type}; height:number; top:number; left:number } {
      return {x:0,y:0,top:0,left:0,width:${width},height:this.height};
    }
  }`,
      },
      {},
      { numericMode: 'safe-integer' },
    );
  expect(await run('this.width')).toEqual({
    verified: ['Surface.get.clientHeight', 'Surface.get.clientWidth', 'Surface.getBoundingClientRect'],
    messages: [],
  });
  expect((await run('this.height')).messages.join()).toContain('Postcondition failed');
  expect((await run('this.#context.limits?.max ?? 0')).messages.join()).toContain('TS2717');
  expect((await run('this.width', 'result.width === this.#context.limits.max')).messages.join()).toContain('TS2717');
  expect((await run('this.width', undefined, 'Limits["max"]')).messages.join()).toContain('TS2717');
});

const joining = `/** @requires xs.length === 0
 * @ensures result === '' */
export function joined(xs: readonly string[]): string { return xs.join(','); }
export class Joiner {
  /** @requires xs.length === 0
   * @ensures result === '' */
  joinAll(xs: readonly string[]): string { return xs.join(','); }
}`;
test.each([
  "export class K { join: unknown; set(): void { this.join = () => 'x'; } } Reflect.apply(K.prototype.set, Array.prototype, []);",
  "class Same { constructor(o: object) { return o; } } export class K extends Same { join = () => 'x'; } new K(Array.prototype);",
  "export class K { set(o: object): void { Object.assign(this, o); } } Reflect.apply(K.prototype.set, Array.prototype, [{ join: () => 'x' }]);",
  "export class K { constructor() { (new.target.prototype as any).join = () => 'x'; } } Reflect.construct(K, [], Array);",
  joinsInConstructor + 'const target: object = Array.prototype; Object.assign(target, new K());',
  joinsInConstructor + 'export function f(xs: string[]): void { Object.setPrototypeOf(xs, new K()); }',
  joinsInConstructor + 'Reflect.construct(K, [], Array);',
])('a built-in receiver passed to other code in %s', async (patch) => {
  for (const start of ['', "import './b.js';\n"]) {
    const report = await check({ 'a.ts': start + joining, 'b.ts': patch, 'tsconfig.json': config() });
    expect(report.verified, report.messages.join()).not.toContain('joined');
    expect(report.verified, report.messages.join()).not.toContain('Joiner.joinAll');
  }
});

test.each([
  [
    "export class K { set(): void { Object.defineProperty(this, 'size', { get: () => 7 }); } } Reflect.apply(K.prototype.set, Set.prototype, []);",
    '/** @requires s.size === 0\n * @ensures result === 0 */\nexport function size(s: ReadonlySet<number>): number { return s.size; }',
    'size',
  ],
  [
    'export class K { max: unknown; set(): void { this.max = () => 1; } } Reflect.apply(K.prototype.set, Math, []);',
    '/** @ensures result === 5 */\nexport function max(): number { return Math.max(4, 5); }',
    'max',
  ],
  [
    `export function where(): any { const E: any = Error; E.prepareStackTrace = (_: any, sites: any) => sites; return new Error('x').stack ?? ''; }`,
    `import { where } from './b.js'; export class D {
      t: string = '';
      mark(): void { this.t = where(); }
      /** @ensures result === true */
      ok(): boolean { return typeof this.t === 'string'; }
    }`,
    'D.ok',
  ],
])('a built-in receiver changes the value in %s', async (patch, source, name) => {
  const report = await check({ 'a.ts': source, 'b.ts': patch, 'tsconfig.json': config() });
  expect(report.verified, report.messages.join()).not.toContain(name);
});

test('an ordinary receiver passed to a method does not change a built-in', async () => {
  const report = await check({
    'a.ts': joining,
    'b.ts':
      "export class K { join: unknown; set(): void { this.join = () => 'x'; } } Reflect.apply(K.prototype.set, new K(), []);",
    'tsconfig.json': config(),
  });
  expect(report.verified).toEqual(['Joiner.joinAll', 'joined']);
});

test('noUncheckedIndexedAccess keeps a mapped type when literal keys change order', async () => {
  const source = `export function label(n: number): string {
  return n > 1 ? 'time' : 'tokens';
}
const NAMES = ['steps', 'tokens', 'time'] as const;
declare function keyed<const T extends readonly string[]>(names: T): { readonly [K in T[number]]: K };
const caps = keyed(NAMES);
export type Cap = keyof typeof caps;
/** @ensures same: (result === 'steps') === (step >= limit) */
export function reached(step: number, limit: number): Cap | undefined {
  return step >= limit ? 'steps' : undefined;
}
`;
  const run = (code: string) =>
    check({
      'a.ts': code,
      'tsconfig.json': config({ strict: true, noUncheckedIndexedAccess: true, lib: ['es2022'], noEmit: true }),
    });
  expect(await run(source)).toEqual({ verified: ['label', 'reached'], messages: [] });
  expect(await run(source.replace('=== (step >=', '!== (step >='))).toEqual({
    verified: ['label'],
    messages: ['Postcondition failed'],
  });
});

const routerMatch = `interface Router { name: string; match(path: string): boolean }
export function match(this: Router, path: string): boolean {
  this.match = (p) => p === '/';
  return path === '/';
}`;
const hasDrive = `/** @ensures none: implies(path === '', !result) */
export const hasDrive = (path: string): boolean => path.match(/^([A-Za-z]):/) !== null`;
const driveProject = (router: string, path = hasDrive) => {
  const project = write({
    'tsconfig.json': config({ strict: true, module: 'esnext', moduleResolution: 'bundler' }),
    'router.ts': router,
    'path.ts': path,
  });
  const { files, compilerOptions, skipped } = loadProject([], { project });
  return verify(files, { compilerOptions, otherFiles: skipped });
};

test('a router with a declared this cannot replace the match method of strings', async () => {
  expect((await driveProject(routerMatch)).verified).toContain('hasDrive');
  const wrong = await driveProject(routerMatch, hasDrive.replace('!result', 'result'));
  expect(wrong.diagnostics).toContainEqual(
    expect.objectContaining({
      line: 1,
      clause: 'none',
      message: 'Postcondition failed',
      counterexample: expect.objectContaining({ path: '""' }),
    }),
  );
});

test.each([
  routerMatch + '\nconst p = String.prototype; match.call(p as any, "");',
  routerMatch + '\nmatch.call((String as any)["proto" + "type"], "");',
  routerMatch + '\nmatch.call(Object.getPrototypeOf(""), "");',
  'export function patch(this: any) { this.match = () => []; }',
  'export function patch(this: String) { this.match = () => null; }',
])('a possible String.prototype write still blocks match with %s', async (source) => {
  const report = await driveProject(source);
  expect(report.verified).not.toContain('hasDrive');
  expect(report.diagnostics.map((d) => d.message).join()).toContain('The method match may be replaced');
});

test('a module augmentation does not make every proof depend on the package', async () => {
  const run = (code: string) =>
    check({
      'a.ts':
        "import type { Shape } from 'shapes';\ndeclare module 'shapes' { interface Elements { readonly ball: Shape } }\n" +
        code,
      'tsconfig.json': config({ module: 'esnext', moduleResolution: 'bundler', strict: true, skipLibCheck: true }),
      'node_modules/shapes/package.json': '{"name":"shapes","types":"index.d.ts"}',
      'node_modules/shapes/index.d.ts':
        'export interface Shape { readonly depth: MissingType }\nexport interface Elements { readonly box: Shape }',
    });
  expect(await run(id1)).toEqual({ verified: ['id'], messages: [] });
  expect(
    (
      await run('/** @ensures result === 1 */\nexport function depth(x:Shape):number {return x.depth;}')
    ).messages.join(),
  ).toContain('Record fields must be');
});

test('an unused method parameter does not depend on conflicting properties', async () => {
  const run = (body: string) =>
    check({
      'a.d.ts': 'interface Limits { max: number }',
      'b.d.ts': 'interface Limits { max: number | undefined }',
      'model.ts': `interface Device { readonly limits: Limits }
export class Holder {
  /** @ensures result === (count > 5) */
  isHigh(count: number, device: Device): boolean { return ${body}; }
}`,
      'tsconfig.json': config({ strict: true, skipLibCheck: true }),
    });
  expect(await run('count > 5')).toEqual({ verified: ['Holder.isHigh'], messages: [] });
  expect((await run('count > 6')).messages.join()).toContain('Postcondition failed');
  expect((await run('count > device.limits.max')).messages.join()).toContain('TS2717');
});

test('an ES2024 project can use the v flag outside the checked function', async () => {
  const source =
    String.raw`const mark = /^\p{Mark}$/v;
export function isMark(text: string): boolean { return mark.test(text); }
` + positive;
  const run = (target: string, text = source) =>
    check({ 'a.ts': text, 'tsconfig.json': config({ target }) }, {}, { contractsOnly: true });
  expect((await run('es2022')).messages.join()).toMatch(/TS1501/);
  expect(await run('es2024')).toEqual({ verified: ['f'], messages: [] });
  expect(await run('es2024', source.replace('>= 0', '> 0'))).toEqual({
    verified: [],
    messages: ['Postcondition failed'],
  });
});
