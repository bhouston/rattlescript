import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { format } from 'node:util';
import { expect, test, vi } from 'vitest';
import { commandLine, extendMatchers, scratchDirectory } from 'vitest-command-line';
import { runCli, type Commands } from '../packages/cli/src/run.js';
import { expandGlobs, printReport } from '../packages/cli/src/cli-shared.js';
import { command as check } from '../packages/cli/src/commands/check.js';
import { command as build } from '../packages/cli/src/commands/build.js';
import { command as aliases } from '../packages/cli/src/commands/explore-aliases.js';
import { command as suggest } from '../packages/cli/src/commands/suggest.js';

extendMatchers();

// Exercise the same parser and handlers without starting a solver process per invocation.
const cli = commandLine({
  command: ['vsc'],
  async run({ command, io }) {
    const exitCode = process.exitCode;
    const log = vi.spyOn(console, 'log').mockImplementation((...args) => io.stdout.write(format(...args) + '\n'));
    const error = vi.spyOn(console, 'error').mockImplementation((...args) => io.stderr.write(format(...args) + '\n'));
    try {
      process.exitCode = 0;
      await runCli(command.slice(1), async () => [check, build, aliases, suggest] as Commands);
      return Number(process.exitCode);
    } finally {
      log.mockRestore();
      error.mockRestore();
      process.exitCode = exitCode;
    }
  },
});

const refund = 'examples/refund.js';

test('defaults to check for files and check options', async () => {
  const explicit = await cli.run(['check', refund, '--json']);
  expect(explicit).toSucceed();
  for (const args of [
    [refund, '--json'],
    ['--json', refund],
  ]) {
    const result = await cli.run(args);
    expect(result).toSucceed();
    expect(result.json()).toEqual(explicit.json());
  }
});

test('reports proof inputs, goals and alternative returns', async () => {
  const assumptions = await cli.run(['check', refund, '--assumptions', '--approved-contracts', 'none']);
  expect(assumptions.json()).toMatchObject({ assumptions: [{ name: 'refund' }] });
  const evidence = await cli.run([
    'check',
    refund,
    '--evidence',
    '--trace-solver',
    '--lib',
    'es2022,dom',
    '--approved-contracts',
    'es',
  ]);
  expect(evidence.json()).toMatchObject({ evidence: [{ name: 'refund', goals: expect.any(Array) }] });
  expect(JSON.parse(evidence.stderr.split('\n')[0])).toHaveProperty('argv');
  const review = await cli.run(['check', refund, '--review']);
  expect(review).toHaveStdout(/1 verified: 1 (?:exact|loose)/);
});

test('creates a loop proof once and checks its annotations without changing the source', async () => {
  await using dir = scratchDirectory();
  await dir.create();
  const file = join(dir.path, 'advance.ts');
  const proof = join(dir.path, 'proof.json');
  const original = `/** @requires n >= 0n */
export function advance(n: bigint): bigint {
  let i = 0n;
  while (i < n) { i++; }
  return i;
}`;
  writeFileSync(file, original);
  const init = await cli.run(['check', file, '--init-proof', proof]);
  expect(init).toSucceed();
  const plan = JSON.parse(readFileSync(proof, 'utf8'));
  expect(plan).toMatchObject({
    version: 1,
    source: 'advance.ts',
    loops: [{ name: 'advance', fingerprint: expect.any(String) }],
  });
  plan.loops[0].invariants = ['i >= 0n'];
  plan.loops[0].decreases = 'n - i';
  writeFileSync(proof, JSON.stringify(plan));
  expect((await cli.run(['check', file, '--init-proof', proof])).exitCode).toBe(2);
  const result = await cli.run(['check', file, '--proof', proof, '--json']);
  expect(result).toSucceed();
  expect(result.json()).toMatchObject({ verified: ['advance'], diagnostics: [] });
  expect(readFileSync(file, 'utf8')).toBe(original);
});

