import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { defineCommand } from 'yargs-file-commands';
import { leftOut, nullChecks, projectOf, sourceOptions, verificationOptions, printReport } from '../cli-shared.js';
import { compile } from '@rattlescript/core';

export const command = defineCommand({
  command: 'build [files..]',
  describe: 'Check .rts modules, then write JavaScript and TypeScript declarations if every check passes',
  builder: (parser) =>
    sourceOptions(
      parser,
      '.rts files, or also .ts and .js files with --checked-exports. Without files, build the .rts files of the nearest tsconfig.json',
    ).options({
      'checked-exports': { type: 'boolean', describe: 'Generate runtime checks for exported functions' },
      outDir: { type: 'string', requiresArg: true, default: 'build', describe: 'Write .js and .d.ts files here' },
    } as const),
  async handler(args) {
    const { outDir, checkedExports } = args;
    if (!outDir || outDir.startsWith('--')) throw new Error('Expected an output directory');
    const { options, summaries } = verificationOptions(args);
    const project = projectOf(args, '.rts');
    const { files, compilerOptions, skipped } = project;
    const report = await compile(files, { ...options, compilerOptions, otherFiles: skipped, checkedExports });
    if (report.outputs.length) {
      // Compare the files and not their paths, which can differ in case or go through a link.
      const id = (path: string) => {
        const file = statSync(path, { throwIfNoEntry: false });
        return file && `${file.dev}:${file.ino}`;
      };
      const sources = new Set(report.outputs.map(({ source }) => id(source)));
      const replaced = report.outputs.find(({ name }) => {
        const existing = id(join(outDir, name + '.js'));
        return existing && sources.has(existing);
      });
      if (replaced) throw new Error(`${replaced.name}.js would replace a source file. Choose another --outDir`);
      for (const output of report.outputs) {
        for (const scan of output.arrayScans ?? []) console.log('Checked export scans ' + scan);
        const base = join(outDir, output.name);
        mkdirSync(dirname(base), { recursive: true });
        // Only the types of a module without code are used.
        if (output.javascript) writeFileSync(base + '.js', output.javascript);
        writeFileSync(base + '.d.ts', output.declarations);
        console.log(`Wrote ${output.javascript ? `${base}.js and ` : ''}${base}.d.ts`);
      }
    }
    printReport({ ...report, summaries, ...leftOut(project), ...nullChecks(compilerOptions) });
  },
});
