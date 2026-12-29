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
  const tarballs = ['core', 'cli', 'typescript-plugin'].map((name) => {
    const folder = resolve('packages', name);
    run('pnpm', ['--dir', folder, 'pack', '--pack-destination', cwd]);
    const { name: packageName, version } = JSON.parse(readFileSync(join(folder, 'package.json')));
    return join(cwd, packageName.replace(/^@/, '').replace('/', '-') + '-' + version + '.tgz');
  });
  // Install outside the workspace so missing files and undeclared dependencies surface.
  const install = (tarball) => run('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund', tarball]);
  install(tarballs[0]);
  // The Node contracts need @types/node. Copy it, since npm deletes through a link.
  cpSync('node_modules/@types/node', join(cwd, 'node_modules/@types/node'), { recursive: true, dereference: true });
  const core = manifest('core');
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
  copyFileSync('examples/platform/buffer.rts', join(cwd, 'buffer.rts'));
  run(process.execPath, [
    '--input-type=module',
    '-e',
    `
    import assert from 'node:assert/strict';
    import { verify, compile } from '@verifyscript/core';
    const report = await verify(['discount.js']);
    assert.deepEqual(report.verified, ['discount']);
    const result = await compile(['buffer.rts'], { compilerOptions: { types: ['node'] } });
    assert.deepEqual(result.diagnostics, []);
    assert.equal(result.outputs.length, 1);
  `,
  ]);
  install(tarballs[1]);
  const cli = manifest('cli');
  assert.equal(cli.version, core.version);
  assert.equal(cli.dependencies['@verifyscript/core'], core.version);
  const bin = join(cwd, 'node_modules/.bin/verifyscript');
  assert.equal(run(bin, ['--version']).trim(), core.version);
  assert.deepEqual(JSON.parse(run(bin, ['check', '--json', 'discount.js'])).verified, ['discount']);
  assert.ok(JSON.parse(run(bin, ['__opencli'])).commands['verifyscript build']);
  install(tarballs[2]);
  const plugin = manifest('typescript-plugin');
  assert.equal(plugin.version, core.version);
  assert.equal(plugin.dependencies['@verifyscript/core'], core.version);
  for (const pkg of [core, cli, plugin]) assert.equal(pkg.type, 'module');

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
  console.log('Verified the three packed packages at version ' + core.version);
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