test('lists the numbers without a numeric type, which do not change the exit code', async () => {
  await using dir = scratchDirectory();
  await dir.create();
  const file = join(dir.path, 'same.ts');
  writeFileSync(file, '/** @ensures true */\nexport function same(x: number): number { return x; }');
  const found = await cli.run(['check', file, '--warn-number-types']);
  expect(found).toSucceed();
  expect(found).toHaveStderr(/same\.ts:2:22  Warning: x has the type number\. Declare it as int/);
  expect(found).toHaveStdout(/^2 declarations without a numeric type$/m);
  const json = await cli.run(['check', file, '--warn-number-types', '--json']);
  expect(json).toSucceed();
  expect(json.json()).toMatchObject({
    warnings: [
      { line: 2, column: 22 },
      { line: 2, column: 34 },
    ],
  });
  expect((await cli.run(['check', file, '--json'])).json()).not.toHaveProperty('warnings');
});

test('usage and command errors return status 2', async () => {
  for (const [args, pattern] of [
    [['check', refund, '--schema-plugins', 'unknown'], /schemaPlugins/],
    [['check', '--nope'], /Usage/],
    [['check', refund, '--approved-contracts', 'es,,dom'], /comma-separated/],
    [['check', refund, '--lib', 'es2022,mod'], /Argument for '--lib' option must be/],
    [['check', refund, '--gen-tests', 'bad.js'], /\.mjs/],
    [['build', refund, '--outDir='], /output directory/],
  ] as const) {
    const result = await cli.run([...args]);
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toMatch(pattern);
  }
});

test('suggests preconditions without failing', async () => {
  await using dir = scratchDirectory();
  await dir.create();
  const file = join(dir.path, 'average.ts');
  writeFileSync(file, 'export function average(total: bigint, count: bigint): bigint {\n  return total / count;\n}\n');
  const text = await cli.run(['suggest', file]);
  expect(text).toSucceed();
  expect(text.stdout).toContain(':2:10  average: Division by zero');
  expect(text.stdout).toContain('Counterexample  count = 0');
  expect(text.stdout).toContain('Suggestion  @requires count !== 0n');
  expect(text.stdout).toContain('1 suggestions, 0 not checked');
  expect((await cli.run(['suggest', file, '--json'])).json()).toMatchObject({
    suggestions: [{ name: 'average', kind: 'failure', requires: 'count !== 0n' }],
    unsupported: [],
  });
  const none = await cli.run(['suggest']);
  expect(none.exitCode).toBe(2);
  expect(none.stderr).toContain('Provide at least one source file');
});

test('writes guarded modules and declarations only after verification', async () => {
  await using dir = scratchDirectory();
  await dir.create();
  const out = join(dir.path, 'out');
  const run = (...args: string[]) => cli.run(['build', '--outDir', out, ...args]);
  expect((await run('examples/failing/broken.vts')).exitCode).toBe(1);
  expect(existsSync(out)).toBe(false);
  const result = await run('examples/native/samples.vts', '--checked-exports');
  expect(result).toSucceed();
  expect(result).toHaveStdout(/Checked export scans sample.values/);
  expect(result.stdout).toContain(`Wrote ${join(out, 'samples.js')} and ${join(out, 'samples.d.ts')}`);
  expect(readFileSync(join(out, 'samples.js'), 'utf8')).toContain('TypeError');
  expect(readFileSync(join(out, 'samples.d.ts'), 'utf8')).toContain('sample');
  expect(await run('examples/native/clamp.vts')).toSucceed();
});

test('writes nothing if two sources have the same output', async () => {
  await using dir = scratchDirectory();
  await dir.create();
  const save = (name: string, text: string) => {
    mkdirSync(dirname(join(dir.path, name)), { recursive: true });
    writeFileSync(join(dir.path, name), text);
    return join(dir.path, name);
  };
  const out = join(dir.path, 'out');
  const run = (...files: string[]) => cli.run(['build', '--outDir', out, ...files]);
  const one = 'export function one(): int ensures result === 1; { return 1; }';
  const type = save('a/point.vts', 'export type Point = { readonly x: int };');
  const same = save('b/point.vts', one);
  const use = save(
    'use.vts',
    `import type { Point } from './a/point.vts';
export function x(p: Point): int ensures result === p.x; { return p.x; }`,
  );
  // The second build reaches one of the files only through an import.
  for (const files of [
    [type, same],
    [use, same],
  ]) {
    const result = await run(...files);
    expect(result.exitCode).toBe(2);
    for (const text of [type, same, 'both compile to point.js']) expect(result.stderr).toContain(text);
    expect(existsSync(out)).toBe(false);
  }
  const { stdout } = await run(use);
  for (const name of ['use', 'point'])
    expect(stdout).toContain(`Wrote ${join(out, name + '.js')} and ${join(out, name + '.d.ts')}`);
});

