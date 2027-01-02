import type { ChildProcess } from 'node:child_process';
import { Worker } from 'node:worker_threads';

export const defaultBudgetMiB = 2048;
export const ceilingMiB = (budgetMiB: number) => budgetMiB + 1024;
const exceeded = (budgetMiB: number) => `Verification exceeded its JavaScript heap budget of ${budgetMiB} MiB`;

// Keep fatal V8 evidence on stderr. A signal by itself does not establish memory exhaustion.
export function forwardErrors(child: ChildProcess, budgetMiB?: number) {
  let tail = '';
  let reason: string | undefined;
  child.stderr!.on('data', (chunk: Buffer) => {
    const text = tail + chunk.toString();
    if (budgetMiB && text.includes(exceeded(budgetMiB))) reason = exceeded(budgetMiB);
    if (/FATAL ERROR: [^\n]{0,256}JavaScript heap out of memory/i.test(text))
      reason = 'JavaScript heap out of memory' + (budgetMiB ? ` (V8 limit ${ceilingMiB(budgetMiB)} MiB)` : '');
    tail = text.slice(-512);
  });
  child.stderr!.pipe(process.stderr, { end: false });
  return () => reason;
}

// Timers on this thread cannot run during synchronous TypeScript analysis.
export function watchHeap(budgetMiB: number | undefined) {
  if (!budgetMiB) return;
  checkHeap(budgetMiB);
  const file = import.meta.url.endsWith('.ts') ? 'heap-watch.ts' : 'heap-watch.js';
  const watcher = new Worker(new URL(file, import.meta.url), {
    workerData: { budgetMiB, message: exceeded(budgetMiB) },
    execArgv: [],
  });
  watcher.unref();
  let stopped = false;
  function stop() {
    if (!stopped) void watcher.terminate();
    stopped = true;
  }
  return {
    // Once we start writing the report an interruption could truncate its JSON.
    finish() {
      stop();
      checkHeap(budgetMiB);
    },
    [Symbol.dispose]: stop,
  };
}

export function checkHeap(budgetMiB: number | undefined) {
  if (budgetMiB && process.getBuiltinModule('node:v8').getHeapStatistics().used_heap_size > budgetMiB * 2 ** 20)
    throw new Error(exceeded(budgetMiB));
}
