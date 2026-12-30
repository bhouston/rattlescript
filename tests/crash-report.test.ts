import { afterEach, expect, test, vi } from 'vitest';
import ts from 'typescript';
import { projectOf, printReport } from '../packages/cli/src/cli-shared.js';
import { crashEvent } from '../packages/cli/src/crash-report.js';
import { exploreAliases } from '../packages/cli/src/explore-aliases.js';
import { runCli } from '../packages/cli/src/run.js';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function thrown(action: () => unknown) {
  try {
    action();
  } catch (error) {
    return error as Error;
  }
  throw new Error('Expected an error');
}
// A wrong report makes the CLI itself fail.
const crash = () => thrown(() => printReport({ verified: undefined } as never));

test('describes a crash with files of VerifyScript only', () => {
  const event = crashEvent(crash())!;
  const [{ type, value, stacktrace }] = event.exception.values as [(typeof event.exception.values)[number]];
  expect({ type, value }).toEqual({ type: 'TypeError', value: 'Cannot read properties of undefined' });
  // This test is a caller, and the report leaves it out.
  expect(stacktrace.frames.map((frame) => frame.filename)).toEqual(['cli/src/cli-shared.ts']);
  expect(stacktrace.frames[0]).toMatchObject({ function: 'printReport', in_app: true });
  expect(JSON.stringify(event)).not.toContain(process.cwd());
});

test('withholds text and paths of the user', () => {
  const error = crash();
  const { stack, message } = error;
  const secret = 'secretName\n    at secretCall (/home/me/node_modules/typescript/secret.ts:1:1)';
  error.message = `Cannot read properties of undefined (reading '${secret}')`;
  error.stack =
    stack!.replace(message, () => error.message) +
    '\n    at secretFn (/home/me/secret/packages/cli/src/a.ts:1:2)' +
    '\n    at Object.run [as secretKey] (/home/me/node_modules/typescript/secret.js:3:4)' +
    '\n    at async file:///home/me/secret.js:5:6';
  expect(JSON.stringify(crashEvent(error))).not.toMatch(/secret|home/);
  error.message = 'secretName';
  expect(crashEvent(error)!.exception.values[0]!.value).toBe('Message withheld');
});

test('ignores errors that are meant for the user or come from code of the user', () => {
  const missing = thrown(() => projectOf({ files: [], project: '/missing/tsconfig.json' } as never));
  expect(missing.message).toContain('does not exist');
  expect(crashEvent(missing)).toBeUndefined();
  expect(crashEvent(new TypeError('thrown by this test'))).toBeUndefined();
  expect(crashEvent(thrown(() => exploreAliases({} as never)))).toBeUndefined();
  expect(crashEvent('text')).toBeUndefined();
});

test('reports any error of TypeScript', () => {
  const event = crashEvent(thrown(() => ts.factory.createToken(-1 as never)))!;
  const [{ type, value, stacktrace }] = event.exception.values as [(typeof event.exception.values)[number]];
  expect({ type, value }).toEqual({ type: 'Error', value: 'Debug Failure' });
  expect(stacktrace.frames.at(-1)).toMatchObject({ filename: 'typescript/lib/typescript.js', in_app: false });
});

async function run(error: Error) {
  const { exitCode } = process;
  const lines: unknown[] = [];
  vi.spyOn(console, 'error').mockImplementation((line) => void lines.push(line));
  await runCli([], () => Promise.reject(error));
  expect(process.exitCode).toBe(2);
  process.exitCode = exitCode;
  return lines.join('\n');
}

test('sends nothing unless the user turns reports on', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  for (const value of [undefined, '', '0']) {
    vi.stubEnv('VERIFYSCRIPT_CRASH_REPORTS', value);
    expect(await run(crash())).toContain('Set VERIFYSCRIPT_CRASH_REPORTS=1');
  }
  vi.stubEnv('VERIFYSCRIPT_CRASH_REPORTS', '1');
  expect(await run(new Error('Wrong option'))).toBe('Wrong option');
  expect(fetch).not.toHaveBeenCalled();
});

test('sends one envelope and survives a failure to send', async () => {
  vi.stubEnv('VERIFYSCRIPT_CRASH_REPORTS', '1');
  const fetch = vi.fn(async (_url: string, _init: { body: string }) => ({ ok: true }));
  vi.stubGlobal('fetch', fetch);
  const output = await run(crash());
  const [url, { body }] = fetch.mock.calls[0]!;
  expect(url).toMatch(/^https:\/\/\w+\.ingest\.us\.sentry\.io\/api\/\d+\/envelope\/\?/);
  const [header, item, event] = body.split('\n').map((line) => JSON.parse(line));
  expect(item).toEqual({ type: 'event' });
  expect(event.event_id).toBe(header.event_id);
  expect(output).toContain('Sent crash report ' + header.event_id);
  fetch.mockRejectedValueOnce(new Error('offline'));
  expect(await run(crash())).toContain('Could not send a crash report');
  expect(fetch).toHaveBeenCalledTimes(2);
});