test('writes replayable failures once, without overwriting a test', async () => {
  await using dir = scratchDirectory();
  await dir.create();
  const file = join(dir.path, 'broken.js');
  const path = join(dir.path, 'regression.mjs');
  writeFileSync(
    file,
    '/**\n * @param {number} x\n * @requires x === 1\n * @ensures result === 2\n */\nexport function broken(x){return x;}',
  );
  const run = (source: string, ...args: string[]) => cli.run(['check', source, '--gen-tests', path, ...args]);
  expect((await run(refund, '--json')).stderr).toBe('');
  expect(await run(refund)).toHaveStderr(/No replayable/);
  expect(await run(file)).toHaveStderr(/Wrote/);
  expect(readFileSync(path, 'utf8')).toContain('broken(1)');
  expect(await run(file, '--json')).toHaveStderr(/EEXIST/);
});

test('reports concrete and abstract models and review detail', () => {
  const exitCode = process.exitCode;
  using log = vi.spyOn(console, 'log').mockImplementation(() => {});
  using error = vi.spyOn(console, 'error').mockImplementation(() => {});
  const item = { file: refund, name: 'refund', replacement: '0', status: 'allowed' } as const;
  const d = { file: refund, line: 2, column: 3, message: 'failed', counterexample: { x: '0' } };
  try {
    printReport({
      verified: [],
      review: [item, { ...item, abstract: true }, { ...item, status: 'inconclusive', reason: 'timeout' }],
      diagnostics: [
        { file: refund, line: 1, column: 1, message: 'unsupported' },
        d,
        { ...d, abstract: true, clause: 'positive' },
      ],
    });
    expect(log).toHaveBeenCalledWith('  refund: return 0 is allowed');
    expect(log).toHaveBeenCalledWith('  refund: return 0 is allowed (difference may be abstract)');
    expect(log).toHaveBeenCalledWith('  refund: return 0 is inconclusive (timeout)');
    expect(error).toHaveBeenCalledWith('  Counterexample  x = 0');
    expect(error).toHaveBeenCalledWith('  Solver model (may be abstract)  x = 0');
    expect(error).toHaveBeenCalledWith(join('examples', 'refund.js') + ':2:3  failed [positive]');
  } finally {
    process.exitCode = exitCode;
  }
});

test('writes an OpenCLI document for the registered commands', async () => {
  await using dir = scratchDirectory();
  await dir.create();
  const file = join(dir.path, 'spec.json');
  expect(await cli.run(['__opencli', '--out', file])).toSucceed();
  expect(JSON.parse(readFileSync(file, 'utf8')).commands).toHaveProperty('vsc check');
});

test('explore-aliases writes portable tests only on failure', async () => {
  const name = 'explore-aliases';
  await using dir = scratchDirectory();
  await dir.create();
  const file = join(dir.path, 'fixture.mjs');
  const path = join(dir.path, 'regression.mjs');
  writeFileSync(
    file,
    `
 export const create=()=>({a:{x:5},b:{x:4}});
 export const snapshot=()=>null;
 export const invoke=()=>null;
 export const check=(_,roots)=>roots.a!==roots.b;
 `,
  );
  const run = (...args: string[]) => cli.run([name, file, ...args]);
  expect(await run('--gen-tests', 'bad.js')).toHaveStderr(/\.mjs/);
  const failure = await run('--gen-tests', path);
  expect(failure.exitCode, failure.stderr).toBe(1);
  expect(readFileSync(path, 'utf8')).toContain('./fixture.mjs');
  expect(await run('--gen-tests', path)).toHaveStderr(/EEXIST/);
  const pass = join(dir.path, 'passing.mjs');
  writeFileSync(pass, 'export const create=()=>({}), snapshot=()=>null, invoke=()=>null, check=()=>true;');
  const empty = join(dir.path, 'empty.mjs');
  expect(await cli.run([name, pass, '--gen-tests', empty])).toSucceed();
  expect(existsSync(empty)).toBe(false);
  expect((await run()).exitCode).toBe(1);
});

