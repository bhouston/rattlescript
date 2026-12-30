import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
const source = fileURLToPath(new URL('packages/ir/src/', import.meta.url));
export default defineConfig({
  // Tests import core from source, so core has to import this package from source too.
  resolve: {
    alias: [
      { find: /^@verifyscript\/ir$/, replacement: source + 'index.ts' },
      { find: /^@verifyscript\/ir\/(.+)$/, replacement: source + '$1.ts' },
    ],
  },
  test: {
    environment: 'node',
    // The solver has limits of its own. This one is for a hang, and CI is a few times slower than a desktop.
    testTimeout: 180000,
    // Keep Vitest's defaults (#214): one worker fewer than the CPU count, so
    // test timeouts are not starved, and per-file isolation.
    // The verifier shares one Z3 context per module instance; reusing it
    // across files makes solver time depend on which files ran before.
    coverage: {
      provider: 'v8',
      thresholds: { statements: 99, branches: 98, functions: 99, lines: 99 },
      include: ['packages/{cli,core,ir}/src/**/*.{js,ts}'],
      reporter: ['text', 'json', 'json-summary', 'html', 'lcov'],
    },
  },
});
