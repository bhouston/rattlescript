import { realpathSync, writeFileSync } from 'node:fs';
import { resolve, dirname, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { defineCommand } from 'yargs-file-commands';
import { exploreNumerics, numericTests } from '../explore-numerics.js';
export const command = defineCommand({
  command: 'explore-numerics <fixture>',
  describe:
    'Run the numeric properties of a fixture in Node on generated numbers. Executes the fixture, so use trusted code only',
  builder: (parser) =>
    parser
      .positional('fixture', {
        type: 'string',
        demandOption: true,
        describe: 'A JavaScript module that exports a properties array. It is imported and run',
      })
      .options({
        seed: { type: 'number', default: 114, describe: 'Seed of the number generator, a uint32' },
        budget: { type: 'number', default: 128, describe: 'Trials per property before shrinking' },
        'gen-tests': { type: 'string', requiresArg: true, describe: 'Write replayable failures to a new .mjs test' },
      } as const),
  async handler({ fixture, seed, budget, genTests }) {
    const file = resolve(fixture);
    const report = await exploreNumerics((await import(pathToFileURL(file).href)).properties, seed, budget);
    if (genTests !== undefined) {
      if (!genTests.endsWith('.mjs') || genTests.startsWith('-')) throw new Error('Expected a .mjs test path');
      const tests = numericTests(
        report,
        './' +
          relative(realpathSync(dirname(resolve(genTests))), realpathSync(file))
            .split(sep)
            .map(encodeURIComponent)
            .join('/'),
      );
      if (tests) writeFileSync(genTests, tests, { flag: 'wx' });
    }
    console.log(JSON.stringify(report, null, 2));
    if (report.results.some((r) => r.failures)) process.exitCode = 1;
  },
});