test('forwards mixed and floating point arithmetic options', async () => {
  for (const mode of ['--mixed', '--float64']) {
    const result = await cli.run(['check', 'examples/failing/rounding.vts', mode, '--json']);
    expect(result.json()).toMatchObject({
      diagnostics: [{ message: 'Postcondition failed', counterexample: { $result: '0.30000000000000004' } }],
    });
  }
});

test('the executable reports a command discovery failure before parsing arguments', async () => {
  const exitCode = process.exitCode;
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  const fileCommands = vi.fn().mockRejectedValue('Unable to read the command directory');
  const loader = createRequire(new URL('../packages/cli/package.json', import.meta.url)).resolve('yargs-file-commands');
  vi.doMock(loader, () => ({ fileCommands }));
  try {
    await import('../packages/cli/src/cli.js');
    expect(fileCommands).toHaveBeenCalledWith({
      commandDirs: [join(import.meta.dirname, '../packages/cli/src/commands')],
    });
    expect(error).toHaveBeenCalledWith('Unable to read the command directory');
    expect(process.exitCode).toBe(2);
  } finally {
    vi.doUnmock(loader);
    error.mockRestore();
    process.exitCode = exitCode;
  }
});

test('reports the effective default for number on each function without a guarantee', async () => {
  await using dir = scratchDirectory();
  await dir.create();
  const file = join(dir.path, 'defaults.vts');
  writeFileSync(
    file,
    `/** @numeric int */
function integer(x: number): number {return x;}
/** @numeric float64 */
function floating(x: number): number {return x;}`,
  );
  const normal = await cli.run(['check', file]);
  expect(normal).toSucceed();
  expect(normal.stdout).toMatch(/✓ integer\n  .*0 postconditions.*number defaults to safe-integer/);
  expect(normal.stdout).toMatch(/✓ floating\n  .*0 postconditions.*number defaults to float64/);
  expect(normal.stdout.match(/No functional guarantee from explicit postconditions/g)).toHaveLength(2);
  expect((await cli.run(['check', file, '--json'])).json()).toMatchObject({
    summaries: [
      { name: 'integer', defaultNumber: 'safe-integer', postconditions: 0 },
      { name: 'floating', defaultNumber: 'float64', postconditions: 0 },
    ],
  });
});

test('distinguishes safety checks, literal true, refinements and explicit guarantees', async () => {
  await using dir = scratchDirectory();
  await dir.create();
  const file = join(dir.path, 'contracts.js');
  writeFileSync(
    file,
    `function bare(){return 1n;}
/** @param {bigint} x
 * @requires x >= 0n
 */
function pre(x){return x;}
/** @ensures placeholder: (true) */
function trivial(){return true;}
/** @param {uint8} x
 * @returns {uint8}
 */
function byte(x){return x;}
/** @ensures result === 0n */
function zero(){return 0n;}`,
  );
  const normal = await cli.run(['check', file]);
  expect(normal).toSucceed();
  expect(normal.stdout).toContain('1 precondition, 0 postconditions');
  expect(normal.stdout).toContain('1 postcondition (1 literal true)');
  expect(normal.stdout).toContain('1 return refinement, built-in checks passed');
  expect(normal.stdout.match(/No functional guarantee from explicit postconditions/g)).toHaveLength(4);
  expect((await cli.run(['check', file, '--json'])).json()).toMatchObject({
    summaries: [
      { name: 'bare', preconditions: 0, postconditions: 0, safetyChecksPassed: true },
      { name: 'pre', preconditions: 1, postconditions: 0 },
      { name: 'trivial', postconditions: 1, trivialPostconditions: 1 },
      { name: 'byte', preconditions: 0, postconditions: 0, returnRefinements: 1 },
      { name: 'zero', postconditions: 1, trivialPostconditions: 0 },
    ],
  });
  for (const mode of ['--json', '--assumptions', '--evidence']) {
    const strict = await cli.run(['check', file, mode, '--require-postconditions']);
    expect(strict.exitCode).toBe(1);
    expect(strict.json()).toMatchObject({
      verified: ['zero'],
      summaries: [{ name: 'zero' }],
      diagnostics: ['bare', 'pre', 'trivial', 'byte'].map((name) => ({
        message: expect.stringContaining('postcondition other than true for ' + name),
      })),
    });
  }
});

