import { milliseconds } from '../quantities.js';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineCommand } from 'yargs-file-commands';
import { verify } from '@verifyscript/core';
import { expandGlobs } from '../cli-shared.js';
import { plans, type Plan } from '../test-plan.js';

interface Observation {
  status: 'passed' | 'failed' | 'threw' | 'timeout' | 'skipped' | 'complete';
  input?: string;
  count?: number;
  reason?: string;
  actual?: string;
  clause?: string;
}

function execute(plan: Plan, seed: number, inputs: number, timeout: number) {
  const worker = fileURLToPath(
    new URL('../test-worker.' + (import.meta.url.endsWith('.ts') ? 'ts' : 'js'), import.meta.url),
  );
  const child = spawnSync(process.execPath, ['--experimental-strip-types', worker], {
    input: JSON.stringify({ plan, seed, inputs }),
    timeout,
    killSignal: 'SIGKILL',
    stdio: ['pipe', 'ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });
  const observations: Observation[] = [];
  let input: string | undefined;
  for (const line of (child.output[3] ?? '').split('\n').slice(0, -1)) {
    const event = JSON.parse(line) as Observation | { input: string };
    if (event.input) input = event.input;
    if ('status' in event) observations.push({ ...event, input: event.status === 'complete' ? undefined : input });
  }
  if (child.error && 'code' in child.error && child.error.code === 'ETIMEDOUT')
    observations.push({ status: 'timeout', input });
  else if (child.error || child.status !== 0 || !observations.length || observations.at(-1)?.status === 'passed')
    observations.push({
      status: 'skipped',
      reason: child.error?.message || child.stderr || 'incomplete worker report',
    });
  return observations;
}

export const command = defineCommand({
  command: 'test [files..]',
  describe: 'Run exported functions on generated inputs in Node. Only use with trusted code',
  builder: (parser) =>
    parser
      .positional('files', {
        type: 'string',
        array: true,
        default: [] as string[],
        describe: 'Trusted JavaScript or TypeScript files or globs',
      })
      .options({
        seed: { type: 'number', default: 114, requiresArg: true, describe: 'Random input seed' },
        inputs: { type: 'number', default: 100, requiresArg: true, describe: 'Number of valid calls per function' },
        timeout: {
          type: 'string',
          default: '5s',
          requiresArg: true,
          describe: 'Time limit in seconds or ms per function',
        },
        json: { type: 'boolean', describe: 'Print inputs, outcomes and skip reasons as JSON' },
      } as const),
  async handler({ files, seed, inputs, timeout: duration, json }) {
    const timeout = milliseconds(duration);
    if (!files.length) throw new Error('Provide at least one trusted source file');
    if (!Number.isSafeInteger(seed) || !Number.isSafeInteger(inputs) || inputs < 1)
      throw new Error('Expected an integer seed and positive integer inputs');
    const results = [];
    let tested = 0,
      failed = 0,
      skipped = 0,
      verified = 0;
    for (const file of expandGlobs(files)) {
      let proofs: string[] | undefined;
      for (const plan of plans(resolve(file))) {
        const observations: Observation[] =
          'reason' in plan ? [{ status: 'skipped', reason: plan.reason }] : execute(plan, seed, inputs, timeout);
        const last = observations.at(-1)!;
        let possibleWrongProof = false;
        let message;
        if (last.status === 'skipped') {
          skipped++;
          message = 'skipped: ' + last.reason;
        } else {
          tested++;
          if (last.status === 'complete') message = 'no failure in ' + last.count + ' inputs';
          else {
            failed++;
            if (last.status !== 'timeout') {
              proofs ??= await verify([plan.file])
                .then((r) => r.verified)
                .catch(() => []);
              possibleWrongProof = 'local' in plan && proofs.includes(plan.local);
              if (possibleWrongProof) verified++;
            }
            message = [
              possibleWrongProof ? 'possible wrong proof' : '',
              last.status,
              last.input,
              last.clause && '@ensures ' + last.clause,
              last.actual && 'result = ' + last.actual,
              last.reason,
            ]
              .filter(Boolean)
              .join(' ');
          }
        }
        results.push({ file, name: plan.name, status: last.status, possibleWrongProof, observations });
        if (!json) console.log(plan.name + '  ' + message + '  seed ' + seed);
      }
    }
    const summary = { tested, failed, skipped, verifiedAmongFailures: verified };
    if (json) console.log(JSON.stringify({ seed, results, summary }, null, 2));
    else console.log(tested + ' tested, ' + failed + ' failed, ' + skipped + ' skipped');
    if (failed) process.exitCode = 1;
  },
});
