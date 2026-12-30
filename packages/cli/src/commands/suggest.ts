import { relative } from 'node:path';
import { defineCommand } from 'yargs-file-commands';
import { suggestAnnotations, suggestContracts } from '@verifyscript/core';
import { codeFrame, model, projectOf, sourceOptions, verificationOptions } from '../cli-shared.js';

const at = (d: { file: string; line: number; column: number }) =>
  `${relative(process.cwd(), d.file) || '.'}:${d.line}:${d.column}`;

export const command = defineCommand({
  command: 'suggest [files..]',
  describe: 'Suggest a @requires for each function without a contract that can fail a built-in check',
  builder: (parser) =>
    sourceOptions(parser, 'JavaScript or TypeScript files or globs').options({
      ensures: {
        type: 'boolean',
        describe: 'Suggest and check postconditions for functions that compare and return two parameters',
      },
      loops: { type: 'boolean', describe: 'Show verified loop invariants and decreasing measures' },
      json: { type: 'boolean', describe: 'Print the suggestions as JSON' },
    } as const),
  async handler(args) {
    if (!args.files.length) throw new Error('Provide at least one source file');
    const { options } = verificationOptions(args);
    const { files, compilerOptions } = projectOf(args);
    const config = { ...options, onSummary: undefined, compilerOptions };
    if (args.ensures || args.loops) {
      const report = await suggestAnnotations(files, { ...config, ensures: args.ensures, loops: args.loops });
      if (args.json) return console.log(JSON.stringify(report, null, 2));
      for (const s of report.suggestions) {
        console.log(`${at(s)}  ${s.name}: ${s.status} (${s.domain})`);
        console.log('/** ' + s.clauses.join('\n * ') + ' */');
        if (s.counterexample) console.log('  ' + model({ ...s, message: s.status }));
        if (s.reason) console.log('  ' + s.reason);
      }
      for (const d of report.unsupported) console.error(`${at(d)}  Not checked: ${d.message}`);
      console.log(`${report.suggestions.length} suggestions, ${report.unsupported.length} not checked`);
      return;
    }
    const report = await suggestContracts(files, config);
    if (args.json) return console.log(JSON.stringify(report, null, 2));
    for (const s of report.suggestions) {
      console.log(`${at(s)}  ${s.name}: ${s.message}`);
      const frame = codeFrame(s);
      if (frame) console.log(frame);
      if (s.counterexample) console.log('  ' + model(s));
      if (s.hint) console.log('  ' + s.hint);
      console.log(s.requires ? '  Suggestion  @requires ' + s.requires : '  No simple precondition found');
      if (s.note) console.log('  ' + s.note);
    }
    for (const d of report.unsupported) console.error(`${at(d)}  Not checked: ${d.message}`);
    console.log(`${report.suggestions.length} suggestions, ${report.unsupported.length} not checked`);
  },
});
