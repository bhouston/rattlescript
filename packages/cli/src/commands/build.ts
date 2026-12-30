import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { defineCommand } from 'yargs-file-commands';
import { leftOut, nullChecks, projectOf, sourceOptions, verificationOptions, printReport } from '../cli-shared.js';
import { compile } from '@verifyscript/core';

function testFile(outputs: Awaited<ReturnType<typeof compile>>['outputs'], outDir: string, path: string) {
  const tests = outputs.flatMap(({ name, trustedTests }, i) => {
    if (!trustedTests?.length) return [];
    const module = relative(dirname(path), join(outDir, name + '.js'))
      .split(sep)
      .map(encodeURIComponent)
      .join('/');
    return [
      `import * as source${i} from ${JSON.stringify('./' + module)};`,
      ...trustedTests.map(
        ({ name: exposed, guard, samples, fresh }) =>
          `exercise(${JSON.stringify(name + '.' + exposed)}, source${i}[${JSON.stringify(exposed)}], ${guard}, [
    ${samples.map((values) => `[${values.map((v) => '() => (' + v + ')').join(', ')}]`).join(',\n    ')}
  ], ${!!fresh});`,
      ),
    ];
  });
  if (!tests.length) return;
  return `import { test } from 'node:test';
import { inspect } from 'node:util';

// Try each edge on its own and in pairs or larger combinations.
function exercise(name, fn, check, domains, fresh) {
  test(name, t => {
    const tried = new Set();
    let calls = 0;
    function run(indices) {
      const key = indices.join(',');
      if (tried.has(key)) return;
      tried.add(key);
      const args = domains.map((values, i) => values[indices[i]]());
      try { check(...args); }
      catch (error) {
        if (error instanceof TypeError) return;
        throw error;
      }
      calls++;
      try {
        if (!fresh) {
          fn(...args);
          return;
        }
        const returned = new Set();
        const inputs = args.map(arg => typeof arg !== 'function' ? arg : (...values) => {
          const value = arg(...values);
          returned.add(value);
          return value;
        });
        const first = fn(...inputs);
        const second = fn(...inputs);
        for (const result of [first, second]) {
          Date.prototype.getTime.call(result);
          if (args.includes(result)) throw new Error('@fresh returned an argument');
          if (returned.has(result)) throw new Error('@fresh returned a callback result');
        }
        if (first === second) throw new Error('@fresh reused the same result');
      }
      catch (error) {
        t.diagnostic(name + ' with ' + inspect(args));
        throw error;
      }
    }
    for (let i = 0; i < Math.max(1, ...domains.map(d => d.length)); i++)
      run(domains.map(d => i % d.length));
    for (let i = 0; i < Math.min(256, domains.reduce((n, d) => n * d.length, 1)); i++) {
      let n = i;
      run(domains.map(d => {
        const index = n % d.length;
        n = Math.floor(n / d.length);
        return index;
      }));
    }
    if (!calls) t.skip('No sample satisfies the entry checks');
  });
}

${tests.join('\n')}
`;
}

export const command = defineCommand({
  command: 'build [files..]',
  describe: 'Check .vts modules, then write JavaScript and TypeScript declarations if every check passes',
  builder: (parser) =>
    sourceOptions(
      parser,
      '.vts files or globs, or also .ts and .js files with --checked-exports. Without files, build the .vts files of the nearest tsconfig.json',
    ).options({
      'gen-tests': {
        type: 'string',
        requiresArg: true,
        describe: 'Write a new .mjs Node test for trusted exports (requires --checked-exports)',
      },
      'checked-exports': { type: 'boolean', describe: 'Generate runtime checks for exported functions' },
      outDir: { type: 'string', requiresArg: true, default: 'build', describe: 'Write .js and .d.ts files here' },
    } as const),
  async handler(args) {
    const { outDir, checkedExports, genTests } = args;
    if (genTests !== undefined) {
      if (!checkedExports) throw new Error('--gen-tests requires --checked-exports');
      if (!genTests.endsWith('.mjs') || genTests.startsWith('-')) throw new Error('Expected a .mjs test path');
    }
    if (!outDir || outDir.startsWith('--')) throw new Error('Expected an output directory');
    const { options, summaries } = verificationOptions(args);
    const project = projectOf(args, '.vts');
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
      if (genTests) {
        const tests = testFile(report.outputs, outDir, genTests);
        if (tests) {
          mkdirSync(dirname(genTests), { recursive: true });
          writeFileSync(genTests, tests, { flag: 'wx' });
          console.log('Wrote ' + genTests);
        } else console.log('No trusted exports');
      }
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
