// Functions that return an Error or the result of exec, and the message of an Error.
import { expect, test } from 'vitest';
import { checker } from './adversarial-helpers.js';

const check = checker('verifyscript-error-results-');
const run = (claim: string, code: string) => check(`/** @ensures ${claim} */\nexport ${code}`, {}, 'ts');

test.each([
  ["result.message === 'Aborted'", "function f(): Error { return new Error('Aborted'); }"],
  [
    'result instanceof RangeError && result.message === text',
    'function f(text: string): Error { return new RangeError(text); }',
  ],
  [
    "result === null ? text === '' : result.message === text",
    "function f(text: string): Error | null { return text === '' ? null : new Error(text); }",
  ],
  ['true', 'function f(): Error { return new Error(); }'],
  [
    'implies(!(error instanceof Error), !result)',
    "function f(error: unknown): boolean { return error instanceof Error && error.message !== ''; }",
  ],
  [
    'result === null || result !== null',
    'function f(text: string): RegExpExecArray | null { return /[.!?]/.exec(text); }',
  ],
  [
    '(result === null) === !/[.!?]/.test(text)',
    'const f = (text: string): RegExpMatchArray | null => text.match(/[.!?]/);',
  ],
  [
    "text.includes('a') || result === null",
    'function f(text: string): RegExpExecArray | null { return LETTER.exec(text); }\nconst LETTER = /a/g;',
  ],
])('proves %s for %s', async (claim, code) => {
  const report = await run(claim, code);
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toEqual(['f']);
});

test('a caller reads the message of a result', async () => {
  const report = await check(
    `/** @ensures result.message === text */
export function made(text: string): Error { return new Error(text); }
/** @ensures result === 'a' */
export function f(): string { const error = made('a'); return error.message; }
/** @ensures result === 'b' */
export function wrong(): string { const error = made('a'); return error.message; }`,
    {},
    'ts',
  );
  expect(report.verified).toEqual(['made', 'f']);
  expect(report.diagnostics).toMatchObject([{ message: 'Postcondition failed', line: 5 }]);
});

const post = /^Postcondition failed/;
test.each([
  ["result.message === 'b'", "function f(): Error { return new Error('a'); }", post],
  ['result instanceof RangeError', "function f(): Error { return new Error('a'); }", post],
  [
    "result !== ''",
    "function f(error: unknown): string { return error instanceof Error ? error.message : 'a'; }",
    post,
  ],
  [
    'true',
    'function f(error: unknown): string { return (error as Error).message; }',
    /^The value may not be an Error here/,
  ],
  ['true', "function f(): Error { return { name: 'a', message: 'a' }; }", /^Unsupported expression/],
  ['true', "function f(): Error { return new Error('a', { cause: 1 }); }", /^Create an error with at most a message/],
  // TypeScript also accepts a plain object with a name and a message as an Error.
  ['error instanceof Error', 'function f(error: Error): number { return 1; }', post],
  ['error === null || error instanceof Error', 'function f(error: Error | null): number { return 1; }', post],
  [
    'result',
    'function f(value: unknown): boolean { const is = (error: Error): boolean => error instanceof Error; return is(value as Error); }',
    /./,
  ],
  [
    "result.message === 'a'",
    "function f(): Error { return new Error('a'); }\nexport function g(error: any) { error.message = 'b'; }",
    /^message may be replaced/,
  ],
  ['result === null', 'function f(text: string): RegExpExecArray | null { return /a/.exec(text); }', post],
  ['result !== null', 'function f(text: string): RegExpExecArray | null { return /a/.exec(text); }', post],
  [
    'true',
    'function f(text: string): RegExpMatchArray | null { return text.match(/a/g); }',
    /^With the g flag, match gives an array/,
  ],
  [
    "!text.includes('a') || result !== null",
    'function f(text: string): RegExpExecArray | null { return LETTER.exec(text); }\nconst LETTER = /a/g;',
    post,
  ],
])('refuses %s for %s', async (claim, code, message) => {
  const report = await run(claim, code);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.map((one) => one.message)).toContainEqual(expect.stringMatching(message));
});

test('nothing shows that a trusted function returns an Error', async () => {
  const report = await check(
    "/** @trusted\n * @ensures result instanceof Error */\nexport function f(): Error { return { name: 'a', message: 'a' }; }",
    {},
    'ts',
  );
  expect(report.verified).toEqual([]);
  expect(report.diagnostics).toMatchObject([
    { message: expect.stringMatching(/A trusted function cannot return an Error/) },
  ]);
});
