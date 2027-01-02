#!/usr/bin/env node
import { fork } from 'node:child_process';
import { once } from 'node:events';
import type { HeapRequest, Outcome, Update } from './recovery.js';

// Keep the verifier's heap separate. A fatal V8 allocation failure cannot run a catch or finally.
const worker = new URL(import.meta.url.endsWith('.ts') ? 'cli-worker.ts' : 'cli-worker.js', import.meta.url);
// Limit the whole V8 heap by default. Keep explicit Node limits, including those of large studies.
const heapOption = /(?:^|[\s"])--max[-_](?:heap|old[-_]space)[-_]size(?:[-_]percentage)?(?:=|[\s"]|$)/;
const configured =
  process.execArgv.some((arg) => heapOption.test(arg)) || heapOption.test(process.env.NODE_OPTIONS ?? '');
let request: HeapRequest | undefined;
const launch = (heap?: HeapRequest) => {
  const child = fork(worker, process.argv.slice(2), {
    // The supervisor owns piped stdin. Windows cannot attach two readers to the same pipe.
    stdio: [process.platform === 'win32' && !process.stdin.isTTY ? 'ignore' : 'inherit', 'inherit', 'inherit', 'ipc'],
    execArgv: configured ? process.execArgv : [...process.execArgv, `--max-heap-size=${heap?.heapSizeMb ?? 1024}`],
  });
  child.send({ fixedHeap: configured || !!heap, settings: heap?.settings });
  return child;
};
const outcomes: Outcome[] = [];
let error: string | undefined;
let json: boolean | undefined;
let child = launch();
function receive(update: Update) {
  if ('heapSizeMb' in update) {
    request = update;
    return;
  }
  if ('error' in update) error = update.error;
  else if ('name' in update) outcomes.push(update);
  else {
    error = undefined;
    outcomes.length = 0;
    json = 'json' in update ? update.json : undefined;
  }
}
// On Windows kill('SIGINT') terminates Node without letting watch return its last status.
process.once('SIGINT', () => {
  if (process.platform === 'win32' && child.connected) child.send('SIGINT');
  else child.kill('SIGINT');
});
process.once('SIGTERM', () => child.kill('SIGTERM'));
async function finish() {
  child.on('message', receive);
  return (await once(child, 'close')) as [number | null, NodeJS.Signals | null];
}
let [status, signal] = await finish();
if (status === 0 && request && !configured) {
  child = launch(request);
  [status, signal] = await finish();
}
process.exitCode = status ?? 2;
if (json !== undefined) {
  process.exitCode = 2;
  const verified = outcomes.filter((event) => event.status === 'verified').length;
  console.error(
    `Partial results. Verification stopped (${signal ?? 'exit ' + status}). ${verified} verified, ${outcomes.length - verified} failed.`,
  );
  if (json) console.log(JSON.stringify({ complete: false, status, signal, error, outcomes }, null, 2));
  else for (const event of outcomes) console.error('  ' + event.status + ' ' + event.name);
}