test('names the current directory in a diagnostic', async () => {
  const result = await cli.run(['check', '.']);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toMatch(/^\.:1:1 {2}This is a directory\. Pass files instead, for example \*\.js$/m);
});

test('expands globs to source files', async () => {
  await using dir = scratchDirectory();
  await dir.create();
  const at = (name: string) => join(dir.path, name);
  const zero = (name: string) => `/** @ensures result === 0 */\nexport function ${name}(): number { return 0; }\n`;
  for (const [name, text] of Object.entries({
    'tsconfig.json': '{ "include": ["src"] }',
    'src/a.ts': zero('a'),
    'src/deep/er/b.ts': zero('b'),
    'src/[id]/c.ts': zero('c'),
    'src/i/d.ts': zero('d'),
    'src/types.d.ts': 'declare const setting: number;\n',
    'src/notes.md': '',
    'src/node_modules/acme/index.ts': zero('acme'),
  })) {
    mkdirSync(dirname(at(name)), { recursive: true });
    writeFileSync(at(name), text);
  }
  const all = ['src/[id]/c.ts', 'src/a.ts', 'src/deep/er/b.ts', 'src/i/d.ts', 'src/types.d.ts'].map(at);
  expect(expandGlobs([at('src/**')]).toSorted()).toEqual(all.toSorted());
  // A path that exists is no pattern, overlaps count once, and a missing file keeps its own diagnostic.
  expect(expandGlobs([at('src/[id]/c.ts')])).toEqual([at('src/[id]/c.ts')]);
  expect(expandGlobs([at('src/a.ts'), at('src/*.{ts,js}')])).toEqual([at('src/a.ts'), at('src/types.d.ts')]);
  expect(expandGlobs([at('src/node_modules/**/*.ts')])).toEqual([at('src/node_modules/acme/index.ts')]);
  expect(expandGlobs([at('missing.ts')])).toEqual([at('missing.ts')]);

  // The project also supplies types.d.ts.
  const report = await cli.run(['check', at('src/**/*.ts'), '--json']);
  expect(report).toSucceed();
  const { verified } = report.json() as { verified: string[] };
  expect(verified.toSorted()).toEqual(['a', 'b', 'c', 'd']);
  const none = await cli.run(['check', at('src/*.vts')]);
  expect(none.exitCode).toBe(2);
  expect(none.stderr).toContain(`No source file matches '${at('src/*.vts')}'`);
});

test('expands globs in the approved contracts', async () => {
  await using dir = scratchDirectory();
  await dir.create();
  const file = join(dir.path, 'half.ts');
  writeFileSync(
    file,
    `/** @trusted\n * @ensures result === 1 */
export function one(): number { return 1; }
/** @ensures result === 1 */
export function same(): number { return one(); }
`,
  );
  const approved = (names: string) => cli.run(['check', file, '--json', '--approved-contracts', names]);
  expect((await approved('es')).exitCode).toBe(1);
  expect(await approved(`es,${join(dir.path, '*.ts')}`)).toSucceed();
});

test('strict builds reject uncovered private helpers before emission', async () => {
  await using dir = scratchDirectory();
  await dir.create();
  const file = join(dir.path, 'native.vts');
  const out = join(dir.path, 'out');
  const run = () => cli.run(['build', file, '--outDir', out, '--require-postconditions']);
  writeFileSync(file, 'function helper(): bigint {return 1n;}');
  expect((await run()).exitCode).toBe(1);
  expect(existsSync(out)).toBe(false);
  writeFileSync(file, 'function helper(): bigint ensures result === 1n; {return 1n;}');
  expect(await run()).toSucceed();
});

