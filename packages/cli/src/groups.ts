import { declarationCoverage, mergeCoverage } from './coverage.js';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { resolve, sep } from 'node:path';
import type { command } from './commands/check.js';
import type { Settings } from './load-config.js';
import { recovery, type Outcome, type Update, type BatchPlan, type UnitResult } from './recovery.js';
import { isolatedUnits } from './isolated-units.js';
import { ceilingMiB, defaultBudgetMiB, forwardErrors } from './heap.js';
import { heapMiB } from './quantities.js';
import { checkProject, leftOut, printReport, verificationOptions } from './cli-shared.js';
import type { ContractSummary } from '@verifyscript/core';

type CheckArgs = Parameters<typeof command.handler>[0];
type Group = NonNullable<Settings['checks']>[number];
type Metrics = {
  attempts: number;
  retries: number;
  resources: number;
  elapsedMs: number;
  peakRSSKiB: number;
  heapLimitBytes: number;
  heapBudgetBytes?: number;
  sites: unknown[];
  events: unknown[];
};
type GroupReport = Parameters<typeof printReport>[0] & {
  summaries: ContractSummary[];
  moduleBatches?: number[];
  metrics?: Metrics;
};

const worker = new URL(import.meta.url.endsWith('.ts') ? 'cli-worker.ts' : 'cli-worker.js', import.meta.url);

// The check command owns option parsing and conflict checks. Validate limits before starting any worker.
function plan(group: Group, args: CheckArgs) {
  if (
    args.watch ||
    args.proof !== undefined ||
    args.initProof !== undefined ||
    args.genTests ||
    args.evidence ||
    args.assumptions ||
    args.clauseCoverage ||
    args.requireClauseCoverage ||
    args.format ||
    args.reporter
  )
    throw new Error(
      'Named checks support ordinary text, JSON, review and study metrics. Use --no-config for other outputs',
    );
  if (
    args.workers !== undefined &&
    (!Number.isSafeInteger(args.workers) || args.workers < 1 || args.workers > 2147483647)
  )
    throw new Error('Invalid workers count');
  if (group.settings.batchSize && !args.isolated) throw new Error('batchSize requires isolated mode');
  verificationOptions(args);
  if (recovery.startup?.fixedHeap && args.heapSize !== undefined)
    throw new Error('Remove the Node heap limit to use per-check heap sizes');
  const limitMiB = recovery.startup?.fixedHeap
    ? null
    : args.heapSize === undefined
      ? defaultBudgetMiB
      : heapMiB(args.heapSize);
  // Keep the resolved settings in the result, without yargs aliases or internal parser fields.
  const options = Object.fromEntries(
    Object.entries(args).filter(([key]) => !key.includes('-') && !['_', '$0', 'p', 'group'].includes(key)),
  );
  const { batchSize, batchOrder = 'path' } = group.settings;
  if (batchSize) Object.assign(options, { batchSize, batchOrder });
  return { ...group, args, options, limitMiB, outcomes: [] as Outcome[] };
}

async function runWorker(
  group: ReturnType<typeof plan>,
  signal: AbortSignal,
  batchPlan?: BatchPlan,
  results?: UnitResult[],
) {
  const { settings, limitMiB } = group;
  const child = fork(worker, settings.argv, {
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    execArgv:
      limitMiB === null
        ? process.execArgv
        : [
            ...process.execArgv.filter((arg) => !arg.startsWith('--max-heap-size=')),
            `--max-heap-size=${ceilingMiB(limitMiB)}`,
          ],
  });
  const budgetMiB = limitMiB ?? undefined;
  const heapFailure = forwardErrors(child, budgetMiB);
  const stop = () => child.kill('SIGTERM');
  signal.addEventListener('abort', stop, { once: true });
  try {
    let stdout = '';
    const workerState = { error: '', done: false };
    child.stdout!.setEncoding('utf8').on('data', (data) => {
      stdout += data;
    });
    child.on('message', (update: Update) => {
      if ('json' in update || 'unit' in update || 'done' in update) group.outcomes.length = 0;
      if ('name' in update) group.outcomes.push(update);
      if ('unit' in update) results?.push(update.unit);
      if ('error' in update) workerState.error = update.error;
      if ('done' in update) workerState.done = true;
    });
    const closed = once(child, 'close');
    child.send({ budgetMiB, fixedHeap: true, group: true, settings, batchPlan });
    const [code, reason] = await closed;
    if (!workerState.done || (code !== 0 && code !== 1))
      throw new Error(workerState.error || heapFailure() || `Worker stopped (${reason ?? 'exit ' + code})`);
    return { code, stdout };
  } finally {
    signal.removeEventListener('abort', stop);
  }
}

