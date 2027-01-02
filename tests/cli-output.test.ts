import { loadProject } from '../packages/core/src/project.js';
import { spawnSync } from 'node:child_process';
import { watchCLI } from './watch-cli.js';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, expect, test, vi } from 'vitest';
import { printReport } from '../packages/cli/src/cli-shared.js';
import { watch } from '../packages/cli/src/watch.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-output-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const cli = ['--import', import.meta.resolve('tsx'), resolve('packages/cli/src/cli.ts')];

function print(diagnostic: object, github = false) {
  const exitCode = process.exitCode;
  using log = vi.spyOn(console, 'log').mockImplementation(() => {});
  using error = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    printReport(
      { verified: [], diagnostics: [{ file: 'x.js', line: 1, column: 1, message: 'failed', ...diagnostic }] },
      false,
      github,
    );
    return { out: log.mock.calls.map(([line]) => line), err: error.mock.calls.map(([line]) => line) };
  } finally {
    process.exitCode = exitCode;
  }
}

test('quotes the source line under a diagnostic', () => {
  const file = join(dir, 'frame.js');
  writeFileSync(file, `first\r\n\tlet \u001b[31mx;\r\n\r\n${'a'.repeat(300)}!${'b'.repeat(300)}`);
  // The caret keeps tabs, and control characters never reach the terminal.
  expect(print({ file, line: 2, column: 6, counterexample: { x: '1' } }).err.slice(1)).toEqual([
    '  2 | \tlet  [31mx;\n    | \t    ^',
    '  Counterexample  x = 1',
  ]);
  const [quoted, caret] = print({ file, line: 4, column: 301 }).err[1].split('\n');
  expect(quoted.length).toBe(166);
  expect(quoted[caret.indexOf('^')]).toBe('!');
  for (const missing of [{ file, line: 3 }, { file, line: 99 }, { file: join(dir, 'absent.js') }])
    expect(print(missing).err).toHaveLength(1);
});

test('lists at most ten type errors that stop contracts', () => {
  const lines = (n: number, strictNullChecks?: false) => {
    const typeErrors = Array.from({ length: n }, (_, i) => ({
      file: resolve('x.ts'),
      line: i + 1,
      column: 1,
      message: 'TS2322 Wrong type\n  More',
      contracts: n - i,
    }));
    using log = vi.spyOn(console, 'log').mockImplementation(() => {});
    printReport({ verified: [], diagnostics: [], typeErrors, ...(strictNullChecks === false && { strictNullChecks }) });
    return log.mock.calls.map(([line]) => line as string);
  };
  expect(lines(1).slice(1)).toEqual(['1 type error stops contracts:', '  x.ts:1 stops 1 contract. TS2322 Wrong type']);
  const many = lines(12, false);
  expect(many.filter((line) => line.includes('Wrong type'))).toHaveLength(10);
  expect(many.slice(1, 3)).toEqual([
    '12 type errors stop contracts:',
    '  x.ts:1 stops 12 contracts. TS2322 Wrong type',
  ]);
  expect(many[12]).toBe('  and 2 more');
  expect(many[13]).toMatch(/strictNullChecks, so tsc may not report/);
});

test('leaves out inputs that do not matter and adds the hint', () => {
  const some = { counterexample: { x: 'NaN', y: '1' }, irrelevant: ['y'], hint: 'Require finite inputs' };
  expect(print(some).err.slice(1)).toEqual(['  Counterexample  x = NaN', '  Require finite inputs']);
  expect(print(some, true).out[0]).toMatch(/failed%0ACounterexample  x = NaN%0ARequire finite inputs$/);
  const none = { counterexample: { x: '0' }, irrelevant: ['x'] };
  expect(print(none).err.slice(1)).toEqual(['  Counterexample  any input']);
});

