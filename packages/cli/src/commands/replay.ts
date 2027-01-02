import { milliseconds } from '../quantities.js';
import { defineCommand } from 'yargs-file-commands';
import { verifyWithReplay } from '@verifyscript/core';
import { leftOut, nullChecks, printReport, projectOf, sourceOptions, verificationOptions } from '../cli-shared.js';

export const command = defineCommand({
  command: 'replay [files..]',
  describe: 'Check contracts and execute postcondition counterexamples in Node. Use only on trusted code',
  builder: (parser) =>
    sourceOptions(parser, 'Trusted JavaScript or TypeScript files or globs').options({
      isolated: { type: 'boolean', describe: 'Check only annotated JavaScript functions, also in CommonJS files' },
      json: { type: 'boolean', describe: 'Print verification diagnostics and replay observations as JSON' },
      timeout: {
        type: 'string',
        requiresArg: true,
        default: '5s',
        describe: 'Limit in seconds or ms per diagnostic including shrink attempts',
      },
    } as const),
  async handler(args) {
    if (!args.files.length) throw new Error('Provide at least one trusted source file');
    const { options, summaries } = verificationOptions(args);
    options.isolated = args.isolated;
    const project = projectOf(args, args.isolated ? '.js' : undefined);
    const { files, compilerOptions, skipped } = project;
    const report = await verifyWithReplay(
      files,
      { ...options, compilerOptions, otherFiles: skipped },
      milliseconds(args.timeout),
    );
    printReport({ ...report, summaries, ...leftOut(project), ...nullChecks(compilerOptions) }, args.json);
    if (!args.json)
      for (const replay of report.replays) {
        const d = report.diagnostics[replay.diagnostic]!;
        const detail =
          'actual' in replay ? '  result = ' + replay.actual : 'reason' in replay ? '  ' + replay.reason : '';
        console.error(`Replay ${d.file}:${d.line}:${d.column}  ${replay.status}${detail}`);
        if ('shrink' in replay && replay.shrink)
          console.error(`  Reduced  ${replay.shrink.reduced}  result = ${replay.shrink.actual}`);
      }
  },
});