async function runGroup(group: ReturnType<typeof plan>, signal: AbortSignal) {
  const { code, stdout } = await runWorker(group, signal);
  return validateReport(group, JSON.parse(stdout), code);
}

function validateReport(group: ReturnType<typeof plan>, report: GroupReport, code: number) {
  const { name, args } = group;
  if (
    ('complete' in report && !report.complete) ||
    !Array.isArray(report.verified) ||
    !Array.isArray(report.diagnostics) ||
    report.summaries.length !== report.verified.length ||
    (report.proofLevels?.length ?? 0) !== report.verified.length ||
    ((args.review || args.reviewChanges || args.requireStrength) &&
      report.strength?.length !== report.verified.length) ||
    (args.studyMetrics && !report.metrics)
  )
    throw new Error('Incomplete check report');
  const summaries = new Map(report.summaries.map((s) => [identity(s), s]));
  if (report.proofLevels?.some((p) => !summaries.has(identity(p)))) throw new Error('Missing declaration summary');
  for (const d of report.diagnostics) Object.assign(d, { group: name });
  if (!report.diagnostics.length && (!report.verified.length || code !== 0))
    report.diagnostics.push(
      problem(group, report.verified.length ? 'Check policy failed' : 'No declarations verified'),
    );
  return report;
}

function problem({ name: group, file }: Group, message: string) {
  return { group, file, line: 1, column: 1, message: `Check ${group}: ${message}` };
}

function mergeMetrics(metrics: Metrics[]): Metrics {
  const sum = (key: 'attempts' | 'retries' | 'resources' | 'elapsedMs') =>
    metrics.reduce((total, m) => total + m[key], 0);
  return {
    retries: sum('retries'),
    attempts: sum('attempts'),
    resources: sum('resources'),
    elapsedMs: sum('elapsedMs'),
    sites: metrics.flatMap((m) => m.sites),
    events: metrics.flatMap((m) => m.events),
    peakRSSKiB: Math.max(...metrics.map((m) => m.peakRSSKiB)),
    ...(metrics.some((m) => m.heapBudgetBytes) && {
      heapBudgetBytes: Math.max(...metrics.map((m) => m.heapBudgetBytes ?? 0)),
    }),
    heapLimitBytes: Math.max(...metrics.map((m) => m.heapLimitBytes)),
  };
}

function identity(item: Pick<ContractSummary, 'file' | 'line' | 'column' | 'name'>) {
  return JSON.stringify([resolve(item.file), item.line, item.column, item.name.replace(/ \(.*\)$/, '')]);
}

export function mergeReports(reports: GroupReport[]): GroupReport {
  const result: GroupReport = { verified: [], diagnostics: [], summaries: [], proofLevels: [] };
  const seen = new Map<string, number>();
  for (const r of reports) {
    result.diagnostics.push(...r.diagnostics);
    for (const key of ['unchecked', 'withoutContract'] as const) if (r[key]) result[key] = (result[key] ?? 0) + r[key];
    for (const key of [
      'trusted',
      'mayThrow',
      'testFiles',
      'skippedFiles',
      'moduleBatches',
      'typeErrors',
      'uncheckedCalls',
      'typesOnly',
      'warnings',
    ] as const)
      if (r[key]?.length) Object.assign(result, { [key]: [...(result[key] ?? []), ...r[key]] });
    if (r.strictNullChecks === false) result.strictNullChecks = false;
    if (r.strength) {
      result.strength ??= [];
      result.review ??= [];
    }
    const duplicates = new Set<string>();
    const summaries = new Map(r.summaries.map((s) => [identity(s), s]));
    for (const proof of r.proofLevels ?? []) {
      const key = identity(proof);
      const index = seen.get(key);
      if (index !== undefined) {
        duplicates.add(JSON.stringify([proof.file, proof.name]));
        const previous = result.proofLevels![index];
        if (proof.level === 'conditional') {
          previous.level = 'conditional';
          previous.reasons = [...new Set([...previous.reasons, ...proof.reasons])];
        }
        continue;
      }

      seen.set(key, result.verified.length);
      result.verified.push(proof.name);
      result.proofLevels!.push({ ...proof });
      result.summaries.push(summaries.get(key)!);
    }
    for (const item of r.strength ?? [])
      if (!duplicates.has(JSON.stringify([item.file, item.name]))) result.strength!.push(item);
    for (const item of r.review ?? [])
      if (!duplicates.has(JSON.stringify([item.file, item.name]))) result.review!.push(item);
  }
  const metrics = reports.flatMap((r) => r.metrics ?? []);
  if (metrics.length) result.metrics = mergeMetrics(metrics);
  const coverage = reports.flatMap((r) => (r.coverage ? [r.coverage] : []));
  if (coverage.length && coverage.length === reports.length) result.coverage = mergeCoverage(coverage);
  return result;
}