test('escapes GitHub annotations and resolves them from the repository root', () => {
  vi.stubEnv('GITHUB_WORKSPACE', dir);
  try {
    const file = join(dir, 'a,b:c%.js');
    const { out } = print(
      { file, message: '100%\r\nbad: a,b', clause: 'low', counterexample: { x: '1', y: '2' } },
      true,
    );
    expect(out[0]).toBe(
      '::error file=a%2Cb%3Ac%25.js,line=1,col=1::100%25%0D%0Abad: a,b [low]%0ACounterexample  x = 1, y = 2',
    );
  } finally {
    vi.unstubAllEnvs();
  }
});

test('counts verified functions with an explicit nontrivial postcondition without a review', () => {
  const file = join(dir, 'counts.ts');
  writeFileSync(
    file,
    `/** @requires n >= 0 */
export function next(n: number) { return n + 1; }
/** @ensures true */
export function identity(b: boolean) { return b; }
/** @ensures result === !b
 * @ensures result !== b */
export function invert(b: boolean) { return !b; }`,
  );
  const result = spawnSync(process.execPath, [...cli, 'check', '--no-config', file], { encoding: 'utf8' });
  expect(result.status).toBe(0);
  expect(result.stdout).toMatch(/3 verified, 1 with a nontrivial postcondition, 0 diagnostics\n$/);
});

test('names the files whose contracts were not checked and succeeds', () => {
  const a = join(dir, 'uses.ts');
  writeFileSync(
    a,
    "import type { K } from './types.js';\n/** @ensures result === x */\nexport function f(x: K): K { return x; }\n",
  );
  writeFileSync(
    join(dir, 'types.ts'),
    'export type K = bigint;\n/** @ensures result === 1n */\nexport function g(): K { return 2n; }\n',
  );
  const run = (...args: string[]) => spawnSync(process.execPath, [...cli, 'check', ...args, a], { encoding: 'utf8' });
  const text = run();
  expect(text.stdout).toContain('types.ts: 1 contract not checked. Only its types are imported\n');
  expect(text.stdout).toContain('1 verified, 0 diagnostics, 1 not checked');
  expect(text.status).toBe(0);
  expect(JSON.parse(run('--json').stdout)).toMatchObject({ unchecked: 1, typesOnly: [{ contracts: 1 }] });
});

const status = (...args: string[]) =>
  spawnSync(process.execPath, [...cli, 'check', ...args], { timeout: 30_000 }).status;

test.each(['', '--format=github', '--json', '--review', '--assumptions', '--evidence'])(
  'exit codes separate verified and failed checks with the flag "%s"',
  (flag) => {
    const mode = flag ? [flag] : [];
    expect(status('examples/refund.js', ...mode)).toBe(0);
    expect(status('examples/failing/broken.vts', ...mode)).toBe(1);
  },
  90000,
);

test('exit codes separate misused checks', () => {
  for (const flags of [
    '--json',
    '--evidence',
    '--assumptions',
    '--review',
    '--gen-tests=x.mjs',
    '--format=github',
    '--modular',
    '--workers=4',
  ])
    expect(status('examples/refund.js', '--watch', flags), flags).toBe(2);
  expect(status('examples/refund.js', '--format', 'github', '--json')).toBe(2);
  // Erasable TypeScript is a valid watch target. Native .vts files require ordinary checking.
  expect(status('examples/failing/broken.vts', '--watch', '--isolated')).toBe(2);
}, 90000);

const source = (n: string) => `/** @ensures result === 1n */\nexport function one(){return ${n};}\n`;

