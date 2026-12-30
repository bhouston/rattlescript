import { shrinkReplay } from './replay-shrink.js';
import type { Diagnostic, Report } from '@verifyscript/ir';
import { renderInputs } from '@verifyscript/ir';
import { analyze } from './pipeline.js';
import type { replayPlan } from './regression.js';
import type { Options } from './verify.js';

/** The original diagnostic remains authoritative, including when the run cannot reproduce it. */
export type ReplayObservation =
  | {
      /** Whether the actual return value violated the failed clause. */
      status: 'confirmed' | 'not-reproduced';
      /** Node's display of the returned value, preserving bigint and negative zero. */
      actual: string;
      /** A smaller call confirmed against the same failed clause, if one was found. */
      shrink?: {
        /** JavaScript call with the original arguments. */
        original: string;
        /** JavaScript call with the reduced arguments. */
        reduced: string;
        /** Returned value for the reduced call. */
        actual: string;
        /** Number of additional candidate calls attempted. */
        attempts: number;
      };
    }
  | {
      /** The input was outside the contract or the child exceeded its time limit. */
      status: 'precondition-failed' | 'timeout';
    }
  | {
      /** Unsupported replay, harness failure or an exception from the function. */
      status: 'skipped' | 'error' | 'threw';
      /** Skip code or the error observed during execution. */
      reason: string;
    };

export interface ReplayReport extends Report {
  /** One observation per diagnostic, in the same order. */
  replays: (ReplayObservation & {
    /** Zero-based index in the report's diagnostics. */
    diagnostic: number;
  })[];
}

type Plan = ReturnType<typeof replayPlan>;

/** The child runs with the user's permissions. File descriptor 3 keeps the report separate from project output. */
export function replayCounterexample(file: string, plan: Plan, timeout: number): ReplayObservation {
  const deadline = performance.now() + timeout;
  const original = observe(file, plan, timeout);
  if (original.status !== 'confirmed' || plan.reason !== undefined || !plan.shrinkable || !plan.structured)
    return original;
  const smaller = shrinkReplay(plan.structured, (structured) => {
    const remaining = Math.floor(deadline - performance.now());
    if (remaining < 1) return { status: 'timeout' };
    return observe(file, { ...plan, structured }, remaining);
  });
  if (!smaller) return original;
  const call = (args: string) => plan.name + '(' + (args.startsWith('[') ? args.slice(1, -1) : '...' + args) + ')';
  return {
    ...original,
    shrink: {
      original: call(renderInputs(plan.structured)),
      reduced: call(renderInputs(smaller.inputs)),
      actual: smaller.actual,
      attempts: smaller.attempts,
    },
  };
}

function observe(file: string, plan: Plan, timeout: number): ReplayObservation {
  if (plan.reason !== undefined) return { status: 'skipped', reason: plan.reason };
  const { pathToFileURL } = process.getBuiltinModule('node:url');
  const input = `
import { writeFileSync } from 'node:fs';
import { inspect } from 'node:util';
const inputs = ${plan.structured ? renderInputs(plan.structured) : '[]'};
function observe(subject) {
  ${plan.setup ?? ''}
  if (!(${plan.guard})) return { status: 'precondition-failed' };
  let result;
  try {
    result = subject${plan.setup === undefined ? '' : '.call'}(${plan.args});
  } catch (error) {
    return { status: error instanceof ReferenceError ? 'error' : 'threw', reason: String(error) };
  }
  return {
    status: (${plan.check}) ? 'not-reproduced' : 'confirmed',
    actual: inspect(result, { customInspect: false, colors: false })
  };
}
try {
  const module = await import(${JSON.stringify(pathToFileURL(file).href)});
  const subject = ${JSON.stringify(plan.path)}.reduce((value, key) => value?.[key], module);
  if (typeof subject !== 'function') throw new Error('Missing function export');
  if (${plan.code === undefined ? `${plan.path[0] === 'default'} && subject.name !== ${JSON.stringify(plan.name)}` : `Function.prototype.toString.call(subject) !== ${JSON.stringify(plan.code)}`})
    throw new Error('The module exports another function');
  writeFileSync(3, JSON.stringify(observe(subject)));
} catch (error) {
  writeFileSync(3, JSON.stringify({ status: 'error', reason: String(error) }));
}
`;
  // Load Node's process runner only for explicit replays. The static verifier also runs in the browser.
  const { spawnSync } = process.getBuiltinModule('node:child_process');
  const child = spawnSync(process.execPath, ['--experimental-strip-types', '--input-type=module'], {
    input,
    timeout,
    killSignal: 'SIGKILL',
    stdio: ['pipe', 'ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
  });
  if (child.error && 'code' in child.error && child.error.code === 'ETIMEDOUT') return { status: 'timeout' };
  if (child.error) return { status: 'error', reason: child.error.message };
  const data = child.output[3];
  if (child.status !== 0 || !data) return { status: 'error', reason: child.stderr || 'No replay result' };
  try {
    return JSON.parse(data) as ReplayObservation;
  } catch {
    return { status: 'error', reason: 'Invalid replay result' };
  }
}

/**
 * Verify, then execute each reproducible postcondition failure in a separate Node process.
 * Only use on trusted source and dependencies. The timeout is in milliseconds per diagnostic.
 */
export async function verifyWithReplay(paths: string[], config: Options = {}, timeout = 5000): Promise<ReplayReport> {
  if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 2147483647)
    throw new Error('Expected a replay timeout between 1 and 2147483647 milliseconds');
  const replay = new Map<Diagnostic, Plan>();
  const { outputs: _, ...report } = await analyze(paths, false, config, { replay });
  const replays = report.diagnostics.map((d, diagnostic) => ({
    diagnostic,
    ...replayCounterexample(d.file, replay.get(d) ?? { reason: 'unsupported-diagnostic' }, timeout),
  }));
  return { ...report, replays };
}
