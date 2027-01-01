import type { Options } from '@verifyscript/core';

export type Outcome = Parameters<NonNullable<Options['onProgress']>>[0];
export type Update = { json: boolean } | Outcome | { done: true } | { error: string };

// Only the executable has a supervisor. Never send project data to an unrelated IPC channel.
export const recovery: { send?: (update: Update) => void } = {};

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