type Unit = {
  outcomes?: Outcome[];
  unit: number;
  files: string[];
  status: 'passed' | 'failed' | 'skipped' | 'incomplete';
};
type Batch = {
  files: string[];
  units: Unit[];
  status: Unit['status'];
  elapsedMs: number;
  verified: number;
  diagnostics: number;
};

function newBatch(units: Unit[] = []): Batch {
  return { files: units.flatMap((u) => u.files), units, status: 'skipped', elapsedMs: 0, verified: 0, diagnostics: 0 };
}

function finished(batch: Batch) {
  return batch.units.every((u) => u.status === 'passed' || u.status === 'failed');
}

function planBatches({ args, settings }: ReturnType<typeof plan>, batches: Batch[]) {
  const size = settings.batchSize!;
  // Resolve the whole project once. Each solver still sees the original compiler settings,
  // declarations and unchecked dependencies. Splitting is never implicit in a module proof.
  const project = checkProject(args);
  const declarations: string[] = [];
  const targets = new Map<string, string>();
  for (const file of project.files) {
    if (/\.d\.[cm]?ts$/i.test(file)) declarations.push(file);
    else targets.set(resolve(file).replaceAll(sep, '/'), file);
  }
  if (!targets.size) throw new Error('No batch inputs');
  // Canonical input to the dependency planner and the unchecked-file audits.
  // Worker lifetime and scheduling must never change the unit a proof sees.
  const files = [...targets.keys()].toSorted().map((path) => targets.get(path)!);
  declarations.sort();
  project.files = [...files, ...declarations];
  project.skipped.sort();
  project.tests.sort();
  const units: Unit[] = isolatedUnits(files).map((members, i) => ({
    unit: i + 1,
    files: members,
    status: 'skipped',
  }));
  const remaining = new Set(files);
  if (units.some((u) => !u.files.length || u.files.some((f) => !remaining.delete(f))) || remaining.size)
    throw new Error('Isolated units must partition the selected targets');
  if (settings.batchOrder === 'input') {
    const order = new Map([...targets.values()].map((file, index) => [file, index]));
    const first = (unit: Unit) => unit.files.reduce((pos, file) => Math.min(pos, order.get(file)!), Infinity);
    units.sort((a, b) => first(a) - first(b));
  }
  for (const unit of units) {
    let batch = batches.at(-1);
    if (!batch || batch.files.length + unit.files.length > size) {
      batch = newBatch();
      batches.push(batch);
    }
    batch.units.push(unit);
    batch.files.push(...unit.files);
  }

  return { project, files, declarations };
}

