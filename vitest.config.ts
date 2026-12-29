import { configDefaults, defineConfig } from 'vitest/config';
export default defineConfig({
  test: {
    environment: 'node',
    exclude: [...configDefaults.exclude, 'build/three.js/**'],
    // The solver has limits of its own. This one is for a hang, and CI is a few times slower than a desktop.
    testTimeout: 60000,
    // Keep Vitest's defaults (#214): one worker fewer than the CPU count, so
    // test timeouts are not starved, and per-file isolation.
    // The verifier shares one Z3 context per module instance; reusing it
    // across files makes solver time depend on which files ran before.
    coverage: {
      provider: 'v8',
      thresholds: { statements: 99, branches: 98, functions: 99, lines: 99 },
      include: ['packages/{cli,core}/src/**/*.{js,ts}'],
      reporter: ['text', 'json', 'html', 'lcov'],
    },
  },
});
