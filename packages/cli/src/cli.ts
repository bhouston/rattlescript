#!/usr/bin/env node
import { fork } from 'node:child_process';
import { once } from 'node:events';
import type { Outcome, Update } from './recovery.js';

// Keep the verifier's heap separate. A fatal V8 allocation failure cannot run a catch or finally.
const worker = new URL(import.meta.url.endsWith('.ts') ? 'cli-worker.ts' : 'cli-worker.js', import.meta.url);
// Limit the whole V8 heap by default. Keep explicit Node limits, including those of large studies.
const heapOption = /(?:^|[\s"])--max[-_](?:heap|old[-_]space)[-_]size(?:[-_]percentage)?(?:=|[\s"]|$)/;
const configured =
  process.execArgv.some((arg) => heapOption.test(arg)) || heapOption.test(process.env.NODE_OPTIONS ?? '');
const child = fork(worker, process.argv.slice(2), {
  // The supervisor owns piped stdin. Windows cannot attach two readers to the same pipe.
  stdio: [process.platform === 'win32' && !process.stdin.isTTY ? 'ignore' : 'inherit', 'inherit', 'inherit', 'ipc'],
  execArgv: configured ? process.execArgv : [...process.execArgv, '--max-heap-size=1024'],
});
const outcomes: Outcome[] = [];
let error: string | undefined;
let json: boolean | undefined;
child.on('message', (update: Update) => {
  if ('error' in update) error = update.error;
  else if ('name' in update) outcomes.push(update);
  else {
    error = undefined;
    outcomes.length = 0;
    json = 'json' in update ? update.json : undefined;
  }
});
// On Windows kill('SIGINT') terminates Node without letting watch return its last status.
process.once('SIGINT', () => {
  if (process.platform === 'win32' && child.connected) child.send('SIGINT');
  else child.kill('SIGINT');
});
process.once('SIGTERM', () => child.kill('SIGTERM'));
const [status, signal] = (await once(child, 'close')) as [number | null, NodeJS.Signals | null];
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