test('watch rechecks after a save, a replaced file and an edited import', async () => {
  const file = join(dir, 'watched.js');
  const leaf = join(dir, 'leaf.js');
  writeFileSync(file, source('1n'));
  const { child, interrupt } = watchCLI(file);
  // The watch prompt on stdout can arrive before the counterexample on stderr.
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (data) => (stdout += data));
  child.stderr.on('data', (data) => (stderr += data));
  const next = async (summary: RegExp | undefined, diagnostic?: RegExp) => {
    await vi.waitFor(
      () => {
        expect(stdout, stderr).toContain('Watching for changes');
        if (summary) expect(stdout).toMatch(summary);
        if (diagnostic) expect(stderr).toMatch(diagnostic);
      },
      { timeout: 30000, interval: 50 },
    );
    stdout = '';
    stderr = '';
  };
  try {
    await next(/1 verified, 0 diagnostics/);
    writeFileSync(file, source('2n'));
    await next(/0 verified, 1 diagnostics/, /Postcondition failed[^]*Counterexample/);
    // Many editors save by renaming a temporary file over the original.
    writeFileSync(file + '.tmp', `import { leaf } from './leaf.js';\n` + source('leaf()'));
    renameSync(file + '.tmp', file);
    await next(/0 verified, \d+ diagnostics/, /leaf/);
    writeFileSync(leaf, source('1n').replace('one', 'leaf'));
    await next(/2 verified, 0 diagnostics/);
    rmSync(file);
    await next(undefined, /Cannot read input file/);
    writeFileSync(file, source('1n'));
    await next(/1 verified, 0 diagnostics/);
    expect(await interrupt()).toEqual([0, null]);
  } finally {
    child.kill('SIGKILL');
  }
}, 120000);

const native = (n: string) => `function one(): bigint ensures result === 1n; { return ${n}; }`;

test('watch reports an error during a later run and continues', async () => {
  const file = join(dir, 'reserved.vts');
  writeFileSync(file, native('1n'));
  const exitCode = process.exitCode;
  const stop = new AbortController();
  using log = vi.spyOn(console, 'log').mockImplementation(() => {});
  using error = vi.spyOn(console, 'error').mockImplementation(() => {});
  const count = (n: number) =>
    vi.waitFor(() => expect(log.mock.calls.filter(([line]) => line.startsWith('Watching'))).toHaveLength(n), 20000);
  const done = expect(watch(() => loadProject([file]), {}, [], stop.signal)).rejects.toThrow('aborted');
  try {
    await count(1);
    writeFileSync(file + '.ts', '');
    writeFileSync(file, native('2n'));
    await count(2);
    expect(error).toHaveBeenCalledWith(expect.stringContaining('Reserved compiler path'));
    rmSync(file + '.ts');
    writeFileSync(file, native(' 1n'));
    await count(3);
    expect(log).toHaveBeenLastCalledWith(expect.stringMatching(/^Watching/));
    expect(log.mock.calls.filter(([line]) => line === '1 verified, 0 diagnostics')).toHaveLength(2);
  } finally {
    stop.abort();
    await done;
    process.exitCode = exitCode;
  }
}, 60000);

test('watch follows relative imports and skips one it cannot read', async () => {
  const [entry, helper, locked] = ['entry.js', 'helper.js', 'locked.js'].map((name) => join(dir, name)) as [
    string,
    string,
    string,
  ];
  writeFileSync(entry, `import { helper } from './helper.js';\n` + source('helper()'));
  // A comment is enough for the import scan, and the checker ignores it.
  writeFileSync(helper, `// from './locked.js'\n` + source('1n').replace('one', 'helper'));
  writeFileSync(locked, '');
  chmodSync(locked, 0);
  const exitCode = process.exitCode;
  const stop = new AbortController();
  using log = vi.spyOn(console, 'log').mockImplementation(() => {});
  using _error = vi.spyOn(console, 'error').mockImplementation(() => {});
  const printed = (line: string) =>
    vi.waitFor(() => expect(log.mock.calls.map(([text]) => text)).toContain(line), 20000);
  const done = expect(watch(() => loadProject([entry]), {}, [], stop.signal)).rejects.toThrow('aborted');
  try {
    await printed('2 verified, 0 diagnostics');
    // Only the imported file changes, so its caller is no longer proved.
    writeFileSync(helper, source('2n').replace('one', 'helper'));
    await printed('0 verified, 2 diagnostics');
  } finally {
    stop.abort();
    await done;
    process.exitCode = exitCode;
  }
}, 60000);

