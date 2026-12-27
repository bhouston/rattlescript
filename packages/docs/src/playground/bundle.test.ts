import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { runInThisContext } from 'node:vm';
import { beforeAll, expect, test } from 'vitest';
import { presets } from './presets.js';

// The bundled worker reads files through node.js and worker.js in this folder, not through Node.js.
// Only the browser functions are replaced here, and Z3 is loaded from its package.
const worker = globalThis as unknown as Record<string, unknown> & {
  onmessage(event: { data: { name: string; source: string; solver: unknown } }): Promise<void>;
};
let messages: { type: string; message?: string; report?: { verified: string[]; diagnostics: { message: string }[] } }[];

beforeAll(() => {
  const path = (name: string) => fileURLToPath(new URL(name, import.meta.url));
  execFileSync(process.execPath, [path('build.mjs')]);
  const initZ3 = createRequire(import.meta.url)('z3-solver/build/z3-built.js');
  Object.assign(worker, {
    onmessage: null,
    location: { href: 'http://localhost/playground/worker.js' },
    importScripts: () => (worker.initZ3 = () => initZ3()),
    postMessage: (message: (typeof messages)[number]) => messages.push(message),
  });
  // TypeScript uses Node.js for its files unless this is set.
  Object.assign(process, { browser: true });
  runInThisContext(readFileSync(path('../../static/playground/worker.js'), 'utf8'));
}, 60_000);

test.each(presets)('the browser bundle checks $name', async ({ language, source, expect: expected }) => {
  messages = [];
  await worker.onmessage({ data: { name: 'playground.' + language, source, solver: {} } });
  expect(messages.map((m) => m.message ?? m.type)).toEqual(['ready', 'report']);
  const { verified, diagnostics } = messages[1]!.report!;
  expect(verified).toEqual(expected.verified ?? []);
  expect(diagnostics.map((d) => d.message)).toEqual(expected.message ? [expected.message] : []);
});
