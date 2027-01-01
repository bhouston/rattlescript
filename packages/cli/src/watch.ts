import { readFileSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { createVerificationSession, type ContractSummary, type Options, type Project } from '@verifyscript/core';
import { leftOut, nullChecks, printReport } from './cli-shared.js';
import { monitor, recovery } from './recovery.js';
import { printError } from './crash-report.js';

const missing = 'missing';
const extensions = ['.ts', '.mts', '.cts', '.d.ts', '.d.mts', '.d.cts', '.js', '.mjs', '.cjs', '.tsx', '.jsx'];

function stamp(path: string) {
  const stat = statSync(path, { throwIfNoEntry: false });
  return stat?.isFile() ? [stat.ino, stat.size, stat.mtimeMs].join(' ') : missing;
}

// Stamp the inputs and everything they import by relative path. Paths that do
// not exist yet are kept, so creating a missing import also triggers a check.
function inputs(roots: string[]) {
  const stamps = new Map<string, string>();
  function visit(path: string) {
    if (stamps.has(path)) return;
    // Stamp before reading, so an edit in between is seen as a later change.
    const value = stamp(path);
    stamps.set(path, value);
    if (value === missing) return;
    let text: string;
    try {
      text = readFileSync(path, 'utf8');
    } catch {
      return;
    }
    for (const [, specifier] of text.matchAll(/\b(?:from|import)\s*\(?\s*['"`](\.\.?(?:\/[^'"`]*)?)['"`]/g)) {
      // `./c.js?x` loads `./c.js`.
      const target = resolve(dirname(path), specifier!.replace(/[?#].*$/s, ''));
      visit(target);
      const base = target.replace(/\.(?:[cm]?js|jsx)$/, '');
      if (!base.endsWith('.vts'))
        for (const name of [base, base + '/index']) for (const extension of extensions) visit(name + extension);
    }
  }
  for (const root of roots) visit(resolve(root));
  return stamps;
}

const changed = (stamps: Map<string, string>) => [...stamps].some(([path, value]) => stamp(path) !== value);

/** Check now and after every edit, one run at a time. Only `signal` ends the loop, by rejecting. */
export async function watch(
  load: () => Project,
  options: Options,
  summaries: ContractSummary[],
  signal?: AbortSignal,
): Promise<never> {
  const session = createVerificationSession();
  // A project also changes when a file is added or its configuration is edited.
  let project: Project | undefined;
  let error: unknown;
  function reload() {
    const before =
      project && [...project.files, ...project.skipped, ...project.tests, ...project.configFiles].join('\n');
    try {
      project = load();
      error = undefined;
    } catch (e) {
      // Keep watching the files of the last valid configuration.
      const repeated = error instanceof Error && error.message === (e as Error).message;
      error = e;
      return !repeated;
    }
    return before !== [...project.files, ...project.skipped, ...project.tests, ...project.configFiles].join('\n');
  }
  reload();
  if (error) throw error;
  // The declaration files of packages, as found by the last run.
  let declarations: string[] = [];
  const roots = () => [
    ...project!.files,
    ...project!.skipped,
    ...project!.tests,
    ...project!.configFiles,
    ...declarations,
  ];
  for (let first = true; ; first = false) {
    let stamps = inputs(roots());
    summaries.length = 0;
    process.exitCode = 0;
    try {
      if (error) throw error;
      const { files, compilerOptions, skipped } = project!;
      monitor(options, false);
      const report = await session.verify(files, { ...options, compilerOptions, otherFiles: skipped });
      printReport(
        { ...report, summaries, ...leftOut(project!), ...nullChecks(compilerOptions) },
        false,
        false,
        options.warnNumberTypes,
      );
      recovery.send?.({ done: true });
      // ponytail: an edit to a new declaration file during its first run is missed until the next edit.
      declarations = report.declarations;
      stamps = new Map([...inputs(declarations), ...stamps]);
      console.log(`${report.checked} checked, ${report.reused} reused`);
    } catch (e) {
      // Rejected options fail the same way on every run, so report them once and exit.
      if (first) throw e;
      await printError(e);
      process.exitCode = 2;
    }
    console.log('Watching for changes. Press Ctrl-C to stop.');
    // ponytail: stat polling survives editors that replace files and cannot miss
    // an edit made during a run. Switch to fs.watch if idle cost matters.
    // Reading the project again finds added files. It costs more than the stamps, so do it once a second.
    for (let poll = 1; !changed(stamps) && (poll % 5 || !reload()); poll++) await sleep(200, undefined, { signal });
    reload();
    // Wait until a burst of writes settles.
    do {
      stamps = inputs(roots());
      await sleep(100, undefined, { signal });
    } while (changed(stamps));
    console.log('\nChange detected, checking again.');
  }
}