test('suggest can print checked postconditions and loop clauses as JSDoc or JSON', async () => {
  await using dir = scratchDirectory();
  await dir.create();
  const file = join(dir.path, 'bounds.ts');
  writeFileSync(
    file,
    `export function limit(x: bigint, y: bigint): bigint {
  if (x < y) return y;
  return x;
}
/** @requires n >= 0n */
export function scan(n: bigint): bigint {
  let i = 0n;
  while (i < n) i += 1n;
  return i;
}`,
  );
  const text = await cli.run(['suggest', '--ensures', file]);
  expect(text).toSucceed();
  expect(text.stdout).toContain(':1:1  limit: proved');
  expect(text.stdout).toContain('/** @ensures result >= y */');
  expect(text.stdout).not.toContain('@decreases');
  const json = await cli.run(['suggest', '--ensures', '--loops', '--json', file]);
  expect(json.json()).toMatchObject({
    suggestions: [
      { clauses: ['@ensures result >= y'] },
      { clauses: ['@ensures x < y || result === x'] },
      {
        name: 'scan',
        line: 8,
        column: 3,
        clauses: ['@invariant 0n <= i && i <= n', '@decreases n - i'],
        status: 'proved',
      },
    ],
  });
});

test('generates executable Node tests for trusted contracts and filters forbidden inputs', async () => {
  await using dir = scratchDirectory();
  await dir.create();
  const file = join(dir.path, 'time.ts');
  const suite = join(dir.path, 'contracts.mjs');
  const out = join(dir.path, 'guarded');
  writeFileSync(
    file,
    `/** @trusted
 * @requires x >= 0 && Number.isFinite(x)
 * @ensures Object.is(result, x) */
function clipped(x:number):number {return new Date(x).getTime();}
export {clipped as time};
/** @trusted
 * @requires s.length > 0
 * @ensures result > 0 */
export function size(s:string):number { return s.length; }
/** @trusted
 * @ensures !Number.isNaN(result) */
export default function stamp(d: Date): number { return d.getTime(); }
/** @trusted
 * @ensures !Number.isNaN(result) */
export function nan(x: number): number { return x; }
/** @trusted
 * @requires x > 0 && x < 1
 * @ensures result === x */
export function fraction(x: number): number { return Math.floor(x); }
/** @trusted
 * @requires x === 83
 * @ensures result === 0 */
export function sparse(x: number): number { return x; }`,
  );
  const run = () => cli.run(['build', file, '--outDir', out, '--checked-exports', '--gen-tests', suite]);
  const result = await run();
  expect(result).toSucceed();
  const executed = spawnSync(process.execPath, ['--test', '--test-reporter=tap', suite], { encoding: 'utf8' });
  expect(executed.status).toBe(1);
  expect(executed.stdout).toContain('clipped postcondition failed');
  expect(executed.stdout).toContain('stamp postcondition failed');
  expect(executed.stdout).toContain('fraction postcondition failed');
  expect(executed.stdout).toContain('nan postcondition failed');
  expect(executed.stdout).toContain('No sample satisfies the entry checks');
  expect(executed.stdout).toContain('time.time with [ -0 ]');
  expect(executed.stdout).toMatch(/ok \d+ - time.size/);
  expect(executed.stdout).not.toContain('precondition failed');
  writeFileSync(suite, 'edited');
  expect((await run()).exitCode).not.toBe(0);
  expect(readFileSync(suite, 'utf8')).toBe('edited');
});

test('reports uppercase JSDoc tags separately from numeric warnings', async () => {
  await using dir = scratchDirectory();
  await dir.create();
  const file = join(dir.path, 'tag.ts');
  writeFileSync(file, '/** @Ensures result === x */\nexport function same(x: bigint): bigint { return x; }');
  const found = await cli.run(['check', file]);
  expect(found).toSucceed();
  expect(found).toHaveStderr(/tag\.ts:1:5  Warning: Use lowercase @ensures instead of @Ensures/);
  expect(found).not.toHaveStdout(/numeric type/);
  const both = await cli.run(['check', file, '--warn-number-types']);
  expect(both).toHaveStdout(/Every number has a numeric type/);
  const json = await cli.run(['check', file, '--json']);
  expect(json).toSucceed();
  expect(json.json()).toMatchObject({
    verified: ['same'],
    warnings: [{ line: 1, column: 5, tag: 'Ensures' }],
    diagnostics: [],
  });
});

