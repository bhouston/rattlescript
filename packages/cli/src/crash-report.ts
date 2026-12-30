import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// The public key can only send events, so it is safe to publish.
const dsn = 'https://6c96232a8a6ee89c5dc6d1a55ab60ffc@o4508898407481344.ingest.us.sentry.io/4512688110239744';
const { version } = createRequire(import.meta.url)('../package.json');

const slashes = (path: string) => path.replaceAll('\\', '/');
// The folder with the packages: `packages` in the repository, or `node_modules` in an installation.
const packages = slashes(resolve(import.meta.dirname, '../..')) + '/';
const installed = /.*\/node_modules\/((?:verifyscript|@verifyscript\/[\w-]+|typescript|z3-solver)\/.+)/;

/** The path of a file of VerifyScript, TypeScript or Z3 from the name of its package, or nothing for another file. */
function ownPath(path: string) {
  const match = installed.exec(path);
  if (match) return match[1];
  if (!path.includes('/node_modules/') && path.startsWith(packages)) return path.slice(packages.length);
}

const frameLine = /^\s+at (?:async )?(?:(.+?) (?:\[as .+\] )?\()?((?:file:\/\/|\/|[A-Za-z]:\\).+):(\d+):(\d+)\)?$/;

/** The frames of a stack, innermost first. The frame of another file is undefined. */
function framesOf({ stack = '', message }: Error) {
  // The message can contain text of the user, so do not look for frames in it.
  const trace = stack.slice(stack.indexOf(message) + message.length);
  return trace.split('\n').flatMap((text) => {
    const [, name, location, line, column] = frameLine.exec(text) ?? [];
    if (!location) return [];
    const path = location.startsWith('file:') ? fileURLToPath(location) : location;
    const filename = ownPath(slashes(path));
    if (!filename) return [undefined];
    let source: string | undefined;
    try {
      source = readFileSync(path, 'utf8').split('\n')[Number(line) - 1];
    } catch {
      return [undefined];
    }
    return {
      filename,
      function: name,
      lineno: Number(line),
      colno: Number(column),
      context_line: source?.slice(0, 200),
      in_app: !/^(?:typescript|z3-solver)\//.test(filename),
    };
  });
}

// A message can quote a name or a value of the checked program, so send only these known parts.
const phrases = [
  'Cannot read properties of undefined',
  'Cannot read properties of null',
  'Cannot set properties of undefined',
  'Cannot set properties of null',
  'Cannot destructure property',
  'Cannot mix BigInt and other types',
  'Cannot convert a BigInt value to a number',
  'cannot be converted to a BigInt',
  'before initialization',
  'is not a constructor',
  'is not a function',
  'is not defined',
  'is not iterable',
  'Maximum call stack size exceeded',
  'Maximum BigInt size exceeded',
  'Invalid array length',
  'Invalid string length',
  'Map maximum size exceeded',
  'Set maximum size exceeded',
  'memory access out of bounds',
  'unreachable',
  'Debug Failure',
];

/**
 * The Sentry event for a crash of VerifyScript, or nothing for an error that is meant for the user.
 * It has no text of the checked program and no path outside of the packages of VerifyScript.
 */
export function crashEvent(error: unknown) {
  if (!(error instanceof Error)) return;
  const frames = framesOf(error);
  const [thrower] = frames;
  // Code of the user can throw too, and a fixture for `explore-aliases` can be wrong.
  if (!thrower || frames.some((frame) => frame && /\/explore-aliases\.[jt]s$/.test(frame.filename))) return;
  const type = [TypeError, RangeError, ReferenceError, WebAssembly.RuntimeError].find((e) => error instanceof e)?.name;
  // VerifyScript reports wrong options and files with a plain Error. TypeScript and Z3 do not.
  if (!type && thrower.in_app) return;
  return {
    event_id: randomUUID().replaceAll('-', ''),
    timestamp: Date.now() / 1000,
    platform: 'node',
    level: 'fatal',
    release: 'verifyscript@' + version,
    sdk: { name: 'verifyscript', version, settings: { infer_ip: 'never' } },
    contexts: { runtime: { name: 'node', version: process.version }, os: { name: process.platform } },
    exception: {
      values: [
        {
          type: type ?? 'Error',
          value: phrases.find((phrase) => error.message.includes(phrase)) ?? 'Message withheld',
          stacktrace: { frames: frames.filter((frame) => frame !== undefined).toReversed() },
        },
      ],
    },
  };
}

async function send(event: NonNullable<ReturnType<typeof crashEvent>>) {
  const { origin, pathname, username } = new URL(dsn);
  try {
    const response = await fetch(`${origin}/api${pathname}/envelope/?sentry_version=7&sentry_key=${username}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-sentry-envelope' },
      body: [{ event_id: event.event_id, sent_at: new Date().toISOString() }, { type: 'event' }, event]
        .map((part) => JSON.stringify(part))
        .join('\n'),
      signal: AbortSignal.timeout(3000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

// ponytail: only errors that reach the CLI. Add a process handler if Z3 turns out to fail outside of a call.
/** Print an error. For a crash of VerifyScript, also send a report if the user turned that on, or say how to. */
export async function printError(error: unknown) {
  console.error(error instanceof Error ? error.message : error);
  const event = crashEvent(error);
  if (!event) return;
  console.error('This is a bug in VerifyScript. Please report it at https://github.com/bhouston/verifyscript/issues');
  if (process.env.VERIFYSCRIPT_CRASH_REPORTS !== '1')
    console.error('Set VERIFYSCRIPT_CRASH_REPORTS=1 to send crash reports, without your code or file paths');
  else console.error((await send(event)) ? `Sent crash report ${event.event_id}` : 'Could not send a crash report');
}