async function runBatches(group: ReturnType<typeof plan>, signal: AbortSignal, batches: Batch[]) {
  const { args, name } = group;
  const { project, files, declarations } = planBatches(group, batches);
  const reports: GroupReport[] = [];
  let failed = false;
  for (const [index, b] of batches.entries()) {
    if (signal.aborted || (args.failFast && failed)) break;
    if (args.progress) console.error(`[${name}] batch ${index + 1}/${batches.length}: ${b.files.join(', ')}`);
    const start = performance.now();
    const results: UnitResult[] = [];
    let failure: string | undefined;
    try {
      await runWorker(
        group,
        signal,
        {
          project: { ...project, files },
          declarations,
          units: b.units.map((u) => u.files),
          failFast: !!args.failFast,
        },
        results,
      );
      if (results.length > b.units.length) failure = 'Unexpected unit report';
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error);
    }
    // On a crash, keep completed units and mark the interrupted one incomplete.
    // Later units have not started. Give them their own worker unless stopping.
    if (failure && results.length + 1 < b.units.length) {
      const pending = b.units.splice(results.length + 1);
      b.files = b.units.flatMap((u) => u.files);
      batches.splice(index + 1, 0, newBatch(pending));
    }
    b.elapsedMs = performance.now() - start;
    b.status = 'passed';
    for (const [i, unit] of b.units.entries()) {
      const result = results.at(i);
      if (!result && !failure && args.failFast && failed) break;
      let report: GroupReport;
      try {
        if (!result) throw new Error(failure ?? 'Missing unit report');
        report = validateReport(group, result.report as GroupReport, result.code);
        unit.status = report.diagnostics.length ? 'failed' : 'passed';
      } catch (error) {
        report = {
          verified: [],
          summaries: [],
          diagnostics: [problem(group, error instanceof Error ? error.message : String(error))],
        };
        unit.status = 'incomplete';
        if (group.outcomes.length) unit.outcomes = group.outcomes.splice(0);
      }
      if (failure && result && i === b.units.length - 1) {
        report.diagnostics.push(problem(group, failure));
        unit.status = 'incomplete';
      }
      if (unit.status === 'incomplete') b.status = 'incomplete';
      if (report.diagnostics.length) {
        failed = true;
        if (b.status === 'passed') b.status = 'failed';
      }
      b.verified += report.verified.length;
      b.diagnostics += report.diagnostics.length;
      for (const d of report.diagnostics) Object.assign(d, { unit: unit.unit });
      reports[unit.unit - 1] = report;
    }
  }
  const report = mergeReports(reports.filter(Boolean));
  Object.assign(report, leftOut(project));
  if (args.coverage && batches.every(finished))
    report.coverage = declarationCoverage(project, report.summaries, report);
  return report;
}

export async function runGroups(checks: Group[], parse: (group: Settings) => Promise<unknown>) {
  const plans = [];
  for (const group of checks) {
    try {
      plans.push(plan(group, (await parse(group.settings)) as CheckArgs));
    } catch (error) {
      throw new Error(`Invalid check ${group.name}: ${error instanceof Error ? error.message : String(error)}`, {
        cause: error,
      });
    }
  }
  const { group: selected, json, failFast, warnNumberTypes } = plans[0].args;
  const chosen = plans.filter((p) => selected === undefined || p.name === selected);
  if (!chosen.length) throw new Error('Unknown check group ' + selected);
  const reports: GroupReport[] = [];
  const groups = [];
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  let complete = true;
  try {
    for (const p of chosen) {
      if (controller.signal.aborted || (failFast && reports.at(-1)?.diagnostics.length)) {
        groups.push({ name: p.name, status: 'skipped' });
        complete = false;
        continue;
      }
      let report: GroupReport;
      const batches: Batch[] = [];
      try {
        report = p.settings.batchSize
          ? await runBatches(p, controller.signal, batches)
          : await runGroup(p, controller.signal);
        if (!batches.every(finished)) complete = false;
      } catch (error) {
        complete = false;
        report = {
          verified: [],
          summaries: [],
          diagnostics: [problem(p, error instanceof Error ? error.message : String(error))],
        };
      }
      reports.push(report);
      const status = report.diagnostics.length ? 'failed' : 'passed';
      groups.push({
        name: p.name,
        options: p.options,
        limitMiB: p.limitMiB,
        ...(p.outcomes.length && { outcomes: p.outcomes }),
        ...(batches.length && { batches }),
        status,
        proofLevels: report.proofLevels,
        verified: report.verified.length,
        diagnostics: report.diagnostics.length,
      });
      if (!json)
        console.log(
          `[${p.name}] ${status}, ${report.verified.length} verified, ${report.diagnostics.length} diagnostics`,
        );
    }
  } finally {
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
  }
  const report = { ...mergeReports(reports), complete: complete && !controller.signal.aborted, groups };
  if (!report.complete) delete report.coverage;
  printReport(report, json, false, warnNumberTypes);
  if (!report.complete) process.exitCode = 2;
}
