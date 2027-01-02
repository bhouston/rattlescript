import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { loadProject } from '../packages/core/src/project.js';
import { verify, verifyWithAssumptions, type Options } from '../packages/core/src/verify.js';

// Library contracts in a project with a tsconfig.json.
const root = mkdtempSync(join(tmpdir(), 'verifyscript-library-projects-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

let count = 0;
type Files = Record<string, string>;
function project(files: Files, links: Record<string, string> = {}) {
  const dir = join(root, 'p' + count++);
  const all = { 'package.json': '{"name":"shop","type":"module"}', 'tsconfig.json': config(), ...files };
  for (const [name, text] of Object.entries(all)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  for (const [from, to] of Object.entries(links)) {
    mkdirSync(dirname(join(dir, from)), { recursive: true });
    symlinkSync(resolve(dir, to), join(dir, from), 'junction');
  }
  return dir;
}
const config = (compilerOptions: object = {}, rest: object = { include: ['main.ts', '*.d.ts'] }) =>
  JSON.stringify({
    compilerOptions: { target: 'es2022', module: 'esnext', moduleResolution: 'bundler', types: [], ...compilerOptions },
    ...rest,
  });
async function check(files: Files, options: Options = {}, links?: Record<string, string>) {
  const { files: paths, compilerOptions } = loadProject([], { project: project(files, links) });
  const { verified, diagnostics } = await verify(paths, { ...options, compilerOptions });
  return { verified, messages: diagnostics.map((d) => d.message) };
}
async function rejected(files: Files, message: string, options?: Options, links?: Record<string, string>) {
  const { verified, messages } = await check(files, options, links);
  expect(verified).not.toContain('f');
  expect(messages.join('\n')).toContain(message);
}
const accepted = { verified: ['f'], messages: [] };

// `f` is proved only from the bound of the declaration that the import means.
const pick = (bound: number) => `/** @ensures result <= ${bound}n */\nexport declare function pick(): bigint;\n`;
const main = (from = 'acme', head = '') =>
  `${head}import { pick } from '${from}';\n/** @ensures result <= 5n */\nexport function f(): bigint { return pick(); }\n`;
const ambient = (name = 'acme', bound = 5) =>
  `declare module '${name}' {\n${pick(bound).replace('export declare', 'export')}}\n`;
const manifest = (rest: object = { types: './index.d.ts' }) => JSON.stringify({ name: 'acme', ...rest });
const installed = (bound = 5) => ({
  'node_modules/acme/package.json': manifest(),
  'node_modules/acme/index.d.ts': pick(bound),
});

describe('packages are resolved with the options of the project', () => {
  const conditions = {
    'node_modules/acme/package.json': manifest({
      exports: { '.': { dev: { types: './dev.d.ts' }, types: './index.d.ts' } },
    }),
    'node_modules/acme/index.d.ts': pick(9),
    'node_modules/acme/dev.d.ts': pick(5),
  };
  // A package without `types` is searched for index.d.ts.
  const suffixes = {
    'node_modules/acme/package.json': '{"name":"acme"}',
    'node_modules/acme/index.d.ts': pick(9),
    'node_modules/acme/index.web.d.ts': pick(5),
  };
  const legacy = {
    'node_modules/acme/package.json': manifest({ types: './old.d.ts', exports: { '.': { types: './new.d.ts' } } }),
    'node_modules/acme/old.d.ts': pick(5),
    'node_modules/acme/new.d.ts': pick(9),
  };
  const roots = {
    'vendor/acme/package.json': manifest(),
    'vendor/acme/index.d.ts': pick(5),
  };
  test.each<[string, Files, object, string]>([
    ['customConditions', conditions, { customConditions: ['dev'] }, 'Postcondition failed'],
    ['moduleSuffixes', suffixes, { moduleSuffixes: ['.web', ''] }, 'Postcondition failed'],
    ['resolvePackageJsonExports', legacy, { resolvePackageJsonExports: false }, 'Postcondition failed'],
    ['typeRoots', roots, { typeRoots: ['./vendor'] }, "Cannot find module 'acme'"],
  ])('%s', async (_, files, options, otherwise) => {
    expect(await check({ ...files, 'main.ts': main(), 'tsconfig.json': config(options) })).toEqual(accepted);
    await rejected({ ...files, 'main.ts': main() }, otherwise);
  });

  test('the import mode of nodenext', async () => {
    const files = {
      'node_modules/acme/package.json': manifest({
        exports: { '.': { import: { types: './esm.d.ts' }, require: { types: './cjs.d.cts' } } },
      }),
      'node_modules/acme/esm.d.ts': pick(5),
      'node_modules/acme/cjs.d.cts': pick(9),
      'main.ts': main(),
      'tsconfig.json': config({ module: 'nodenext', moduleResolution: 'nodenext' }),
    };
    expect(await check(files)).toEqual(accepted);
    await rejected({ ...files, 'package.json': '{"name":"shop"}' }, 'Postcondition failed');
  });

  test('a link with preserveSymlinks still leads to the package that it links to', async () => {
    const files = {
      'lib/package.json': manifest(),
      'lib/index.d.ts': pick(5),
      'main.ts': main(),
      'tsconfig.json': config({ preserveSymlinks: true }),
    };
    expect(await check(files, {}, { 'node_modules/acme': 'lib' })).toEqual(accepted);
    await rejected({ ...files, 'lib/package.json': '{"types":"./index.d.ts"}' }, 'a package being checked', undefined, {
      'node_modules/acme': 'lib',
    });
  });
});

describe('an alias never makes project code a library', () => {
  const sibling = { 'lib/package.json': '{"name":"lib"}', 'lib/dist/index.d.ts': pick(5) };
  test.each<[string, Files, object, string]>([
    [
      'declarations of the project',
      { 'types/a.d.ts': pick(5) },
      { paths: { acme: ['./types/a.d.ts'] } },
      'cannot name',
    ],
    ['built declarations', { 'dist/a.d.ts': pick(5) }, { paths: { acme: ['./dist/a.js'] } }, 'cannot name'],
    ['another source tree', sibling, { paths: { acme: ['./lib/dist/index.d.ts'] } }, 'cannot name'],
    [
      'baseUrl',
      { 'lib/package.json': '{"name":"lib"}', 'lib/acme.d.ts': pick(5) },
      { baseUrl: './lib' },
      'cannot name',
    ],
    [
      'a file in place of a package',
      { ...installed(9), ...sibling },
      { paths: { acme: ['./lib/dist/index.d.ts'] } },
      'ambiguous. Without paths and baseUrl, it is',
    ],
    [
      'source in place of a package',
      { ...installed(9), 'src/a.ts': 'export function pick(): bigint { return 5n; }' },
      { paths: { acme: ['./src/a.ts'] } },
      'Ambiguous import. Without paths and baseUrl',
    ],
  ])('%s', async (_, files, options, message) => {
    await rejected({ ...files, 'main.ts': main(), 'tsconfig.json': config(options) }, message);
  });

  test('rootDirs', async () => {
    const files = { 'types/a.d.ts': pick(5), 'main.ts': main('./a.js') };
    await rejected(
      { ...files, 'tsconfig.json': config({ rootDirs: ['.', './types'] }) },
      'Expected a TypeScript or JavaScript implementation file',
    );
  });

  test('an alias to source is checked, and one that changes nothing is a package import', async () => {
    const source = 'export function pick(): bigint { return 5n; }';
    const files = {
      'src/a.ts': source,
      'main.ts': main('@/a'),
      'tsconfig.json': config({ paths: { '@/*': ['./src/*'] } }),
    };
    expect(await check(files)).toMatchObject({ verified: expect.arrayContaining(['f', 'pick']), messages: [] });
    await rejected({ ...files, 'src/a.ts': source.replace('5n', '6n') }, 'Postcondition failed');
    const same = { 'main.ts': main(), 'tsconfig.json': config({ paths: { '*': ['./node_modules/*'] } }) };
    expect(await check({ ...installed(), ...same })).toEqual(accepted);
    const linked = { 'store/package.json': manifest(), 'store/index.d.ts': pick(5), ...same };
    expect(await check(linked, {}, { 'node_modules/acme': 'store' })).toEqual(accepted);
  });
});

describe('declaration files of the project', () => {
  const sensor = (bound = 5) =>
    `interface Sensor {\n  /** @range 0 ${bound} */\n  readonly raw: number;\n  other: string;\n}\n`.replace(
      '  other: string;\n',
      '',
    );
  const both = `import { pick } from 'acme';
/** @ensures result <= 5n */
export function f(): bigint { return pick(); }
/** @ensures result <= 5 */
export function g(s: Sensor): number { return s.raw; }
`;
  test('an ambient module needs no reference', async () => {
    expect(await check({ 'main.ts': main(), 'acme.d.ts': ambient() })).toEqual(accepted);
    await rejected({ 'main.ts': main(), 'acme.d.ts': ambient('acme', 6) }, 'Postcondition failed');
    expect(await check({ 'main.ts': main(), 'acme.d.ts': ambient(), ...installed(9) })).toEqual(accepted);
  });

  test('one file can describe a module and a global type', async () => {
    const mixed = (a: number, b: number) => ({ 'main.ts': both, 'all.d.ts': sensor(b) + ambient('acme', a) });
    expect(await check(mixed(5, 5))).toEqual({ verified: ['f', 'g'], messages: [] });
    expect(await check(mixed(6, 5))).toEqual({ verified: ['g'], messages: ['Postcondition failed'] });
    expect(await check(mixed(5, 6))).toEqual({ verified: ['f'], messages: ['Postcondition failed'] });
    // A numeric type keeps its meaning on both sides.
    const typed = {
      'main.ts': `import { level } from 'acme';
/** @ensures Number.isInteger(result) */
export function f(m: Meter): number { return level(m.raw); }
`,
      'all.d.ts': `interface Meter { readonly raw: int }
declare module 'acme' {
  /**
   * @requires Number.isInteger(x)
   * @ensures true
   */
  export function level(x: number): int;
}
`,
    };
    expect(await check(typed)).toEqual(accepted);
    await rejected({ ...typed, 'all.d.ts': typed['all.d.ts'].replace('): int', '): number') }, 'Postcondition failed');
  });

  const unread = 'Nothing reads the contracts in this block';
  test.each([
    ['declare global', `export {};\ndeclare global {\n${sensor()}}\n`],
    ['a module augmentation', `export {};\n${ambient('zeta')}`],
    ['a method in an ambient module', `declare module 'zeta' {\n${sensor()}}\n`],
    [
      'a namespace in an ambient module',
      `declare module 'zeta' { namespace N {\n${pick(5).replace('declare ', '')}} }\n`,
    ],
    ['a comment without a declaration', `${ambient('zeta').slice(0, -2)}  /** @requires true */\n}\n`],
  ])('contracts that nobody reads are an error: %s', async (_, text) => {
    const files = { ...installed(), 'main.ts': main() };
    const report = await check({ ...files, 'more.d.ts': text });
    expect(report.messages).toEqual([expect.stringContaining(unread)]);
    // The same declarations without contracts are ordinary types.
    expect(await check({ ...files, 'more.d.ts': text.replace(/@(?:range 0|ensures|requires)/g, 'note') })).toEqual(
      accepted,
    );
  });

  test('contracts in a file that the project leaves out are an error', async () => {
    const files = {
      'main.ts': main('acme', '/// <reference path="./types/all.d.ts" />\n'),
      'tsconfig.json': config({}, { files: ['main.ts'] }),
    };
    expect(await check({ ...files, 'types/all.d.ts': ambient() })).toEqual(accepted);
    await rejected(
      { ...files, 'main.ts': files['main.ts'].replace('<= 5n', '<= 4n'), 'types/all.d.ts': ambient() },
      'Post',
    );
    expect((await check({ ...files, 'types/all.d.ts': sensor() + ambient() })).messages).toEqual([
      expect.stringContaining('is not part of the check'),
    ]);
    const global = `export {};\ndeclare global {\n${sensor()}}\n`;
    expect((await check({ ...files, ...installed(), 'types/all.d.ts': global })).messages).toEqual([
      expect.stringContaining(unread),
    ]);
    // Packages use these tags for their own purposes.
    const typed = {
      'node_modules/@types/extra/index.d.ts': sensor(),
      'tsconfig.json': config({ types: ['extra'] }, { files: ['main.ts'] }),
    };
    expect(await check({ ...installed(), ...typed, 'main.ts': main() })).toEqual(accepted);
  });

  test('.d.mts and .d.cts files', async () => {
    const files = { 'tsconfig.json': config({}, { include: ['*'] }) };
    expect(await check({ ...files, 'main.ts': main(), 'acme.d.mts': ambient() })).toEqual(accepted);
    expect(await check({ ...files, 'main.ts': both, 'all.d.cts': sensor() + ambient() })).toEqual({
      verified: ['f', 'g'],
      messages: [],
    });
  });
});

describe('Node.js modules', () => {
  const types = { 'node_modules/@types/node': resolve('node_modules/@types/node') };
  test('a subclass of EventEmitter can read its own fields', async () => {
    const text = `import { EventEmitter } from 'node:events';
      export class Source extends EventEmitter {
        private open: boolean = true;
        /** @ensures result === this.open */
        isOpen(): boolean { return this.open; }
      }`;
    const run = (code: string) => check({ 'tsconfig.json': config({ types: ['node'] }), 'main.ts': code }, {}, types);
    expect(await run(text)).toEqual({ verified: ['Source.isOpen'], messages: [] });
    expect((await run(text.replace('===', '!=='))).messages).toContain('Postcondition failed');
    expect((await run(text.replaceAll('open', '_events'))).messages.join()).toContain('Cannot override');
    const collision = text.replace('private open', 'getMaxListeners(): number { return 1; } private open');
    expect((await run(collision)).messages.join()).toContain(
      'Cannot override a member of EventEmitter: getMaxListeners',
    );
    expect((await run(text.replace('this.open;', 'this.getMaxListeners() > 0;'))).verified).toEqual([]);
  });
  const random = (module: string) => `import { randomInt } from '${module}';
/** @ensures result < 10 */
export function f(): number { return randomInt(10); }
`;
  const own = (module: string) => `declare module '${module}' {
  /**
   * @param {int} max
   * @requires max > 0
   * @ensures 0 <= result && result < max
   */
  export function randomInt(max: number): number;
}
`;
  const run = (from: string, declared?: string, node = true) =>
    check(
      {
        'main.ts': random(from),
        'tsconfig.json': config({ types: node ? ['node'] : [], module: 'nodenext', moduleResolution: 'nodenext' }),
        ...(declared && { 'own.d.ts': own(declared) }),
      },
      {},
      types,
    );
  test('need a contract from the project', async () => {
    for (const from of ['node:crypto', 'crypto']) {
      const { verified, messages } = await run(from);
      expect(verified).toEqual([]);
      expect(messages[0]).toContain(`Cannot use randomInt from '${from}': it has no contract`);
      expect(await run(from, from, false)).toEqual(accepted);
    }
    // @types/node re-exports crypto here, so the name has one declaration.
    expect(await run('node:crypto', 'node:crypto')).toEqual(accepted);
  });
  test('do not merge with the declarations of @types/node', async () => {
    for (const from of ['node:crypto', 'crypto']) {
      const { verified, messages } = await run(from, 'crypto');
      expect(verified).toEqual([]);
      expect(messages[0]).toContain('it has several declarations');
    }
  });

  const node = { 'tsconfig.json': config({ types: ['node'], module: 'nodenext', moduleResolution: 'nodenext' }) };
  test('an explicit project contract can cover a call to an overloaded Node function', async () => {
    const files = {
      ...node,
      'main.ts': `import {exec} from 'child_process';
        /** @ensures result === command */
        export function f(command: string): string { exec(command); return command; }`,
      'own.d.ts': `declare module 'verifyscript:child_process' {
        /** @requires true */
        export function exec(command: string): void;
      }`,
    };
    expect(await check(files, {}, types)).toEqual(accepted);
    const js = {
      'main.js': `import {exec} from 'child_process';
        /** @param {string} command
         * @returns {string}
         * @ensures result === command */
        export function f(command) { exec(command); return command; }`,
      'tsconfig.json': config(
        { types: ['node'], module: 'nodenext', moduleResolution: 'nodenext', allowJs: true, checkJs: true },
        { include: ['main.js', '*.d.ts'] },
      ),
      'own.d.ts': files['own.d.ts'],
    };
    expect(await check(js, {}, types)).toEqual(accepted);
    await rejected({ ...files, 'other.d.ts': files['own.d.ts'] }, 'several declarations', {}, types);
    await rejected({ ...files, 'main.ts': files['main.ts'].replace('===', '!==') }, 'Postcondition failed', {}, types);
    await rejected(
      { ...files, 'own.d.ts': files['own.d.ts'].replace('true', 'command.length > 0') },
      'Precondition failed',
      {},
      types,
    );
    await rejected(files, 'not approved', { approvedContracts: ['es'] }, types);
    await rejected(
      { ...files, 'main.ts': files['main.ts'].replace('exec(command)', 'exec(command, {})') },
      'argument',
      {},
      types,
    );
  });
  const exists = (body: string, claim = 'result >= 0') => `import fs, { existsSync, statSync } from 'node:fs';
import * as all from 'fs';
/** @ensures ${claim} */
export function f(path: string): number { ${body} }
`;
  test.each([
    ['a default import', 'if (!fs.existsSync(path)) return 0; return 1;'],
    ['a named import', 'return existsSync(path) ? 1 : 0;'],
    ['the name fs of the module', 'return all.existsSync(path) ? 1 : 0;'],
    ['a try block', 'try { return existsSync(path) ? 1 : 0; } catch { return 0; }'],
  ])('existsSync has a contract through %s', async (_, body) => {
    expect(await check({ ...node, 'main.ts': exists(body) }, {}, types)).toEqual(accepted);
  });
  test('existsSync promises nothing about the file', async () => {
    for (const [body, claim] of [
      ['return existsSync(path) ? 1 : 0;', 'result === 1'],
      ['return existsSync(path) ? 1 : 0;', 'result === 0'],
      ['return existsSync(path) === existsSync(path) ? 1 : 0;', 'result === 1'],
    ] as const)
      expect(await check({ ...node, 'main.ts': exists(body, claim) }, {}, types)).toEqual({
        verified: [],
        messages: [expect.stringMatching(/^Postcondition failed/)],
      });
    const path = join(root, 'here');
    const before = existsSync(path);
    mkdirSync(path);
    expect([before, existsSync(path)]).toEqual([false, true]);
    // A file that existed a moment ago can be gone, so the next call still needs a contract of its own.
    const stat = exists('return existsSync(path) ? statSync(path).size : 0;');
    await rejected({ ...node, 'main.ts': stat }, "Cannot use statSync from 'node:fs': ", {}, types);
  });
  test('a missing file and a read failure after existsSync both return zero', async () => {
    const source = (missing: number, failure: number) => `import { existsSync } from 'node:fs';
/** @ensures !fails && result === 1 */
function read(fails: boolean): number {
  if (fails) throw new Error('file disappeared');
  return 1;
}
/** @ensures result === 0 || result === 1
 * @ensures !fails || result === 0 */
export function f(path: string, fails: boolean): number {
  if (!existsSync(path)) return ${missing};
  try { return read(fails); } catch { return ${failure}; }
}`;
    const run = (missing: number, failure: number) =>
      check({ ...node, 'main.ts': source(missing, failure) }, {}, types);
    expect(await run(0, 0)).toEqual({ verified: ['read', 'f'], messages: [] });
    for (const [a, b] of [
      [1, 0],
      [0, 1],
    ] as const)
      expect((await run(a, b)).messages.join()).toContain('Postcondition failed');
  });
  test('the contract of existsSync leaves its type alone', async () => {
    const url = `import { existsSync } from 'node:fs';
export const here = existsSync(new URL('file:///'));
/** @ensures true */
export function f(path: URL): boolean { return existsSync(path); }
`;
    const { verified, messages } = await check({ ...node, 'main.ts': url }, {}, types);
    expect(verified).toEqual([]);
    expect(messages.join()).not.toMatch(/TS\d/);
    // The contract of the project comes first.
    const mine =
      "declare module 'node:fs' {\n/** @ensures result */\nexport function existsSync(path: string): boolean;\n}";
    const main = exists('return existsSync(path) ? 1 : 0;', 'result === 1').replace(', statSync', '');
    expect(await check({ ...node, 'main.ts': main, 'own.d.ts': mine }, {}, types)).toEqual(accepted);
    // Without the pack nothing vouches for it.
    const approvedContracts = ['es'];
    await rejected(
      { ...node, 'main.ts': main },
      'the contracts of node:fs are not approved',
      { approvedContracts },
      types,
    );
  });
  test('existsSync has a contract if @types/node declares it in node:fs', async () => {
    const declared = `declare module 'node:fs' { function existsSync(path: string | URL): boolean; }
declare module 'fs' { export * from 'node:fs'; }
interface URL { href: string; }
`;
    const files = {
      'node_modules/@types/node/package.json': '{"name":"@types/node","types":"index.d.ts"}',
      'node_modules/@types/node/index.d.ts': declared,
      'tsconfig.json': config({ types: ['node'] }),
    };
    for (const from of ['node:fs', 'fs']) {
      const main = `import { existsSync } from '${from}';\n/** @ensures result >= 0 */\nexport function f(path: string): number { return existsSync(path) ? 1 : 0; }\n`;
      expect(await check({ ...files, 'main.ts': main })).toEqual(accepted);
    }
  });

  // The shape of `waitForPort` in node-prewarm.
  const probe = (tag: string, claim = 'timeoutMs !== 0 || !result') => `import net from 'node:net';
/** ${tag} */
function connect(port: number, host: string, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.createConnection(port, host);
    const timer = setTimeout(() => finish(false), ms);
    function finish(ready: boolean): void {
      clearTimeout(timer);
      socket.destroy();
      resolve(ready);
    }
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
  });
}
/**
 * @requires 0 <= timeoutMs && timeoutMs <= 2147483647
 * @ensures ${claim}
 */
export async function f(port: number, host: string, timeoutMs: number): Promise<boolean> {
  if (timeoutMs === 0) return false;
  try {
    return await connect(port, host, timeoutMs);
  } catch {
    return false;
  }
}
`;
  test('a socket needs a trusted function that gives the outcome', async () => {
    const direct = `import net from 'node:net';
/** @ensures result >= 0 */
export function f(port: number): number { return net.createConnection(port, 'localhost').bytesRead; }
`;
    const message =
      "Cannot use createConnection from 'node:net': its result reports what happens later through events, which no contract can describe. Call it in an async function that returns the outcome, and mark that function with @trusted";
    await rejected({ ...node, 'main.ts': direct }, message, {}, types);
    const trusted = probe('@trusted\n * @ensures true');
    expect(await check({ ...node, 'main.ts': trusted }, {}, types)).toEqual(accepted);
    for (const claim of ['timeoutMs === 0 || result', '!result'])
      expect(await check({ ...node, 'main.ts': probe('@trusted\n * @ensures true', claim) }, {}, types)).toEqual({
        verified: [],
        messages: [expect.stringMatching(/^Postcondition failed/)],
      });
  });
});

describe('approved contracts', () => {
  const denied = (name: string) => `Cannot use pick from 'acme': the contracts of ${name} are not approved`;
  const files = { ...installed(), 'main.ts': main() };
  test('of a package', async () => {
    expect(await check(files, { approvedContracts: ['acme'] })).toEqual(accepted);
    for (const approvedContracts of [[], ['es'], ['acme-core'], ['node_modules/acme/index.d.ts']])
      await rejected(files, denied('acme'), { approvedContracts });
    // The package that contains the declaration, whatever the import is called.
    const renamed = { ...files, 'node_modules/acme/package.json': '{"name":"other","types":"./index.d.ts"}' };
    await rejected(renamed, denied('other'), { approvedContracts: ['acme'] });
    expect(await check(renamed, { approvedContracts: ['other'] })).toEqual(accepted);
  });
  test('of a declaration file and an ambient module', async () => {
    const own = { 'main.ts': main(), 'acme.d.ts': ambient() };
    await rejected(own, denied('acme'), { approvedContracts: [] });
    expect(await check(own, { approvedContracts: ['acme'] })).toEqual(accepted);
    expect(await check(own, { approvedContracts: [join(root, 'p' + count, 'acme.d.ts')] })).toEqual(accepted);
  });
  test('a package cannot take the name of a pack', async () => {
    const dom = {
      'node_modules/dom/package.json': '{"name":"dom","types":"./index.d.ts"}',
      'node_modules/dom/index.d.ts': pick(5),
      'main.ts': main('dom'),
    };
    await rejected(dom, 'the contracts of dom are not approved', { approvedContracts: ['dom'] });
    expect(await check(dom)).toEqual(accepted);
  });
});

test('a project counts the files that it leaves out, also those that import a library', async () => {
  const plain = "import { pick } from 'acme';\nexport function g(): bigint { return pick(); }\n";
  const dir = project({ ...installed(), 'main.ts': main(), 'plain.ts': plain, 'tsconfig.json': config({}, {}) });
  const { files, skipped, compilerOptions } = loadProject([], { project: dir });
  expect(files).toEqual([join(dir, 'main.ts')]);
  expect(skipped).toEqual([join(dir, 'plain.ts')]);
  expect(await verify([...files, ...skipped], { compilerOptions })).toEqual({
    verified: ['f', 'g'],
    mayThrow: ['f', 'g'],
    diagnostics: [],
  });
});

test('contracts that `vsc build` wrote are read in a project', async () => {
  const dir = project({
    'lib/package.json': manifest({ version: '2.0.0', type: 'module', exports: { '.': './build/pick.js' } }),
    'lib/tsconfig.json': config({}, { include: ['*'] }),
    'lib/pick.vts': 'export function pick(): bigint ensures result <= 5n; { return 5n; }\n',
    'app/package.json': '{"name":"shop","type":"module"}',
    'app/tsconfig.json': config({ module: 'nodenext', moduleResolution: 'nodenext' }),
    'app/main.ts': main(),
  });
  mkdirSync(join(dir, 'app/node_modules'));
  symlinkSync(join(dir, 'lib'), join(dir, 'app/node_modules/acme'), 'junction');
  const cli = resolve('packages/cli/dist/cli.js');
  execFileSync(process.execPath, [cli, 'build'], { cwd: join(dir, 'lib') });
  // The built declarations are project files of the library too, where nothing imports them.
  expect(execFileSync(process.execPath, [cli, 'check'], { cwd: join(dir, 'lib'), encoding: 'utf8' })).toContain(
    '1 verified, 0 diagnostics',
  );
  const { files, compilerOptions } = loadProject([], { project: join(dir, 'app') });
  const { verified, diagnostics, assumptions } = await verifyWithAssumptions(files, { compilerOptions });
  expect({ verified, diagnostics }).toEqual({ verified: ['f'], diagnostics: [] });
  expect(assumptions[0]!.trusted).toMatchObject([{ name: 'acme.pick', package: 'acme@2.0.0' }]);
  writeFileSync(join(dir, 'app/main.ts'), main().replace('<= 5n', '<= 4n'));
  expect((await verify(files, { compilerOptions })).diagnostics).toMatchObject([{ message: 'Postcondition failed' }]);
});

const treeGuard = (property: string, contract = '/** @ensures true */') => ({
  'node_modules/acme/package.json': manifest(),
  'node_modules/acme/index.d.ts': `export interface Token { readonly width: number }
export interface Name { readonly width: number; readonly text: string }
${contract}
export declare function isName(node: Token): node is Name;`,
  'main.ts': `import {isName, type Token} from 'acme';
/** @ensures ${property} */
export function f(node:Token):number{return isName(node)?node.text.length:0;}`,
});
test('a contracted package type guard adds a readonly string on success', async () => {
  expect(await check(treeGuard('true'))).toEqual(accepted);
  await rejected(treeGuard('result !== 0'), 'Postcondition failed');
  await rejected(treeGuard('result === 0'), 'Postcondition failed');
});
test('a package type guard still needs an approved contract', async () => {
  await rejected(treeGuard('true', ''), 'no contract');
  await rejected(treeGuard('true'), 'not approved', { approvedContracts: [] });
});

describe('a linked workspace package exports its source', () => {
  const contract = `/** @ensures result === item.id */
export function read(item: Item): string { return item.id; }`;
  const shape = 'export interface Item { readonly id: string }';
  const checkPackage = async (
    statement = "import type { Item } from 'shapes/items';",
    source = shape,
    options: object = {},
    claim = contract,
    layout: 'linked' | 'installed' | 'alias' = 'linked',
  ) => {
    const pkg = layout === 'installed' ? 'app/node_modules/shapes' : 'lib';
    const dir = project(
      {
        'app/package.json': '{"name":"app","dependencies":{"shapes":"workspace:*"}}',
        'app/tsconfig.json': config({
          strict: true,
          verbatimModuleSyntax: true,
          ...(layout === 'alias' ? { paths: { 'shapes/items': ['../lib/src/items.ts'] } } : {}),
        }),
        'app/main.ts': statement + '\n' + claim,
        [pkg + '/package.json']: '{"name":"shapes","exports":{"./items":"./src/items.ts"}}',
        [pkg + '/tsconfig.json']: config(
          { strict: true, verbatimModuleSyntax: true, ...options },
          { include: ['src'] },
        ),
        [pkg + '/src/items.ts']: source,
      },
      layout === 'installed' ? {} : { 'app/node_modules/shapes': 'lib' },
    );
    const { files, compilerOptions } = loadProject([], { project: join(dir, 'app') });
    expect(files).toEqual([join(dir, 'app/main.ts')]);
    const { verified, diagnostics } = await verify(files, { compilerOptions, contractsOnly: true });
    return { verified, messages: diagnostics.map((d) => d.message) };
  };
  test('an erased type import supplies a checked shape', async () => {
    expect(await checkPackage()).toEqual({ verified: ['read'], messages: [] });
    expect(await checkPackage(undefined, undefined, {}, contract.replace('===', '!=='))).toEqual({
      verified: [],
      messages: ['Postcondition failed'],
    });
  });
  test('a mixed import runs the dependency', async () => {
    expect(await checkPackage("import {type Item, n} from 'shapes/items';", shape + '\nexport const n = 1;')).toEqual({
      verified: ['read'],
      messages: [],
    });
  });
  test('settings and the exported declaration identify an incompatible project', async () => {
    const { verified, messages } = await checkPackage(undefined, undefined, { exactOptionalPropertyTypes: true });
    expect(verified).toEqual([]);
    expect(messages.join()).toMatch(/Item.*lib.*tsconfig.json.*items.ts.*exactOptionalPropertyTypes/);
  });
  test.each([
    ['a getter', 'export interface Item { get id(): string }', 'data field'],
    ['a suppressed error', shape + '\n// @ts-ignore\nconst x: number = false;', 'suppressed'],
    ['a type error', shape + '\nconst x: number = false;', 'assignable'],
  ])('rejects %s in the dependency', async (_, source, problem) => {
    const { verified, messages } = await checkPackage(undefined, source);
    expect(verified).toEqual([]);
    expect(messages.join()).toContain(problem);
  });
  test.each(['installed', 'alias'] as const)(
    'refuses to assume a runtime binding through %s resolution',
    async (layout) => {
      if (layout === 'installed')
        expect((await checkPackage(undefined, shape, {}, contract, layout)).verified).toEqual([]);
      const report = await checkPackage(
        "import { type Item, n } from 'shapes/items';",
        shape + '\nexport const n = 1;',
        {},
        contract,
        layout,
      );
      expect(report.verified).toEqual([]);
      expect(report.messages.length).toBeGreaterThan(0);
    },
  );
  test('only an erased import skips initialization', async () => {
    const change = shape + '\nMath.abs = () => -1;';
    const abs = `/** @ensures result >= 0 */
export function read(item: Item): number { return Math.abs(item.id.length); }`;
    expect(await checkPackage(undefined, change, {}, abs)).toEqual({ verified: ['read'], messages: [] });
    for (const statement of [
      "import { type Item } from 'shapes/items';",
      "import type { Item } from 'shapes/items'; import 'shapes/items';",
    ]) {
      const { verified, messages } = await checkPackage(statement, change, {}, abs);
      expect(verified).toEqual([]);
      expect(messages.join()).toContain('replaced');
    }
  });
});
