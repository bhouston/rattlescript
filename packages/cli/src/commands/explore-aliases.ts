import { realpathSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { defineCommand } from 'yargs-file-commands';
import { exploreAliases, aliasTests } from '../explore-aliases.js';

export const command = defineCommand({
  command: 'explore-aliases <fixture>',
  describe:
    'Run a fixture in Node with each pair of its objects made the same object. Executes the fixture, so use trusted code only',
  builder: (parser) =>
    parser
      .positional('fixture', {
        type: 'string',
        demandOption: true,
        describe:
          'A JavaScript module that exports create, snapshot, invoke and check, and optionally requires. It is imported and run',
      })
      .options({
        budget: { type: 'number', default: 64, describe: 'Maximum configurations including fresh and rejected inputs' },
        'gen-tests': { type: 'string', requiresArg: true, describe: 'Write concrete failures to a new .mjs Node test' },
      } as const),
  async handler({ fixture, budget, genTests }) {
    const file = resolve(fixture);
    const report = exploreAliases(await import(pathToFileURL(file).href), budget);
    if (genTests !== undefined) {
      if (!genTests.endsWith('.mjs') || genTests.startsWith('-')) throw new Error('Expected a .mjs test path');
      const specifier =
        './' +
        relative(realpathSync(dirname(resolve(genTests))), realpathSync(file))
          .split(sep)
          .map(encodeURIComponent)
          .join('/');
      const tests = aliasTests(report, specifier);
      if (tests) writeFileSync(genTests, tests, { flag: 'wx' });
    }
    console.log(JSON.stringify(report, null, 2));
    if (report.cases.some((c) => !c.passed)) process.exitCode = 1;
  },
});
