import { declarationCoverage, discover } from '../coverage.js';
import { heapMiB } from '../quantities.js';
import { appendFileSync, statSync, writeFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { defineCommand } from 'yargs-file-commands';
import {
  leftOut,
  nullChecks,
  projectOf,
  sourceOptions,
  strengthCounts,
  verificationOptions,
  printReport,
} from '../cli-shared.js';
import { monitor, recovery } from '../recovery.js';
import { progress, stderrProgress } from '../progress.js';
import { watch } from '../watch.js';
import {
  type Report,
  type ReviewReport,
  createLoopProof,
  verifyWithLoopProof,
  verify,
  verifyWithAssumptions,
  verifyWithEvidence,
  verifyWithClauseCoverage,
  reviewContracts,
  verifyWithTests,
} from '@verifyscript/core';

export const command = defineCommand({
  command: 'check [files..]',
  aliases: ['$0'],
  describe:
    'Check the contracts in JavaScript, TypeScript and .vts files, and print an input for each one that can fail',
  builder: (parser) =>
    sourceOptions(
      parser,
      'JavaScript, TypeScript or .vts files, or globs such as "src/**/*.ts". Without files, check the project of the nearest tsconfig.json',
    ).options({
      discover: {
        type: 'boolean',
        conflicts: ['all', 'require-postconditions'],
        describe: 'Select files with contracts as verification targets, keeping the others for dependency analysis',
      },
      coverage: {
        type: 'boolean',
        conflicts: ['watch', 'init-proof', 'proof', 'gen-tests', 'clause-coverage', 'require-clause-coverage'],
        describe: 'Report declaration coverage and write coverage/verifyscript/index.html and coverage.json',
      },
      group: { type: 'string', requiresArg: true, describe: 'Run one named check from the root configuration' },
      'heap-size': {
        type: 'string',
        requiresArg: true,
        describe: 'Heap per process, e.g. 1.5gb or 512m (default 1g, bare numbers are bytes)',
      },
      modular: { type: 'boolean', describe: 'Load independent modules in smaller batches where possible' },
      workers: {
        type: 'number',
        requiresArg: true,
        describe: 'Maximum solver processes for independent module groups (default 1)',
      },
      'require-core': {
        type: 'boolean',
        conflicts: ['init-proof', 'watch'],
        describe: 'Fail if a proof needs extra assumptions or a declaration is trusted',
      },
      'init-proof': {
        type: 'string',
        requiresArg: true,
        conflicts: [
          'proof',
          'watch',
          'review',
          'review-changes',
          'gen-tests',
          'evidence',
          'assumptions',
          'isolated',
          'format',
        ],
        describe: 'Write a new JSON template for loop annotations in one TypeScript file',
      },
      proof: {
        type: 'string',
        requiresArg: true,
        conflicts: ['watch', 'review', 'review-changes', 'gen-tests', 'evidence', 'assumptions', 'isolated'],
        describe: 'Check loop annotations from a separate JSON file together with one TypeScript file',
      },
      'assume-stable-globals': {
        type: 'boolean',
        describe: 'Assume other modules cannot replace built-ins through their parameters',
      },
      'assume-no-external-aliasing': {
        type: 'boolean',
        describe: 'Assume parameters in unrelated modules do not alias checked instances',
      },
      'strict-stores': {
        type: 'boolean',
        describe: 'Experimentally reject field proofs when the checker cannot account for writes to the field',
      },
      'closed-collection-imports': {
        type: 'boolean',
        conflicts: 'isolated',
        describe: 'Assume all consumers of exported readonly sets and maps use static imports in this project',
      },
      'inverse-trig-implementation': {
        type: 'string',
        requiresArg: true,
        describe: 'Trust the named runtime to approximate first-quadrant sin, cos and their inverses within 2^-40',
      },
      'closed-regex-imports': {
        type: 'boolean',
        conflicts: 'isolated',
        describe: 'Assume all consumers of exported regular expressions use static imports in this project',
      },
      'closed-helper-imports': {
        type: 'boolean',
        conflicts: 'isolated',
        describe: 'Assume all consumers of exported default helper objects use static imports in this project',
      },
      isolated: { type: 'boolean', describe: 'Check only annotated JavaScript functions and instance methods' },
      'contracts-only': {
        type: 'boolean',
        conflicts: ['all', 'isolated', 'require-postconditions'],
        describe: 'Check contracts and their proof dependencies even when selecting files or globs',
      },
      all: {
        type: 'boolean',
        describe:
          'Without files, also check the functions without a contract that no function with one uses. --require-postconditions implies it',
      },
      'warn-number-types': {
        type: 'boolean',
        describe: 'Also list each number in code with a contract that has no numeric type, such as int or float64',
      },
      'study-metrics': {
        type: 'boolean',
        implies: 'json',
        conflicts: [
          'trace-solver',
          'watch',
          'clause-coverage',
          'review',
          'review-changes',
          'assumptions',
          'evidence',
          'proof',
          'init-proof',
          'gen-tests',
        ],
        describe: 'Include solver work, selected method calls and process measurements in a JSON check',
      },
      'trace-solver': { type: 'boolean', describe: 'Write solver attempts as JSON lines on stderr' },
      json: { type: 'boolean', describe: 'Print the report as JSON' },
      'clause-coverage': {
        type: 'boolean',
        conflicts: ['proof', 'init-proof', 'watch', 'evidence', 'assumptions', 'review', 'review-changes', 'gen-tests'],
        describe: 'Show outcomes for individual source clauses, even if no goal was checked',
      },
      'require-clause-coverage': {
        type: 'boolean',
        conflicts: ['proof', 'init-proof', 'watch', 'evidence', 'assumptions', 'review', 'review-changes', 'gen-tests'],
        describe: 'Show clause coverage and fail if any non-trusted proof clause lacks a proved path',
      },
      evidence: {
        type: 'boolean',
        conflicts: ['assumptions', 'review', 'review-changes', 'gen-tests'],
        describe: 'Include per-goal results and proof inputs in JSON',
      },
      assumptions: {
        type: 'boolean',
        conflicts: ['review', 'review-changes', 'gen-tests'],
        describe: 'Include proof inputs and trusted declarations in JSON',
      },
      review: {
        type: 'boolean',
        conflicts: 'gen-tests',
        describe: 'Report whether each verified contract determines the result, and try alternative return values',
      },
      'review-changes': {
        type: 'boolean',
        conflicts: 'gen-tests',
        describe: 'With the results of --review, also try small changes of each body whose contract is not exact',
      },
      'require-strength': {
        type: 'boolean',
        conflicts: [
          'proof',
          'init-proof',
          'watch',
          'evidence',
          'assumptions',
          'study-metrics',
          'clause-coverage',
          'require-clause-coverage',
          'gen-tests',
        ],
        describe: 'Review contracts and fail if one is loose or repeats its body',
      },
      'allow-weak': {
        type: 'string',
        array: true,
        nargs: 1,
        requiresArg: true,
        implies: 'require-strength',
        describe: 'Accept a loose or repeated contract in --require-strength by file#name. Repeat for each exception',
      },
      'gen-tests': {
        type: 'string',
        requiresArg: true,
        describe: 'Save concrete postcondition failures to a new .mjs Node test file',
      },
      progress: {
        type: 'boolean',
        conflicts: ['watch', 'init-proof', 'trace-solver'],
        describe: 'Log proof and contract review progress on stderr, including with --json',
      },
      reporter: {
        choices: ['default', 'plain'],
        requiresArg: true,
        describe: 'Stream check results with a live terminal status or plain lines for logs',
      },
      format: {
        choices: ['github'],
        requiresArg: true,
        conflicts: ['json', 'evidence', 'assumptions'],
        describe: 'Also print each diagnostic as a GitHub Actions annotation',
      },
      watch: {
        type: 'boolean',
        conflicts: ['json', 'evidence', 'assumptions', 'review', 'review-changes', 'gen-tests', 'format'],
        describe: 'Check again whenever an input or a file it imports changes',
      },
    } as const),
  async handler(args) {
    const heapSize = args.heapSize;
    if (heapSize !== undefined) {
      const limitMiB = heapMiB(heapSize);
      if (!recovery.startup) throw new Error('Setting heap-size requires the vsc executable');
      // V8 reads the limit at startup. Hand off the resolved config before loading any project files.
      if (!recovery.startup.fixedHeap && limitMiB !== 1024) {
        recovery.send!({ limitMiB, settings: recovery.startup.settings! });
        return;
      }
    }
    const allowed = new Set(
      (args.allowWeak ?? []).map((entry) => {
        const split = entry.lastIndexOf('#');
        if (split < 1 || split === entry.length - 1) throw new Error('Expected file#name after --allow-weak');
        return resolve(entry.slice(0, split)) + entry.slice(split);
      }),
    );
    const { options, summaries } = verificationOptions(args);
    if (
      args.workers !== undefined &&
      (!Number.isSafeInteger(args.workers) || args.workers < 1 || args.workers > 2147483647)
    )
      throw new Error('Expected workers to be a positive integer from 1 to 2147483647');
    options.modular = args.modular;
    const moduleBatches: number[] = [];
    if (args.modular) options.onModuleBatch = (batch) => moduleBatches.push(batch.length);
    options.workers = args.workers;
    options.proofLevels = true;
    options.isolated = args.isolated;
    options.assumeStableGlobals = args.assumeStableGlobals;
    options.assumeNoExternalAliasing = args.assumeNoExternalAliasing;
    options.strictStores = args.strictStores;
    options.closedRegexImports = args.closedRegexImports;
    options.closedCollectionImports = args.closedCollectionImports;
    options.closedHelperImports = args.closedHelperImports;
    options.inverseTrigImplementation = args.inverseTrigImplementation;
    // A strict policy about contracts is a policy about the functions without one.
    options.contractsOnly =
      (!args.files.length || !!args.contractsOnly || !!args.discover) &&
      !args.all &&
      !args.isolated &&
      !args.requirePostconditions;
    options.warnNumberTypes = args.warnNumberTypes;
    if (args.traceSolver)
      options.onQuery = (timing) => console.error(JSON.stringify({ argv: process.argv.slice(2), ...timing }));
    const { genTests } = args;
    const json = recovery.startup?.group || args.json;
    const load = () => {
      const only = args.isolated ? '.js' : undefined;
      if (!args.discover || !args.files.length) return projectOf(args, only);
      const files = args.files.map((file) =>
        statSync(file, { throwIfNoEntry: false })?.isDirectory() ? file + '/**/*' : file,
      );
      return discover(projectOf({ ...args, files }, only));
    };
    const github = args.format === 'github';
    let checked = 0;
    const minimum = github ? process.env.RTS_MINIMUM_COVERAGE : undefined;
    if (minimum !== undefined) {
      if (!/^\d+(?:\.\d+)?$/.test(minimum) || Number(minimum) > 100)
        throw new Error('minimum-coverage must be a percentage from 0 to 100');
      options.onChecked = (count) => {
        checked += count;
      };
    }
    if (args.watch) {
      // Ctrl-C reports the last run, so a watch that ends on a failure does not look like a pass.
      process.once('SIGINT', () => process.exit());
      await watch(load, options, summaries);
    }
    const log = args.progress ? stderrProgress() : undefined;
    if (log) options.onProgress = log.check;
    using display = !(
      args.progress ||
      json ||
      github ||
      args.traceSolver ||
      args.evidence ||
      args.assumptions ||
      args.review ||
      args.reviewChanges ||
      args.requireStrength ||
      genTests ||
      args.clauseCoverage ||
      args.requireClauseCoverage ||
      args.initProof !== undefined ||
      args.proof !== undefined
    )
      ? progress(args.reporter === 'plain')
      : undefined;
    const project = load();
    if (args.initProof === undefined) monitor(options, !!(json || args.assumptions || args.evidence));
    const { files, compilerOptions, skipped } = project;
    Object.assign(options, { compilerOptions, otherFiles: skipped });
    const rest = {
      ...(args.modular && { moduleBatches }),
      requireCore: args.requireCore,
      summaries,
      ...leftOut(project),
      ...nullChecks(compilerOptions),
    };
    if (args.initProof !== undefined || args.proof !== undefined) {
      if (args.files.length !== 1 || files.length !== 1)
        throw new Error('Provide one TypeScript file for the loop proof');
      const proof = args.initProof ?? args.proof!;
      if (!proof.endsWith('.json') || proof.startsWith('-')) throw new Error('Expected a .json loop proof path');
      if (args.initProof !== undefined) {
        const template = await createLoopProof(files[0]!, proof);
        writeFileSync(proof, JSON.stringify(template, null, 2) + '\n', { flag: 'wx' });
        console.log(json ? JSON.stringify(template) : 'Wrote ' + proof);
        return;
      }
      const report = await verifyWithLoopProof(files[0]!, proof, options);
      printReport({ ...report, ...rest }, json, github, options.warnNumberTypes);
      if (minimum !== undefined) reportCoverage(report, checked, Number(minimum));
      return;
    }
    if (genTests !== undefined) {
      if (!genTests.endsWith('.mjs') || genTests.startsWith('-')) throw new Error('Expected a .mjs test path');
      const { tests, ...report } = await verifyWithTests(files, genTests, options);
      if (typeof tests === 'string') writeFileSync(genTests, tests, { flag: 'wx' });
      if (!json) console.error(tests ? 'Wrote ' + genTests : 'No replayable postcondition failures');
      printReport({ ...report, ...rest }, json, github, options.warnNumberTypes);
      if (minimum !== undefined) reportCoverage(report, checked, Number(minimum));
      return;
    }
    if (args.clauseCoverage || args.requireClauseCoverage) {
      const report = await verifyWithClauseCoverage(files, options);
      const required = report.clauses.filter((clause) => !['assumed', 'trusted'].includes(clause.status));
      const missing = required.filter((clause) => clause.status !== 'proved');
      printReport({ ...report, ...rest }, json, github, options.warnNumberTypes);
      if (!json) {
        for (const item of report.clauses)
          console.log(
            `  ${item.file}:${item.line}:${item.column} ${item.name} ${item.kind} ${item.clause ?? ''} — ${item.status}${item.reason ? ' (' + item.reason + ')' : ''}`,
          );
        console.log(`${required.length - missing.length}/${required.length} proof clauses proved`);
      }
      if (args.requireClauseCoverage && missing.length) process.exitCode = 1;
      if (minimum !== undefined) reportCoverage(report, checked, Number(minimum));
      return;
    }
    const run = args.evidence
      ? verifyWithEvidence
      : args.assumptions
        ? verifyWithAssumptions
        : args.review || args.reviewChanges || args.requireStrength
          ? (paths: string[], config: typeof options) =>
              reviewContracts(paths, config, {
                changes: args.reviewChanges,
                onProgress: log?.review,
              })
          : verify;
    if (args.studyMetrics) {
      const sites = new Map<string, Parameters<NonNullable<typeof options.onCheckedFrame>>[0]>();
      const events: Parameters<NonNullable<typeof options.onStudy>>[0][] = [];
      options.onStudy = (event) => events.push(event);
      let retries = 0;
      const reset = options.onFrameRetry;
      options.onFrameRetry = () => {
        reset?.();
        retries++;
      };
      let attempts = 0;
      let resources = 0;
      options.onQuery = (q) => {
        attempts++;
        resources += q.resources;
      };
      options.onCheckedFrame = (site) => sites.set(JSON.stringify(site), site);
      const start = performance.now();
      const report = await run(files, options);
      const metrics = {
        retries,
        attempts,
        resources,
        sites: [...sites.values()],
        events,
        elapsedMs: performance.now() - start,
        heapLimitBytes: process.getBuiltinModule('node:v8').getHeapStatistics().heap_size_limit,
        peakRSSKiB: process.resourceUsage().maxRSS,
      };
      const measured = {
        ...report,
        ...rest,
        metrics,
        ...(args.coverage && { coverage: declarationCoverage(project, summaries, report) }),
      };
      printReport(measured, true);
      return;
    }
    if (display) {
      options.onProgress = (event) => {
        if (event.status === 'verified') summaries.push(event.summary);
        display.update(event);
      };
      delete options.onSummary;
    }
    const report: Report & Partial<ReviewReport> = await run(files, options);
    display?.clear();
    if (args.requireStrength && report.strength) {
      for (const { file, name, status, restated } of report.strength) {
        if ((status !== 'loose' && !restated) || allowed.has(resolve(file) + '#' + name)) continue;
        console.error(
          `${relative(process.cwd(), file)}#${name} ${status === 'loose' ? 'has a loose contract' : 'repeats the body'}`,
        );
        process.exitCode = 1;
      }
    }
    printReport(
      { ...report, ...rest, ...(args.coverage && { coverage: declarationCoverage(project, summaries, report) }) },
      args.evidence || args.assumptions || json,
      github,
      options.warnNumberTypes,
      display,
    );
    if (minimum !== undefined) reportCoverage(report, checked, Number(minimum));
  },
});

function reportCoverage(report: Report & Partial<ReviewReport>, checked: number, minimum: number) {
  const verified = report.verified.length;
  const trusted = report.trusted?.length ?? 0;
  const skipped = (report.unchecked ?? 0) + (report.withoutContract ?? 0);
  const total = checked + trusted + skipped;
  const percent = total ? (100 * verified) / total : 0;
  const coverage = total ? Math.floor((10000 * verified) / total) / 100 : 0;
  const summary = `${verified} verified, ${trusted} trusted, ${checked} checked, ${skipped} skipped. Verified coverage ${coverage}% (minimum ${minimum}%).`;
  const conditional = report.proofLevels?.filter((p) => p.level === 'conditional').length ?? 0;
  const core = verified - conditional;
  const share = (n: number) => (total ? Math.floor((10000 * n) / total) / 100 : 0);
  const split =
    core +
    ' core (' +
    share(core) +
    '%), ' +
    conditional +
    ' verified under assumptions (' +
    share(conditional) +
    '%).';
  console.log(summary, split);
  const strength = report.strength && strengthCounts(report.strength);
  const { GITHUB_OUTPUT, GITHUB_STEP_SUMMARY } = process.env;
  if (GITHUB_OUTPUT)
    appendFileSync(
      GITHUB_OUTPUT,
      `core=${core}\nconditional=${conditional}\ncore-coverage=${share(core)}\nconditional-coverage=${share(conditional)}\n` +
        `verified=${verified}\ntrusted=${trusted}\nchecked=${checked}\ncoverage=${coverage}\n` +
        (strength
          ? `independent=${strength.independent}\nindependent-share=${strength.share}\n` +
            Object.entries(strength.counts)
              .map(([status, n]) => `${status}=${n}\n`)
              .join('')
          : ''),
    );
  if (GITHUB_STEP_SUMMARY)
    appendFileSync(
      GITHUB_STEP_SUMMARY,
      `## VerifyScript\n\n${summary} ${split}\n${strength ? `\n${strength.text}\n` : ''}`,
    );
  if (percent < minimum) {
    console.error(`::error::Verified coverage ${coverage}% is below the required ${minimum}%`);
    process.exitCode = 1;
  }
}
