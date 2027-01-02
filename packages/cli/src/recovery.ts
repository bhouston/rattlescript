import type { Options, Project, Report } from '@verifyscript/core';
import { checkHeap } from './heap.js';
import type { Settings } from './load-config.js';

export type Outcome = Parameters<NonNullable<Options['onProgress']>>[0];
export type BatchPlan = { project: Project; declarations: string[]; units: string[][]; failFast: boolean };
export type UnitResult = { report: Report; code: number };
export type Startup = {
  fixedHeap: boolean;
  budgetMiB?: number;
  stderrTTY?: boolean;
  group?: boolean;
  settings?: Settings;
  batchPlan?: BatchPlan;
};
export type HeapRequest = { limitMiB: number; settings: Settings };
export type Update =
  | { unit: UnitResult }
  | HeapRequest
  | { json: boolean }
  | Outcome
  | { done: true }
  | { error: string };

// Only the executable has a supervisor. Never send project data to an unrelated IPC channel.
export const recovery: { startup?: Startup; report?: (data: Report) => void; send?: (update: Update) => void } = {};

export function monitor(options: Options, json: boolean) {
  const send = recovery.send;
  if (!send) return;
  const start = () => send({ json });
  start();
  options.onAttemptProgress = (event) => {
    if (event.status !== 'checking') send(event);
    checkHeap(recovery.startup?.budgetMiB);
  };
  options.onFrameRetry = start;
}
