// Bundle the verifier for the browser into static/playground/. Docusaurus
// serves that directory as is, so nothing here enters the site's own bundle.
import { copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { build } from 'esbuild';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, '../../static/playground');
const require = createRequire(import.meta.url);
const z3 = dirname(require.resolve('z3-solver'));
const typescript = dirname(require.resolve('typescript'));
const core = join(here, '../../../core');

// Everything the verifier reads from disk, at the paths the shims resolve.
const files = {};
(function lib(name) {
  const path = '/typescript/' + name;
  if (files[path] !== undefined) return;
  files[path] = readFileSync(join(typescript, name), 'utf8');
  for (const [, reference] of files[path].matchAll(/<reference lib="(.+?)"/g)) lib(`lib.${reference}.d.ts`);
})('lib.es2022.d.ts');
for (const pack of ['es', 'dom', 'node'])
  for (const file of readdirSync(join(core, 'contracts', pack)))
    if (file.endsWith('.d.ts'))
      files[`/core/contracts/${pack}/${file}`] = readFileSync(join(core, 'contracts', pack, file), 'utf8');
files['/core/dist/annotations.d.ts'] = readFileSync(join(core, 'dist/annotations.d.ts'), 'utf8');
files['/core/dist/verified-runtime.d.ts'] = readFileSync(join(core, 'dist/verified-runtime.d.ts'), 'utf8');

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const node = join(here, 'node.js');
await build({
  entryPoints: [join(here, 'worker.js')],
  outfile: join(out, 'worker.js'),
  bundle: true,
  minify: true,
  legalComments: 'none',
  platform: 'browser',
  target: 'es2022',
  alias: { 'node:fs': node, 'node:module': node, 'node:path': node, 'node:url': node, 'node:util': node },
  define: { global: 'globalThis', 'import.meta.url': '"file:///core/dist/index.js"', FILES: JSON.stringify(files) },
  logLevel: 'warning',
});
// The Emscripten loader also runs as the script of every solver thread.
await build({
  entryPoints: [join(z3, 'z3-built.js')],
  outfile: join(out, 'z3.js'),
  minify: true,
  target: 'es2022',
  logLevel: 'warning',
});
// Compressed here because a static host may not compress a file this large.
// The .bin name stops servers from adding a Content-Encoding header.
writeFileSync(join(out, 'z3.bin'), gzipSync(readFileSync(join(z3, 'z3-built.wasm')), { level: 9 }));
copyFileSync(join(here, 'sw.js'), join(out, 'sw.js'));
// The bundles include TypeScript and Z3.
writeFileSync(
  join(out, 'licenses.txt'),
  ['LICENSE.txt', 'ThirdPartyNoticeText.txt']
    .map((name) => join(typescript, '..', name))
    .concat(join(z3, '..', 'LICENSE.txt'))
    .map((path) => readFileSync(path, 'utf8'))
    .join('\n\n'),
);