test('generated @fresh checks compare identities across calls, arguments and callbacks', async () => {
  await using dir = scratchDirectory();
  await dir.create();
  const file = join(dir.path, 'factories.ts');
  const suite = join(dir.path, 'fresh.mjs');
  writeFileSync(
    file,
    `
const shared = new Date(0);
/** @trusted
 * @fresh
 * @ensures true */
export function reused():Date { return shared; }
/** @trusted
 * @fresh
 * @ensures true */
export function argument(d:Date):Date {return d;}
/** @trusted
 * @fresh
 * @ensures true */
export function factory(d:Date, context:(d:Date)=>Date):Date {return context(new Date(d));}
type Context<R extends Date> = (d:Date | number | string) => R;
/** @trusted
 * @fresh
 * @ensures true */
export function conditional<R extends Date>(d:Date, context?:Context<R>):Date {
  if (context && context(d) === d) return d;
  return new Date(d);
}
/** @trusted
 * @fresh
 * @ensures true */
export function copy(d:Date, context:(d:Date)=>Date):Date {return new Date(context(d));}
/** @trusted
 * @ensures true */
export function borrowed(d:Date):Date {return d;}
`,
  );
  const result = await cli.run([
    'build',
    file,
    '--outDir',
    join(dir.path, 'out'),
    '--checked-exports',
    '--gen-tests',
    suite,
  ]);
  expect(result).toSucceed();
  const executed = spawnSync(process.execPath, ['--test', '--test-reporter=tap', suite], { encoding: 'utf8' });
  expect(executed.status).toBe(1);
  expect(executed.stdout).toContain('@fresh reused the same result');
  expect(executed.stdout).toContain('@fresh returned an argument');
  expect(executed.stdout).toContain('@fresh returned a callback result');
  expect(executed.stdout).toMatch(/not ok \d+ - factories.conditional/);
  expect(executed.stdout).toMatch(/^ok \d+ - factories.copy/m);
  expect(executed.stdout).toMatch(/^ok \d+ - factories.borrowed/m);
});

test('the strength gate accepts named exceptions and leaves review advisory by default', async () => {
  await using dir = scratchDirectory();
  await dir.create();
  const file = join(dir.path, 'a.ts');
  writeFileSync(
    file,
    `
    /** @ensures result === 1n */
    export function one(): bigint {return 1n;}
    /** @ensures result >= 0n */
    export function loose(): bigint {return 2n;}
    /** @ensures result */
    export function fixed(): boolean {return true;}`,
  );
  const run = (...flags: string[]) => cli.run(['check', ...flags, file]);
  const advisory = await run('--review');
  expect(advisory).toSucceed();
  expect(advisory.stdout).toContain('1 exact without repeating the body (33.33%)');
  const failed = await run('--require-strength', '--json', '--allow-weak', 'b.ts#one');
  expect(failed.exitCode, failed.stderr).toBe(1);
  expect(failed.json()).toMatchObject({ strength: { length: 3 } });
  expect(failed.stderr).toContain('a.ts#one repeats the body');
  expect(failed.stderr).toContain('a.ts#loose has a loose contract');
  expect(await run('--require-strength', '--allow-weak', file + '#one', '--allow-weak', file + '#loose')).toSucceed();
  expect((await run('--require-strength', '--clause-coverage')).exitCode).toBe(2);
  expect((await run('--allow-weak', 'a.ts#one')).exitCode).toBe(2);
  const config = join(dir.path, 'config.js');
  writeFileSync(config, "export default { requireStrength:true,allowWeak:['a.ts#loose','a.ts#one'] }");
  expect(await run('--config', config)).toSucceed();
});

test('save reviewed function outcomes separately from the final report', async () => {
  await using dir = scratchDirectory();
  await dir.create();
  const log = join(dir.path, 'progress.jsonl');
  const args = ['check', '--json', '--review', '--progress-log', log, refund, 'examples/failing/clamp.ts'];
  const result = await cli.run(args);
  expect(result.json()).toMatchObject({ verified: ['refund'], diagnostics: [expect.anything()] });
  const entries = readFileSync(log, 'utf8');
  expect(
    entries
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line)),
  ).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        name: 'refund',
        status: 'verified',
        summary: expect.objectContaining({ name: 'refund' }),
      }),
      { name: 'brokenClamp', status: 'failed' },
    ]),
  );
  expect((await cli.run(args)).stderr).toContain('EEXIST');
  expect(readFileSync(log, 'utf8')).toBe(entries);
});