test('the action passes inputs as data and keeps the exit status', () => {
  const action = readFileSync('action.yml', 'utf8').replaceAll('\r\n', '\n');
  const script = action.split('run: |\n')[1]!.replace(/^ {8}/gm, '');
  expect(script).not.toContain('${{');
  const temp = join(dir, 'runner');
  const bin = join(temp, 'verifyscript/node_modules/.bin');
  const work = join(dir, 'work');
  mkdirSync(bin, { recursive: true });
  mkdirSync(work);
  // Stand in for npm, since the package is not published yet.
  for (const [path, body] of [
    [join(temp, 'npm'), 'printf "npm:%s\\n" "$@"'],
    [join(bin, 'vsc'), 'printf "vsc:%s\\n" "$@"; exit 1'],
  ] as const) {
    writeFileSync(path, '#!/bin/sh\n' + body + '\n');
    chmodSync(path, 0o755);
  }
  for (const name of ['a.js', 'b.js', '--json.js']) writeFileSync(join(work, name), '');
  const result = spawnSync(
    'bash',
    ['--noprofile', '--norc', '-eo', 'pipefail', '-c', 'PATH="../runner:$PATH"\n' + script],
    {
      cwd: work,
      encoding: 'utf8',
      env: {
        ...process.env,
        RUNNER_TEMP: '../runner',
        RTS_FILES: '*.js\n$(touch pwned)',
        RTS_VERSION: '1.2.3; touch pwned',
        RTS_ARGS: '--lib es2022,* `touch pwned`',
      },
    },
  );
  expect(result.status, result.stderr).toBe(1);
  expect(existsSync(join(work, 'pwned'))).toBe(false);
  expect(result.stdout).toContain('npm:verifyscript@1.2.3; touch pwned\n');
  const args = [...result.stdout.matchAll(/^vsc:(.*)$/gm)].map(([, value]) => value);
  expect(args.slice(0, 7)).toEqual(['check', '--format', 'github', '--lib', 'es2022,*', '`touch', 'pwned`']);
  expect(args.slice(7, -2).toSorted()).toEqual(['./--json.js', 'a.js', 'b.js']);
  expect(args.slice(-2)).toEqual(['$(touch', 'pwned)']);
});

function project(name: string, files: Record<string, string>) {
  const path = join(dir, name);
  mkdirSync(path);
  for (const [file, text] of Object.entries(files)) writeFileSync(join(path, file), text);
  return path;
}

test('the action counts functions and enforces coverage without masking failures', () => {
  const cwd = project('coverage', {
    'tsconfig.json': '{"compilerOptions":{"strict":true,"target":"es2022","types":[]}}',
    'input.ts':
      source('1n') +
      `/** @trusted @ensures result === 1 */
export function assumed(): number { return eval('1') as number; }
export function other(): number { return 2; }`,
  });
  const run = (minimum: string, ...flags: string[]) => {
    const output = join(cwd, 'output');
    const summary = join(cwd, 'summary');
    writeFileSync(output, '');
    writeFileSync(summary, '');
    const result = spawnSync(process.execPath, [...cli, 'check', '--format', 'github', ...flags], {
      cwd,
      encoding: 'utf8',
      env: { ...process.env, RTS_MINIMUM_COVERAGE: minimum, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary },
    });
    return { ...result, output: readFileSync(output, 'utf8'), summary: readFileSync(summary, 'utf8') };
  };
  expect(run('33.33')).toMatchObject({
    status: 0,
    output:
      'core=1\nconditional=0\ncore-coverage=33.33\nconditional-coverage=0\nverified=1\ntrusted=1\nchecked=1\ncoverage=33.33\n',
    summary: expect.stringContaining('1 verified, 1 trusted, 1 checked, 1 skipped'),
  });
  expect(run('0', '--review')).toMatchObject({
    status: 0,
    output: expect.stringMatching(
      /coverage=33\.33\nindependent=0\nindependent-share=0\nexact=1\nloose=0\nnone=0\ninconclusive=0\nunsupported=0\n$/,
    ),
    summary: expect.stringMatching(/\n1 verified: 1 exact/),
  });
  expect(run('33.34')).toMatchObject({ status: 1, stderr: expect.stringContaining('::error::Verified coverage') });
  expect(run('101').status).toBe(2);
  writeFileSync(join(cwd, 'input.ts'), source('2n'));
  expect(run('0')).toMatchObject({
    status: 1,
    output:
      'core=0\nconditional=0\ncore-coverage=0\nconditional-coverage=0\nverified=0\ntrusted=0\nchecked=1\ncoverage=0\n',
  });
}, 60000);

