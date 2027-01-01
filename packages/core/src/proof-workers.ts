import {
  solve,
  type ContractSummary,
  type EngineSettings,
  type Fn,
  type ProofReport,
  type QueryTiming,
  type Review,
} from '@verifyscript/ir';
import type { ChildProcess } from 'node:child_process';
import type { Settings } from './settings.js';

type Hooks = NonNullable<Parameters<typeof solve>[2]>;
export interface Task {
  functions: Fn[];
  settings: EngineSettings;
  trace: boolean;
  unsupported?: Set<string>;
  policy?: Map<Fn, string | undefined>;
  review?: { changes?: boolean; summaries: Map<Fn, ContractSummary>; staticMethods?: ReadonlySet<Fn> };
}
export type Progress = Parameters<NonNullable<Hooks['onProgress']>>;
export type Response =
  | { local: true }
  | {
      report: ProofReport;
      queries: QueryTiming[];
      reviews: Parameters<NonNullable<Review['onProgress']>>[];
      review?: Review;
    };

// Keep TypeScript, the project-wide checks and the original signatures in the coordinator.
// Advanced serialization preserves BigInts, Maps and object identity within one message.
class Worker {
  private child?: ChildProcess;

  private pending?: () => void;

  private request(task: Task, progress: Progress[]) {
    const child = (this.child ??= process
      .getBuiltinModule('node:child_process')
      .fork(new URL(import.meta.url.endsWith('.ts') ? 'proof-worker.ts' : 'proof-worker.js', import.meta.url), [], {
        serialization: 'advanced',
        stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
      }));
    return new Promise<Response>((resolve, reject) => {
      const clear = () => {
        child.off('exit', exit);
        child.off('error', fail);
        child.off('message', receive);
      };
      const fail = (error: Error) => {
        clear();
        reject(error);
      };
      const exit = (code: number | null, signal: NodeJS.Signals | null) =>
        fail(new Error('Proof worker stopped before reporting results (' + (signal ?? code) + ')'));
      const receive = (result: Response | { event: Progress }) => {
        if ('event' in result) {
          progress.push(result.event);
          return;
        }
        clear();
        resolve(result);
      };
      child.once('exit', exit).once('error', fail).on('message', receive);
      child.send(task, (error) => {
        if (error) fail(error);
      });
    });
  }

  readonly solve: typeof solve = async (functions, options = {}, hooks = {}) => {
    if (!functions.length) return solve(functions, options, hooks);
    const {
      queryResourceLimit,
      queryTimeoutMs,
      requireCertificates,
      smallAngleTrigImplementation,
      inverseTrigImplementation,
      inlineCalls,
      methodNames = false,
      simplifyGoals = false,
    } = options;
    const { review, policy, unsupported } = hooks;
    const visible = functions.filter((fn) => !fn.trusted && !fn.expanded && !fn.overrides);
    const progress: Progress[] = [];
    this.pending = () => {
      for (const event of progress) hooks.onProgress?.(...event);
    };
    const result = await this.request(
      {
        functions,
        settings: {
          queryResourceLimit,
          queryTimeoutMs,
          requireCertificates,
          smallAngleTrigImplementation,
          inverseTrigImplementation,
          inlineCalls,
          methodNames,
          simplifyGoals,
        },
        trace: !!options.onQuery,
        unsupported,
        policy: policy && new Map(visible.map((fn) => [fn, policy(fn)])),
        review: review && {
          changes: review.changes,
          staticMethods: review.staticMethods,
          summaries: new Map(visible.filter((fn) => !fn.linked).map((fn) => [fn, review.summarize(fn)])),
        },
      },
      progress,
    );
    this.pending = undefined;
    // A wider lowering needs the original AST. Discard the speculative run, including all its events.
    if ('local' in result) return solve(functions, options, hooks);
    for (const timing of result.queries) options.onQuery?.(timing);
    for (const event of progress) hooks.onProgress?.(...event);
    if (result.review && review) {
      for (const event of result.reviews) review.onProgress?.(...event);
      review.cases.push(...result.review.cases);
      review.strength.push(...result.review.strength);
    }
    return result.report;
  };

  close() {
    this.child?.kill();
    this.pending?.();
  }
}

/** Give each free worker the next module group. Publish completed groups in source order. */
export async function parallelGroups<T>(
  groups: string[][],
  settings: Settings,
  review: Review | undefined,
  check: (files: string[], config: Settings, review: Review | undefined, run: typeof solve) => Promise<T>,
) {
  const workers = Array.from({ length: Math.min(groups.length, settings.workers!) }, () => new Worker());
  const results: T[] = [];
  const pending = new Map<number, () => void>();
  const ready = new Set<number>();
  let next = 0;
  let published = 0;
  async function consume(worker: Worker) {
    while (next < groups.length) {
      const index = next++;
      const events: (() => void)[] = [];
      const { onSummary, onProgress, onQuery } = settings;
      const local: Review | undefined = review && {
        changes: review.changes,
        cases: [],
        strength: [],
        onProgress: review.onProgress && ((...event) => events.push(() => review.onProgress!(...event))),
      };
      pending.set(index, () => {
        for (const emit of events) emit();
        if (local && review) {
          review.cases.push(...local.cases);
          review.strength.push(...local.strength);
        }
      });
      results[index] = await check(
        groups[index]!,
        {
          ...settings,
          onSummary: onSummary && ((summary) => events.push(() => onSummary(summary))),
          onProgress: onProgress && ((event) => events.push(() => onProgress(event))),
          onStudy: settings.onStudy && ((event) => events.push(() => settings.onStudy!(event))),
          onQuery: onQuery && ((query) => events.push(() => onQuery(query))),
        },
        local,
        worker.solve,
      );
      ready.add(index);
      while (ready.has(published)) {
        const publish = pending.get(published)!;
        pending.delete(published);
        ready.delete(published++);
        publish();
      }
    }
  }
  try {
    await Promise.all(workers.map(consume));
    return results;
  } finally {
    next = groups.length;
    for (const worker of workers) worker.close();
    for (const index of pending.keys()) pending.get(index)!();
  }
}
