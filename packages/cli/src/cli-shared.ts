import { recovery } from './recovery.js';
import { discover, writeCoverage, type Coverage } from './coverage.js';
import { milliseconds } from './quantities.js';
import { existsSync, globSync, readFileSync, statSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { styleText } from 'node:util';
import type { Argv } from 'yargs';
import {
  loadProject,
  type ContractStrength,
  type ContractSummary,
  type Diagnostic,
  type Options,
  type Project,
  type ProjectSettings,
  type Report,
  type ReviewCase,
} from '@verifyscript/core';

export function sourceOptions(parser: Argv, describe: string) {
  return parser.positional('files', { type: 'string', array: true, default: [] as string[], describe }).options({
    project: {
      alias: 'p',
      type: 'string',
      requiresArg: true,
      describe: 'Check the project of this tsconfig.json, or of the folder that contains it',
    },
    lib: {
      type: 'string',
      requiresArg: true,
      describe: 'Override lib, e.g. es2022,dom. DOM loads the browser contracts',
    },
    types: { type: 'string', requiresArg: true, describe: 'Override types, e.g. node, which loads the Node contracts' },
    float64: {
      type: 'boolean',
      conflicts: 'mixed',
      describe: 'Use float64 mode (the isolated default without array or string parameters)',
    },
    mixed: { type: 'boolean', describe: 'Use binary64 numbers with integer support (the module default)' },
    'safe-integer': {
      type: 'boolean',
      conflicts: ['mixed', 'float64'],
      describe: 'Use legacy safe-integer semantics for unannotated functions',
    },
    'schema-plugins': {
      type: 'string',
      requiresArg: true,
      describe: 'Enable comma-separated schema plugins (zod,effect by default) or none',
    },
    'approved-contracts': {
      type: 'string',
      requiresArg: true,
      describe:
        'Trust only these comma-separated contracts: es, dom, node, package names, paths or globs of .d.ts files or of files with @trusted, or none',
    },
    'require-postconditions': {
      type: 'boolean',
      describe: 'Require an explicit ensures clause other than true on each value-returning function',
    },
    'require-certificates': {
      type: 'boolean',
      describe: 'Require a certificate that an independent checker confirms for each unsatisfiability proof',
    },
    'inline-calls': {
      type: 'boolean',
      describe: 'Expand direct calls to verified functions without a decreases clause',
    },
    'query-timeout': {
      type: 'string',
      requiresArg: true,
      describe: 'Limit processor time per solver attempt in seconds or ms (default 10s)',
    },
    'query-resource-limit': {
      type: 'number',
      requiresArg: true,
      describe:
        'Limit the solver steps of the main attempt at each query (8000000 by default, 12000000 with --isolated)',
    },
    'fail-fast': {
      type: 'boolean',
      describe: 'Stop checking a module at its first unsupported function instead of checking the rest',
    },
  } as const);
}

function packs(value: string) {
  const names = value.split(',');
  if (names.some((name) => !name || name.startsWith('-'))) throw new Error('Expected comma-separated contract names');
  return names;
}

/** Replace each glob with the source files that it matches. A path that exists is no glob, as in `app/[id]/page.ts`. */
export function expandGlobs(paths: string[]): string[] {
  const expanded = paths.flatMap((path) => {
    if (!/[*?[{]|[!+@]\(/.test(path) || existsSync(path)) return [path];
    const packages = path.includes('node_modules');
    const matches = globSync(path, { exclude: (name) => !packages && /(?:^|[\\/])node_modules$/.test(name) }).filter(
      (match) => /\.(?:[cm]?[jt]s|[jt]sx|vts)$/.test(match) && statSync(match, { throwIfNoEntry: false })?.isFile(),
    );
    if (!matches.length) throw new Error(`No source file matches '${path}'`);
    return matches.toSorted();
  });
  // Patterns can overlap.
  return [...new Map(expanded.map((path) => [resolve(path), path])).values()];
}

export function exportFile(file: string) {
  const files = file ? expandGlobs([file]) : [];
  if (files.length !== 1) throw new Error('An export requires exactly one source file');
  return files[0];
}

type SourceArguments = Awaited<ReturnType<typeof sourceOptions>['argv']>;

/** Find the files and compiler options, as `tsc` does. `only` limits the files taken from a project. */
export const projectOf = ({ files, project, lib, types }: SourceArguments, only?: ProjectSettings['only']) =>
  loadProject(expandGlobs(files), { project, lib, types, only });

// ponytail: only an explicit setting counts. Before TypeScript 6, a project without `strict` has it off too.
export function checkProject(args: SourceArguments & { isolated?: boolean; discover?: boolean }) {
  const only = args.isolated ? '.js' : undefined;
  if (!args.discover || !args.files.length) return projectOf(args, only);
  const files = args.files.map((file) =>
    statSync(file, { throwIfNoEntry: false })?.isDirectory() ? file + '/**/*' : file,
  );
  return discover(projectOf({ ...args, files }, only));
}

/** Reports `strictNullChecks` if the project turns it off, because its callers can then break the types of a proof. */
export const nullChecks = ({ strictNullChecks, strict }: Project['compilerOptions']) =>
  (strictNullChecks ?? strict) === false && { strictNullChecks: false as const };

export function verificationOptions(args: SourceArguments) {
  const summaries: ContractSummary[] = [];
  const options: Options = {
    requirePostconditions: args.requirePostconditions,
    onSummary: (summary) => summaries.push(summary),
    numericMode: args.safeInteger ? 'safe-integer' : args.mixed ? 'mixed' : args.float64 ? 'float64' : undefined,
    schemaPlugins:
      args.schemaPlugins === undefined
        ? undefined
        : args.schemaPlugins === 'none'
          ? []
          : (packs(args.schemaPlugins) as Options['schemaPlugins']),
    approvedContracts:
      args.approvedContracts === undefined
        ? undefined
        : args.approvedContracts === 'none'
          ? []
          : expandGlobs(packs(args.approvedContracts)),
    requireCertificates: args.requireCertificates,
    inlineCalls: args.inlineCalls,
    queryResourceLimit: args.queryResourceLimit,
    queryTimeoutMs: args.queryTimeout === undefined ? undefined : milliseconds(args.queryTimeout),
    failFast: args.failFast,
  };
  return { options, summaries };
}

const count = (n: number, label: string) => n + ' ' + label + (n === 1 ? '' : 's');

export const model = (d: Diagnostic) =>
  (d.abstract ? 'Solver model (may be abstract)  ' : 'Counterexample  ') +
  (Object.entries(d.counterexample!)
    .filter(([key]) => !d.irrelevant?.includes(key))
    .map(([key, value]) => key + ' = ' + value)
    .join(', ') || 'any input');

const style = (format: 'dim' | 'red', value: string) => styleText(format, value, { stream: process.stderr });

/** Quote the source line with a caret, or return nothing when it cannot be read. */
export function codeFrame({ file, line, column }: Diagnostic, styled = true) {
  const paint = styled ? style : (_format: string, value: string) => value;
  let source: string | undefined;
  try {
    source = readFileSync(file, 'utf8').split(/\r\n|[\n\r\u2028\u2029]/)[line - 1];
  } catch {
    return;
  }
  if (!source?.trim()) return;
  // Show a window of a long line, without passing control characters to the terminal.
  const start = source.length > 160 ? Math.max(0, column - 80) : 0;
  const text = source.slice(start, start + 160).replace(/[^\P{Cc}\t]/gu, ' ');
  const indent = text.slice(0, column - 1 - start).replace(/[^\t]/g, ' ');
  const gutter = String(line);
  return (
    `${paint('dim', `  ${gutter} |`)} ${text}\n` +
    `${paint('dim', `  ${' '.repeat(gutter.length)} |`)} ${indent}${paint('red', '^')}`
  );
}

const escapeData = (value: string) => value.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');
const escapeProperty = (value: string) => escapeData(value).replaceAll(':', '%3A').replaceAll(',', '%2C');

function annotation(d: Diagnostic) {
  // GitHub resolves paths from the repository root, which may not be the working directory.
  const file = relative(process.env.GITHUB_WORKSPACE || process.cwd(), resolve(d.file)).replaceAll('\\', '/');
  const message =
    d.message +
    (d.clause ? ` [${d.clause}]` : '') +
    (d.counterexample ? '\n' + model(d) : '') +
    (d.hint ? '\n' + d.hint : '');
  return `::error file=${escapeProperty(file)},line=${d.line},col=${d.column}::${escapeData(message)}`;
}

const strengths = {
  exact: 'exact',
  loose: 'loose',
  none: 'no guarantee',
  inconclusive: 'inconclusive',
  unsupported: 'not supported by --review',
};

/** How many contracts have each strength. */
export function strengthCounts(strength: ContractStrength[]) {
  const counts = { exact: 0, loose: 0, none: 0, inconclusive: 0, unsupported: 0 };
  for (const { status } of strength) counts[status]++;
  const restated = strength.filter((item) => item.status === 'exact' && item.restated).length;
  const text = [
    counts.exact &&
      `${counts.exact} exact${restated ? ` (${restated} ${restated === 1 ? 'repeats' : 'repeat'} the body)` : ''}`,
    counts.loose && counts.loose + ' loose',
    counts.none && counts.none + ' without a guarantee',
    counts.inconclusive && counts.inconclusive + ' inconclusive',
    counts.unsupported && counts.unsupported + ' unsupported',
  ];
  const independent = counts.exact - restated;
  const share = strength.length ? Math.floor((10000 * independent) / strength.length) / 100 : 0;
  return {
    counts,
    independent,
    share,
    text: `${strength.length} verified: ${text.filter(Boolean).join(', ') || 'none'}\n${independent} exact without repeating the body (${share}%)`,
  };
}

function strengthLabel({ status, restated, changes }: ContractStrength) {
  const tried = changes && changes.rejected + changes.allowed + changes.inconclusive;
  return [
    strengths[status],
    restated && 'repeats the body',
    tried && `${changes.rejected} of ${count(tried, 'change')} rejected`,
    tried && changes.inconclusive && changes.inconclusive + ' inconclusive',
  ]
    .filter(Boolean)
    .join(', ');
}

function printCase({ replacement, line, status, reason, abstract }: ReviewCase, indent: string) {
  if (status !== 'allowed' && status !== 'inconclusive') return;
  const detail = reason ?? (abstract && 'difference may be abstract');
  console.log(
    `${indent}${line ? `line ${line}:` : 'return'} ${replacement} is ${status}${detail ? ` (${detail})` : ''}`,
  );
}

/** What a report says about the project files that are not checked. */
export const leftOut = ({ skipped, tests }: Project) => ({
  skippedFiles: skipped.length || tests.length ? [...skipped, ...tests] : undefined,
  testFiles: tests.length ? tests : undefined,
});

export function printSummary(summary: ContractSummary) {
  const { preconditions, postconditions, trivialPostconditions, returnRefinements } = summary;
  const trivial = trivialPostconditions ? ' (' + trivialPostconditions + ' literal true)' : '';
  console.log(
    '  ' +
      [
        count(preconditions, 'precondition'),
        count(postconditions, 'postcondition') + trivial,
        count(returnRefinements, 'return refinement'),
        'built-in checks passed',
        'number defaults to ' + summary.defaultNumber,
      ].join(', '),
  );
  if (summary.requiresPostcondition && postconditions === trivialPostconditions)
    console.log('  No functional guarantee from explicit postconditions');
}

export function printReport(
  report: Report & {
    coverage?: Coverage;
    requireCore?: boolean;
    review?: ReviewCase[];
    strength?: ContractStrength[];
    summaries?: ContractSummary[];
    skippedFiles?: string[];
    testFiles?: string[];
    strictNullChecks?: false;
  },
  json = false,
  github = false,
  warnNumberTypes = false,
  display?: { live: boolean; error(text: string): string; warning(text: string): string },
) {
  const conditional = report.proofLevels?.filter((p) => p.level === 'conditional') ?? [];
  if (report.requireCore && (conditional.length || report.trusted?.length)) {
    console.error(
      'Core proofs required. Found ' +
        conditional.length +
        ' verified under assumptions and ' +
        (report.trusted?.length ?? 0) +
        ' trusted.',
    );
    process.exitCode = 1;
  }
  if (json) {
    const { requireCore: _, ...data } = report;
    if (recovery.report) recovery.report(data);
    else console.log(JSON.stringify(data, null, 2));
  } else {
    // Names can repeat in different files, so take each entry once.
    const strength = [...(report.strength ?? [])];
    const review = new Set(report.review);
    const width = strength.length && Math.max(...report.verified.map((name) => name.length));
    const pending = display ? [] : report.verified;
    for (const [i, name] of pending.entries()) {
      const at = strength.findIndex((item) => item.name === name);
      const [own] = at < 0 ? [] : strength.splice(at, 1);
      console.log('✓ ' + (own ? `${name.padEnd(width)}   ${strengthLabel(own)}` : name));
      if (report.mayThrow?.includes(name)) console.log('  May throw. Its postconditions hold whenever it returns');
      const summary = report.summaries?.[i];
      if (summary) printSummary(summary);
      if (!own) continue;
      if (own.witness) {
        const { input, results, abstract } = own.witness;
        const inputs = Object.entries(input).map(([key, value]) => key + ' = ' + value);
        console.log(
          `    ${inputs.join(', ') || 'The contract'} allows both ${results.join(' and ')}${abstract ? ' (may be abstract)' : ''}`,
        );
      }
      if (own.reason) console.log('    ' + own.reason);
      for (const item of review) {
        if (item.name !== name || item.file !== own.file) continue;
        printCase(item, '    ');
        review.delete(item);
      }
    }
    if (conditional.length) {
      console.log(
        report.verified.length - conditional.length + ' core, ' + conditional.length + ' verified under assumptions',
      );
      for (const proof of conditional) {
        console.log('  ' + proof.name + ' (' + relative(process.cwd(), proof.file) + ':' + proof.line + ')');
        console.log('    assumes: ' + proof.reasons.join(', '));
      }
    }
    for (const name of report.trusted ?? []) console.log(`? ${name} is trusted, not checked`);
    // The cases of a helper that the report does not list.
    for (const item of review) printCase(item, `  ${item.name}: `);
    if (report.strength) console.log(strengthCounts(report.strength).text);
    for (const d of report.diagnostics) {
      const detail = `${relative(process.cwd(), d.file) || '.'}:${d.line}:${d.column}  ${d.message}${d.clause ? ' [' + d.clause + ']' : ''}`;
      console.error(display ? display.error(detail) : detail);
      const frame = codeFrame(d, display?.live);
      if (frame) console.error(frame);
      if (d.counterexample) console.error('  ' + model(d));
      if (d.hint) console.error('  ' + d.hint);
      if (github) console.log(annotation(d));
      for (const contract of d.affected ?? []) {
        const cause = relative(process.cwd(), d.file) || '.';
        const message = `Cannot check ${contract.name} because of the error at ${cause}:${d.line}`;
        console.error(`  ${relative(process.cwd(), contract.file)}:${contract.line}:${contract.column}  ${message}`);
        if (github) console.log(annotation({ ...contract, message }));
      }
    }
    for (const d of report.warnings ?? []) {
      const message = `${relative(process.cwd(), d.file)}:${d.line}:${d.column}  Warning: ${d.message}`;
      console.error(display ? display.warning(message) : message);
    }
    for (const { file, contracts } of report.typesOnly ?? [])
      console.log(
        `${relative(process.cwd(), file)}: ${count(contracts, 'contract')} not checked. Only its types are imported`,
      );
    const guarantees = report.summaries?.filter((s) => s.postconditions > s.trivialPostconditions).length;
    console.log(
      `${report.verified.length} verified, ` +
        (report.summaries?.length === report.verified.length && guarantees !== report.verified.length
          ? `${guarantees} with a nontrivial postcondition, `
          : '') +
        (report.trusted ? `${report.trusted.length} trusted, ` : '') +
        `${report.diagnostics.length} diagnostics` +
        (report.unchecked ? `, ${report.unchecked} not checked` : ''),
    );
    if (report.withoutContract) {
      const [verb, them] =
        report.withoutContract === 1 ? ['has no contract and was', 'it'] : ['have no contract and were', 'them'];
      console.log(`${count(report.withoutContract, 'function')} ${verb} not checked (--all checks ${them} too)`);
    }
    const errors = report.typeErrors ?? [];
    if (errors.length) {
      console.log(`${count(errors.length, 'type error')} ${errors.length === 1 ? 'stops' : 'stop'} contracts:`);
      for (const { file, line, message, contracts } of errors.slice(0, 10))
        console.log(
          `  ${relative(process.cwd(), file)}:${line} stops ${count(contracts, 'contract')}. ${message.split('\n')[0]}`,
        );
      if (errors.length > 10) console.log(`  and ${errors.length - 10} more`);
      if (report.strictNullChecks === false)
        console.log('  VerifyScript checks with strictNullChecks, so tsc may not report these errors in this project');
    }
    const numeric = report.warnings?.filter((d) => !d.tag);
    if (numeric && (warnNumberTypes || numeric.length || !report.warnings?.length))
      console.log(
        numeric.length
          ? `${count(numeric.length, 'declaration')} without a numeric type`
          : 'Every number has a numeric type',
      );
    const calls = report.uncheckedCalls ?? [];
    if (calls.length) {
      const [{ name, file, line, column }] = calls as [(typeof calls)[number]];
      console.log(
        `Code without a contract uses a function with a precondition in ${count(calls.length, 'place')}, where nothing checks it. ` +
          `The first is ${name} at ${relative(process.cwd(), file)}:${line}:${column}`,
      );
    }
    if (report.skippedFiles?.length)
      console.log(
        `Not checked: ${count(report.skippedFiles.length, 'other project file')}` +
          (report.testFiles?.length
            ? `, of which ${count(report.testFiles.length, 'test file')} assumed not to run with the program`
            : ''),
      );
    if (report.strictNullChecks === false) {
      const message =
        'Warning: strictNullChecks is off in this project, so tsc accepts null for a number. No proof covers such a call';
      console.log(display ? display.warning(message) : message);
    }
  }
  if (report.coverage && !recovery.startup?.group) writeCoverage(report.coverage, json);
  if (report.diagnostics.length) process.exitCode = 1;
}
