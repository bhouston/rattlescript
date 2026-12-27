import { writeFileSync } from 'node:fs';
import { defineCommand } from 'yargs-file-commands';
import { nullChecks, projectOf, sourceOptions, verificationOptions, printReport } from '../cli-shared.js';
import { watch } from '../watch.js';
import {
  verify,
  verifyWithAssumptions,
  verifyWithEvidence,
  reviewContracts,
  verifyWithTests,
} from '@rattlescript/core';

export const command = defineCommand({
  command: 'check [files..]',
  describe: 'Verify JavaScript, TypeScript and RattleScript contracts',
  builder: (parser) =>
    sourceOptions(
      parser,
      'JavaScript, TypeScript or .rts files. Without files, check the project of the nearest tsconfig.json',
    ).options({
      isolated: { type: 'boolean', describe: 'Check only annotated JavaScript functions and instance methods' },
      all: {
        type: 'boolean',
        describe:
          'Without files, also check the functions without a contract that no function with one uses. --require-postconditions implies it',
      },
      'warn-number-types': {
        type: 'boolean',
        describe: 'Also list each number in code with a contract that has no numeric type, such as int or float64',
      },
      'trace-solver': { type: 'boolean', describe: 'Write solver attempts as JSON lines on stderr' },
      json: { type: 'boolean', describe: 'Print the report as JSON' },
      evidence: {
        type: 'boolean',
        conflicts: ['assumptions', 'review', 'gen-tests'],
        describe: 'Include per-goal results and proof inputs in JSON',
      },
      assumptions: {
        type: 'boolean',
        conflicts: ['review', 'gen-tests'],
        describe: 'Include proof inputs and trusted declarations in JSON',
      },
      review: {
        type: 'boolean',
        conflicts: 'gen-tests',
        describe: 'Check alternative return values against verified contracts',
      },
      'gen-tests': {
        type: 'string',
        requiresArg: true,
        describe: 'Save concrete postcondition failures to a new .mjs Node test file',
      },
      format: {
        choices: ['github'],
        requiresArg: true,
        conflicts: ['json', 'evidence', 'assumptions'],
        describe: 'Also print each diagnostic as a GitHub Actions annotation',
      },
      watch: {
        type: 'boolean',
        conflicts: ['json', 'evidence', 'assumptions', 'review', 'gen-tests', 'format'],
        describe: 'Check again whenever an input or a file it imports changes',
      },
    } as const),
  async handler(args) {
    const { options, summaries } = verificationOptions(args);
    options.isolated = args.isolated;
    // A strict policy about contracts is a policy about the functions without one.
    options.contractsOnly = !args.files.length && !args.all && !args.isolated && !args.requirePostconditions;
    options.warnNumberTypes = args.warnNumberTypes;
    if (args.traceSolver)
      options.onQuery = (timing) => console.error(JSON.stringify({ argv: process.argv.slice(2), ...timing }));
    const { genTests, json } = args;
    const load = () => projectOf(args, args.isolated ? '.js' : undefined);
    const github = args.format === 'github';
    if (args.watch) {
      // Ctrl-C reports the last run, so a watch that ends on a failure does not look like a pass.
      process.once('SIGINT', () => process.exit());
      await watch(load, options, summaries);
    }
    const { files, compilerOptions, skipped } = load();
    Object.assign(options, { compilerOptions, otherFiles: skipped });
    const skippedFiles = skipped.length ? skipped : undefined;
    if (genTests !== undefined) {
      if (!genTests.endsWith('.mjs') || genTests.startsWith('-')) throw new Error('Expected a .mjs test path');
      const { tests, ...report } = await verifyWithTests(files, genTests, options);
      if (typeof tests === 'string') writeFileSync(genTests, tests, { flag: 'wx' });
      if (!json) console.error(tests ? 'Wrote ' + genTests : 'No replayable postcondition failures');
      printReport({ ...report, summaries, skippedFiles, ...nullChecks(compilerOptions) }, json, github);
      return;
    }
    const run = args.evidence
      ? verifyWithEvidence
      : args.assumptions
        ? verifyWithAssumptions
        : args.review
          ? reviewContracts
          : verify;
    printReport(
      { ...(await run(files, options)), summaries, skippedFiles, ...nullChecks(compilerOptions) },
      args.evidence || args.assumptions || json,
      github,
    );
  },
});
