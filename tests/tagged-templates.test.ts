import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-tagged-templates-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

async function check(source: string, name = 'tag.ts') {
  const path = join(dir, name);
  writeFileSync(path, source);
  const { verified, diagnostics } = await verify([path]);
  return { verified, messages: diagnostics.map((d) => d.message).join('\n') };
}

const tags = `import type { int } from '@verifyscript/core';
function join(strings: TemplateStringsArray, ...values: int[]): string {
  return strings.reduce((text, part, i) => text + part + (values[i] ?? ''), '');
}
/** @ensures result === strings.length * 10 + values.length */
function sizes(strings: TemplateStringsArray, ...values: number[]): number {
  return strings.length * 10 + values.length;
}
/** @ensures result === (strings[0] ?? '') + x + (strings[1] ?? '') */
function wrap(strings: TemplateStringsArray, x: string): string {
  return (strings[0] ?? '') + x + (strings[1] ?? '');
}
/** @ensures result === (strings[0] ?? '') */
function first(strings: TemplateStringsArray): string {
  return strings[0] ?? '';
}
/** @requires x > 0
 * @ensures result === x */
function positive(strings: TemplateStringsArray, x: number): number {
  return x;
}
/** @ensures result === 0 || result === 1 */
function bit(strings: TemplateStringsArray, x: 0 | 1): number {
  return x;
}
function length(strings: TemplateStringsArray, xs: readonly number[]): number {
  return xs.length;
}
function anything(strings: unknown): boolean {
  return typeof strings === 'string';
}
`;
const all = ['join', 'sizes', 'wrap', 'first', 'positive', 'bit', 'length', 'anything'];

test('calls a function with a tagged template', async () => {
  const result = await check(`${tags}
/** @ensures text: result.length >= 0 */
export function path(x: int): string { return join\`M \${x}\`; }
/** @ensures result === 32 */
export function two(x: number): number { return sizes\`\${x}\${x + 1}\`; }
/** @ensures result === 10 */
export function none(): number { return sizes\`a\`; }
/** @ensures result === '<' + x + '>' */
export function wrapped(x: string): string { return wrap\`<\${x}>\`; }
/** @ensures result === 'a\\n\\u0041$' */
export function escaped(): string { return first\`a\\n\\u0041\\$\`; }
/** @requires x > 1
 * @ensures result === x - 1 */
export function needs(x: number): number { return positive\`\${x - 1}\`; }
`);
  expect(result).toEqual({
    verified: [...all, 'path', 'two', 'none', 'wrapped', 'escaped', 'needs'],
    messages: '',
  });
});

test.each([
  ['another text', 'string', 'x: string', 'wrap`<${x}`', "result === '<' + x + '>'", 'Postcondition failed'],
  ['another number of texts', 'number', 'x: number', 'sizes`${x}`', 'result === 11', 'Postcondition failed'],
  ['a text without a contract', 'string', 'x: int', 'join`M ${x}`', "result !== ''", 'Postcondition failed'],
  ['a value outside a precondition', 'number', 'x: number', 'positive`${x}`', 'true', 'Precondition failed'],
  [
    'a value outside its type',
    'number',
    'x: number',
    'bit`${x as 0 | 1}`',
    'true',
    'can be something other than 0 or 1',
  ],
  ['an escape without a text', 'string', '', 'first`\\unicode`', 'true', 'This escape in a tagged template'],
  ['an array', 'number', 'xs: readonly number[]', 'length`${xs}`', 'true', 'can take only its texts and scalars'],
  ['a tag without texts', 'boolean', '', 'anything`a`', 'result', 'has to be a TemplateStringsArray'],
  [
    'a bound tag',
    'string',
    '',
    'String.raw.bind(String)`a`',
    'true',
    'has to be the name of a function that is checked',
  ],
])('refuses %s', async (_, type, params, call, ensures, message) => {
  const { verified, messages } = await check(
    `${tags}\n/** @ensures ${ensures} */\nexport function f(${params}): ${type} { return ${call}; }\n`,
  );
  expect(verified).toEqual(all);
  expect(messages).toContain(message);
});

test('refuses the texts before their escapes', async () => {
  const { messages } = await check(
    'export function raw(strings: TemplateStringsArray): number { return strings.raw.length; }\n',
  );
  expect(messages).not.toBe('');
});

test('calls a tag in JavaScript', async () => {
  const source = (text: string) => `/**
 * @param {TemplateStringsArray} strings
 * @param {string} x
 * @returns {string}
 * @ensures result === (strings[0] ?? '') + x
 */
function tag(strings, x) { return (strings[0] ?? '') + x; }
/**
 * @param {string} x
 * @returns {string}
 * @ensures result === '<' + x
 */
export function f(x) { return tag\`${text}\${x}\`; }
`;
  expect(await check(source('<'), 'tag.js')).toEqual({ verified: ['tag', 'f'], messages: '' });
  expect((await check(source('>'), 'tag.js')).messages).toContain('Postcondition failed');
});

test('a fallback of another type counts for an element that can be missing', async () => {
  const text = (ensures: string) =>
    check(`/** @requires xs.length === 0
 * @ensures ${ensures} */
export function f(xs: readonly number[]): string { return 'a' + (xs[0] ?? ''); }
`);
  expect(await text("result === 'a'")).toEqual({ verified: ['f'], messages: '' });
  expect((await text("result === 'aundefined'")).messages).toContain('Postcondition failed');
});
