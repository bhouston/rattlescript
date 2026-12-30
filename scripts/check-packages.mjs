import assert from 'node:assert/strict';
import { copyFileSync, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import spawn from 'cross-spawn';

const cwd = mkdtempSync(join(tmpdir(), 'verifyscript-pack-'));
const run = (command, args) => {
  const result = spawn.sync(command, args, { cwd, encoding: 'utf8' });
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error(`${command} failed (${result.status ?? result.signal}):\n${result.stdout}${result.stderr}`);
  return result.stdout;
};
const manifest = (name) =>
  JSON.parse(
    readFileSync(join(cwd, 'node_modules', name === 'cli' ? 'verifyscript' : '@verifyscript/' + name, 'package.json')),
  );
try {
  writeFileSync(join(cwd, 'package.json'), JSON.stringify({ private: true, type: 'module' }));
  const [irTarball, coreTarball, ...tarballs] = ['ir', 'core', 'cli', 'typescript-plugin'].map((name) => {
    const folder = resolve('packages', name);
    run('pnpm', ['--dir', folder, 'pack', '--pack-destination', cwd]);
    const { name: packageName, version } = JSON.parse(readFileSync(join(folder, 'package.json')));
    return join(cwd, packageName.replace(/^@/, '').replace('/', '-') + '-' + version + '.tgz');
  });
  // Install outside the workspace so missing files and undeclared dependencies surface.
  const install = (...files) => run('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund', ...files]);
  // The version of the intermediate language that core depends on is not in the registry yet.
  install(irTarball, coreTarball);
  // The Node contracts need @types/node. Copy it, since npm deletes through a link.
  cpSync('node_modules/@types/node', join(cwd, 'node_modules/@types/node'), { recursive: true, dereference: true });
  const core = manifest('core');
  const ir = manifest('ir');
  assert.equal(ir.version, core.version);
  assert.equal(core.dependencies['@verifyscript/ir'], core.version);
  assert.ok(!ir.dependencies.typescript);
  copyFileSync('examples/sample.js', join(cwd, 'sample.js'));
  run(process.execPath, [
    resolve('node_modules/typescript/bin/tsc'),
    '--noEmit',
    '--checkJs',
    '--target',
    'es2022',
    '--module',
    'esnext',
    '--moduleResolution',
    'bundler',
    '--types',
    '@verifyscript/core/jsdoc',
    'sample.js',
  ]);
  copyFileSync('examples/discount.js', join(cwd, 'discount.js'));
  copyFileSync('examples/platform/buffer.vts', join(cwd, 'buffer.vts'));
  run(process.execPath, [
    '--input-type=module',
    '-e',
    `
    import assert from 'node:assert/strict';
    import { verify, compile } from '@verifyscript/core';
    const report = await verify(['discount.js']);
    assert.deepEqual(report.verified, ['discount']);
    const result = await compile(['buffer.vts'], { compilerOptions: { types: ['node'] } });
    assert.deepEqual(result.diagnostics, []);
    assert.equal(result.outputs.length, 1);
  `,
  ]);
  install(tarballs[0]);
  const cli = manifest('cli');
  assert.equal(cli.version, core.version);
  assert.equal(cli.dependencies['@verifyscript/core'], core.version);
  const bin = join(cwd, 'node_modules/.bin/vsc');
  assert.equal(run(bin, ['--version']).trim(), core.version);
  assert.deepEqual(JSON.parse(run(bin, ['discount.js', '--json'])).verified, ['discount']);
  assert.ok(JSON.parse(run(bin, ['__opencli'])).commands['vsc build']);
  // The worker of `vsc test` runs from the installed package too.
  writeFileSync(
    join(cwd, 'share.ts'),
    `/** @requires Number.isInteger(x) && 10 <= x && x <= 20
 * @ensures result >= 0.5 && result <= 1 */
export function share(x: number): number { return x / 20; }
`,
  );
  const tested = run(bin, ['test', 'share.ts', '--inputs', '20']);
  assert.match(tested, /share/);
  const config = join(cwd, 'verify.config.ts');
  writeFileSync(
    config,
    `import { defineConfig } from 'verifyscript/config';
    const files: string[] = ['disc*.js'];
    export default defineConfig({ files, json: true });`,
  );
  assert.deepEqual(JSON.parse(run(bin, [])).verified, ['discount']);
  rmSync(config);
  // Within the default solver limits, the installed release proves the bound of a rounded quotient, and finds the
  // input that breaks it for a divisor below one.
  const quotient = (divisor) => {
    writeFileSync(
      join(cwd, 'quotient.ts'),
      `/** @numeric float64
 * @requires -3 <= x && x <= 3
 * @ensures result === 1 */
function bounded(x: number): number { return 1; }

/** @numeric float64
 * @requires Number.isFinite(x)
 * @ensures result === (-3 < x && x < 3 ? 1 : 0) */
function probe(x: number): number {
  if (x <= -3 || x >= 3) return 0;
  return bounded(x / ${divisor});
}

/** @numeric float64
 * @ensures result */
function edges(): boolean {
  return probe(0) === 1 && probe(-0) === 1 && probe(2.9999999999999996) === 1 && probe(-2.9999999999999996) === 1
    && probe(3) === 0 && probe(-3) === 0;
}
`,
    );
    const { status, stdout } = spawn.sync(bin, ['check', '--safe-integer', '--json', 'quotient.ts'], {
      cwd,
      encoding: 'utf8',
    });
    return { status, ...JSON.parse(stdout) };
  };
  const proved = quotient(3);
  assert.deepEqual([proved.status, proved.diagnostics], [0, []]);
  assert.deepEqual(proved.verified.toSorted(), ['bounded', 'edges', 'probe']);
  const wrong = quotient(0.5);
  assert.equal(wrong.status, 1);
  const [failure] = wrong.diagnostics;
  assert.deepEqual([failure.line, failure.message], [11, 'Precondition failed calling bounded']);
  assert.ok(Math.abs(failure.counterexample.x) < 3 && Math.abs(failure.counterexample.x / 0.5) > 3);
  install(tarballs[1]);
  const plugin = manifest('typescript-plugin');
  assert.equal(plugin.version, core.version);
  assert.equal(plugin.dependencies['@verifyscript/core'], core.version);
  for (const pkg of [ir, core, cli, plugin]) assert.equal(pkg.type, 'module');

  // Check public declarations from a strict ESM consumer, with no workspace paths or skipLibCheck.
  writeFileSync(
    join(cwd, 'consumer.ts'),
    `
    import ts from 'typescript';
    import { verify, type Report } from '@verifyscript/core';
    import { runCli } from 'verifyscript';
    import init from '@verifyscript/typescript-plugin';
    const report: Report = await verify(['discount.js']);
    const plugin: ts.server.PluginModule = init({ typescript: ts });
    await runCli(['--version']);
  `,
  );
  run(process.execPath, ['node_modules/typescript/bin/tsc', '--strict', '--module', 'nodenext', 'consumer.ts']);
  const version = run(process.execPath, ['consumer.js']);
  assert.equal(version.trim(), core.version);

  // The tsserver of the project must find the plugin by its name in tsconfig.json alone.
  writeFileSync(
    join(cwd, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: { target: 'es2022', types: [], plugins: [{ name: '@verifyscript/typescript-plugin' }] },
    }),
  );
  writeFileSync(join(cwd, 'id.ts'), '/** @ensures result > 0n */\nexport function id(x: bigint) {\n  return x;\n}\n');
  run(process.execPath, [fileURLToPath(new URL('check-editor.mjs', import.meta.url)), join(cwd, 'id.ts')]);
  console.log('Verified the four packed packages at version ' + core.version);
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