test('moving an unverified function to a separate project file cannot bypass the threshold', () => {
  const cwd = project('split-coverage', {
    'tsconfig.json': '{"compilerOptions":{"strict":true,"target":"es2022","types":[]}}',
    'main.ts': source('1n'),
    'unrelated.ts': 'export function other() { return 2n; }',
    'main.test.ts': 'export function testOnly() { return 3n; }',
  });
  const run = (...files: string[]) =>
    spawnSync(process.execPath, [...cli, 'check', '--format', 'github', ...files], {
      cwd,
      encoding: 'utf8',
      env: { ...process.env, RTS_MINIMUM_COVERAGE: '100', GITHUB_OUTPUT: '', GITHUB_STEP_SUMMARY: '' },
    });
  expect(run()).toMatchObject({ status: 1, stdout: expect.stringContaining('1 skipped. Verified coverage 50%') });
  expect(run('main.ts')).toMatchObject({ status: 0, stdout: expect.stringContaining('Verified coverage 100%') });
  writeFileSync(join(cwd, 'unrelated.ts'), 'export default (() => 1);');
  writeFileSync(join(cwd, 'main.ts'), source('1n') + '\nexport default () => 2;');
  expect(run()).toMatchObject({ status: 1, stdout: expect.stringContaining('2 skipped. Verified coverage 33.33%') });
  writeFileSync(join(cwd, 'unrelated.ts'), 'const f = () => 1; export default f;');
  expect(run()).toMatchObject({ status: 1, stdout: expect.stringContaining('2 skipped. Verified coverage 33.33%') });
  writeFileSync(join(cwd, 'main.ts'), "import { helper } from './helper.js';\n" + source('helper()'));
  writeFileSync(join(cwd, 'helper.ts'), 'export function helper() { return 1n; }');
  writeFileSync(
    join(cwd, 'unrelated.ts'),
    'export const arrow = (() => 0), expr = function() {}; export class C { get x() {return 1;} f() {} }',
  );
  expect(run()).toMatchObject({
    status: 1,
    stdout: expect.stringContaining('2 checked, 4 skipped. Verified coverage 33.33%'),
  });
}, 60000);

test('a project without null checks gets a warning', () => {
  const run = (name: string, options: string, ...args: string[]) => {
    const cwd = project(name, {
      'tsconfig.json': `{ "compilerOptions": { "target": "es2022", "types": []${options} } }`,
      'one.ts': source('1n'),
    });
    return spawnSync(process.execPath, [...cli, 'check', ...args], { cwd, encoding: 'utf8' });
  };
  const warning = /1 verified, 0 diagnostics\nWarning: strictNullChecks is off in this project/;
  expect(run('nulls-off', ', "strictNullChecks": false')).toMatchObject({
    status: 0,
    stdout: expect.stringMatching(warning),
  });
  expect(run('strict-off', ', "strict": false').stdout).toMatch(warning);
  expect(run('nulls-on', ', "strict": false, "strictNullChecks": true').stdout).toMatch(/0 diagnostics\n$/);
  expect(run('strict-default', '').stdout).toMatch(/0 diagnostics\n$/);
  expect(JSON.parse(run('nulls-json', ', "strict": false', '--json').stdout)).toMatchObject({
    strictNullChecks: false,
  });
});

