import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: {
    environment: 'node',
    // The solver has limits of its own. This one is for a hang, and CI is a few times slower than a desktop.
    // Solver steps limit the cost of a proof. This only stops a test that hangs, also on a slow runner.
    testTimeout: 180000,
    // Keep Vitest's defaults (#214): one worker fewer than the CPU count, so
    // test timeouts are not starved, and per-file isolation.
    // The verifier shares one Z3 context per module instance; reusing it
    // across files makes solver time depend on which files ran before.
    coverage: {
      provider: 'v8',
      thresholds: { statements: 99, branches: 98, functions: 99, lines: 99 },
      include: ['packages/{cli,core}/src/**/*.{js,ts}'],
      reporter: ['text', 'json', 'json-summary', 'html', 'lcov'],
    },
  },
});
