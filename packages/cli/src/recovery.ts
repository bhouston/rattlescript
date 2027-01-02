import type { Options } from '@verifyscript/core';
import type { Settings } from './load-config.js';

export type Outcome = Parameters<NonNullable<Options['onProgress']>>[0];
export type Startup = { fixedHeap: boolean; group?: boolean; settings?: Settings };
export type HeapRequest = { limitMiB: number; settings: Settings };
export type Update = HeapRequest | { json: boolean } | Outcome | { done: true } | { error: string };

// Only the executable has a supervisor. Never send project data to an unrelated IPC channel.
export const recovery: { startup?: Startup; send?: (update: Update) => void } = {};

export function monitor(options: Options, json: boolean) {
  const send = recovery.send;
  if (!send) return;
  const start = () => send({ json });
  start();
  options.onAttemptProgress = (event) => {
    if (event.status !== 'checking') send(event);
  };
  options.onFrameRetry = start;
}