test('commands without files use the nearest tsconfig.json', () => {
  const cwd = project('project', {
    // Comments and trailing commas are allowed.
    'tsconfig.json':
      '{ "compilerOptions": { "allowJs": true, "target": "es2022", "types": [] }, /* all */ "include": ["*"], }',
    'one.js': source('1n'),
    'two.vts': native('1n').replace('one', 'two'),
    'plain.ts': 'export const plain = 1;',
    'plain.test.ts': 'export const plain = 2;',
  });
  const run = (...args: string[]) => {
    const { stdout, stderr, status } = spawnSync(process.execPath, [...cli, ...args], { cwd, encoding: 'utf8' });
    return { stdout, stderr, status };
  };
  const checked = run('check');
  expect(checked.stdout).toMatch(
    /2 verified, 0 diagnostics\nNot checked: 2 other project files, of which 1 test file assumed not to run with the program\n$/,
  );
  expect(checked.status).toBe(0);
  expect(JSON.parse(run('check', '-p', 'tsconfig.json', '--isolated', '--json').stdout)).toMatchObject({
    verified: ['one'],
    skippedFiles: [/plain\.ts$/, /two\.vts$/, /plain\.test\.ts$/].map((name) => expect.stringMatching(name)),
    testFiles: [expect.stringMatching(/plain\.test\.ts$/)],
  });
  const built = run('build', '--project', '.');
  expect(built.stdout).toMatch(
    /Wrote build[\\/]two\.js[^]*1 verified, 0 diagnostics\nNot checked: 3 other project files, of which 1 test file assumed not to run with the program\n$/,
  );
  expect(existsSync(join(cwd, 'build/two.js'))).toBe(true);
  expect(run('check', 'one.js').stdout).toMatch(/1 verified, 0 diagnostics\n$/);
  expect(run('check', '-p', '.', 'one.js')).toMatchObject({
    status: 2,
    stderr: expect.stringContaining('cannot be mixed'),
  });
  rmSync(join(cwd, 'tsconfig.json'));
  expect(run('check')).toMatchObject({ status: 2, stderr: expect.stringContaining('add a tsconfig.json') });
}, 90000);

test('watch follows the files and options of a project', async () => {
  const base = { compilerOptions: { allowJs: true, target: 'es2022', types: [] }, include: ['*'] };
  const path = project('watched', { 'tsconfig.json': JSON.stringify(base), 'one.js': source('1n') });
  const config = join(path, 'tsconfig.json');
  const exitCode = process.exitCode;
  const stop = new AbortController();
  using log = vi.spyOn(console, 'log').mockImplementation(() => {});
  using error = vi.spyOn(console, 'error').mockImplementation(() => {});
  const lines = () => log.mock.calls.map(([line]) => String(line));
  const run = (n: number) =>
    vi.waitFor(() => expect(lines().filter((line) => line.startsWith('Watching'))).toHaveLength(n), 20000);
  const done = expect(watch(() => loadProject([], { project: path }), {}, [], stop.signal)).rejects.toThrow('aborted');
  try {
    await run(1);
    writeFileSync(join(path, 'two.js'), source('1n').replace('one', 'two'));
    await run(2);
    expect(lines()).toContain('2 verified, 0 diagnostics');
    writeFileSync(config, '{');
    await run(3);
    expect(error).toHaveBeenLastCalledWith(expect.stringContaining("'}' expected"));
    // An unchanged error does not start another run.
    await new Promise((done) => setTimeout(done, 2500));
    await run(3);
    writeFileSync(config, JSON.stringify({ ...base, exclude: ['two.js'] }));
    await run(4);
    expect(lines().filter((line) => line === '1 verified, 0 diagnostics')).toHaveLength(2);
  } finally {
    stop.abort();
    await done;
    process.exitCode = exitCode;
  }
}, 90000);

