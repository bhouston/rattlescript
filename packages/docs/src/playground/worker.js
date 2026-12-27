import ts from 'typescript';
import { verify } from '@rattlescript/core';
import { files, resolve } from './node.js';

ts.setSys({
  args: [],
  newLine: '\n',
  useCaseSensitiveFileNames: true,
  write() {},
  writeFile() {},
  createDirectory() {},
  exit() {},
  readFile: (path) => files.get(path),
  fileExists: (path) => files.has(path),
  directoryExists: (path) => [...files.keys()].some((file) => file.startsWith(path.replace(/\/?$/, '/'))),
  getDirectories: () => [],
  readDirectory: () => [],
  resolvePath: (path) => resolve(path),
  realpath: (path) => path,
  getCurrentDirectory: () => '/',
  getExecutingFilePath: () => '/typescript/typescript.js',
});

// Download and compile the solver, reporting progress.
async function download() {
  const response = await fetch(new URL('z3.bin', location.href));
  if (!response.ok) throw new Error('Could not download the solver (HTTP ' + response.status + ')');
  const total = Number(response.headers.get('content-length'));
  let loaded = 0;
  const progress = new TransformStream({
    transform(chunk, controller) {
      loaded += chunk.byteLength;
      postMessage({ type: 'progress', loaded, total });
      controller.enqueue(chunk);
    },
  });
  const wasm = response.body.pipeThrough(progress).pipeThrough(new DecompressionStream('gzip'));
  return WebAssembly.compileStreaming(new Response(wasm, { headers: { 'content-type': 'application/wasm' } }));
}

function install(module) {
  const script = new URL('z3.js', location.href).href;
  importScripts(script);
  const init = globalThis.initZ3;
  globalThis.initZ3 = (overrides) =>
    init({
      ...overrides,
      mainScriptUrlOrBlob: script,
      instantiateWasm(imports, done) {
        WebAssembly.instantiate(module, imports).then(
          (instance) => done(instance, module),
          (error) => postMessage({ type: 'error', message: String(error) }),
        );
        return {};
      },
    });
}

onmessage = async ({ data: { name, source, solver } }) => {
  const path = '/' + name;
  files.set(path, source);
  const summaries = [];
  try {
    const module = solver ?? (await download());
    install(module);
    // The page keeps the compiled module for the next worker.
    postMessage({ type: 'ready', solver: module });
    const started = performance.now();
    const report = await verify([path], { onSummary: (summary) => summaries.push(summary) });
    postMessage({ type: 'report', report, summaries, elapsedMs: performance.now() - started });
  } catch (error) {
    postMessage({ type: 'error', message: String(error) });
  }
};
