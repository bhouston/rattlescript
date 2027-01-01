#!/usr/bin/env node
import { fork } from 'node:child_process';
import { once } from 'node:events';
import type { Outcome, Update } from './recovery.js';

// Keep the verifier's heap separate. A fatal V8 allocation failure cannot run a catch or finally.
const worker = new URL(import.meta.url.endsWith('.ts') ? 'cli-worker.ts' : 'cli-worker.js', import.meta.url);
const child = fork(worker, process.argv.slice(2));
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
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => child.kill(signal));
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