test('watch follows the declarations of an imported package', async () => {
  const contract = (tag: string) => `/** ${tag} */\nexport declare function leaf(): bigint;\n`;
  const path = project('package', {
    'package.json': '{"name":"app","type":"module"}',
    'main.ts': `import { leaf } from 'acme';\n/** @ensures result === 1n */\nexport function f(): bigint { return leaf(); }\n`,
  });
  mkdirSync(join(path, 'node_modules/acme'), { recursive: true });
  const write = (name: string, text: string) => writeFileSync(join(path, 'node_modules/acme', name), text);
  write('package.json', '{"name":"acme","types":"./index.d.ts"}');
  // The declaration is one step away from the file that the import names.
  write('index.d.ts', "export * from './leaf.js';\n");
  write('leaf.d.ts', contract('@ensures result === 1n'));
  const exitCode = process.exitCode;
  const stop = new AbortController();
  using log = vi.spyOn(console, 'log').mockImplementation(() => {});
  using _error = vi.spyOn(console, 'error').mockImplementation(() => {});
  const lines = () => log.mock.calls.map(([line]) => String(line));
  const run = (n: number) =>
    vi.waitFor(() => expect(lines().filter((line) => line.startsWith('Watching'))).toHaveLength(n), 20000);
  const load = () => loadProject([join(path, 'main.ts')]);
  const done = expect(watch(load, {}, [], stop.signal)).rejects.toThrow('aborted');
  try {
    await run(1);
    expect(lines()).toContain('1 verified, 0 diagnostics');
    write('leaf.d.ts', contract('@ensures result === 2n'));
    await run(2);
    expect(lines()).toContain('0 verified, 1 diagnostics');
  } finally {
    stop.abort();
    await done;
    process.exitCode = exitCode;
  }
}, 60000);

test('lists each affected contract at its declaration under the shared diagnostic', () => {
  const { out, err } = print(
    {
      affected: [
        { file: 'a.ts', line: 3, column: 1, name: 'first' },
        { file: 'b.ts', line: 5, column: 2, name: 'second' },
      ],
    },
    true,
  );
  expect(err).toEqual([
    'x.js:1:1  failed',
    '  a.ts:3:1  Cannot check first because of the error at x.js:1',
    '  b.ts:5:2  Cannot check second because of the error at x.js:1',
  ]);
  expect(out).toContain('0 verified, 1 diagnostics');
  expect(out).toContainEqual(expect.stringContaining('line=5,col=2::Cannot check second'));
});

test('core policy follows trusted calls transitively and distinguishes isolation', () => {
  const cwd = project('levels', {
    'simple.js': source('1n'),
    'calls.ts': `/** @trusted @ensures result === x */
export function external(x: bigint): bigint { return x; }
/** @ensures result === x */
export function forward(x: bigint): bigint { return external(x); }
/** @ensures result === x */
export function indirect(x: bigint): bigint { return forward(x); }
`,
  });
  const run = (...args: string[]) => spawnSync(process.execPath, [...cli, 'check', ...args], { cwd, encoding: 'utf8' });
  expect(run('--require-core', 'simple.js').status).toBe(0);
  const isolated = run('--isolated', '--require-core', 'simple.js');
  expect(isolated.status).toBe(1);
  expect(isolated.stdout).toMatch(/1 verified under assumptions[\s\S]*one .*\n +assumes: isolated/);
  const calls = run('--json', 'calls.ts', 'simple.js');
  expect(calls.status).toBe(0);
  const data = JSON.parse(calls.stdout);
  expect(data.proofLevels).toHaveLength(3);
  expect(data.proofLevels).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ name: 'one', level: 'core', reasons: [] }),
      expect.objectContaining({ name: 'indirect', level: 'conditional', reasons: ['contract of external'] }),
    ]),
  );
  expect(run('--require-core', '--json', 'calls.ts').status).toBe(1);
}, 60000);
