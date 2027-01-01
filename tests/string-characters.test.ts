import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
import { expectProofPair, type Pair } from './proof-pair.js';

const hex = "'0123456789abcdef'";

test.each<Pair & { title: string }>([
  {
    title: 'a character between both ends of a range is one of that range',
    source: `/** @requires c.length === 1
 * @ensures target: result === /^[0-9A-Fa-f]$/.test(c) */
export function subject(c: string): boolean {
  return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F');
}`,
    property: 'result === /^[0-9A-Fa-f]$/.test(c)',
    replacement: 'result === /^[0-9a-f]$/.test(c)',
    witness: { $result: 'true' },
  },
  {
    title: 'a longer text that starts with the upper end is above it',
    source: `/** @ensures target: result === (s === '' || s === '9' || s.charCodeAt(0) < 57) */
export function subject(s: string): boolean { return s <= '9'; }`,
    property: "result === (s === '' || s === '9' || s.charCodeAt(0) < 57)",
    replacement: "result === (s === '' || s.charCodeAt(0) <= 57)",
    witness: { $result: 'false' },
  },
  {
    title: 'the unit on the left side',
    source: `/** @requires s.length > 0
 * @ensures target: result === (s.charCodeAt(0) > 97 || (s[0] === 'a' && s.length > 1)) */
export function subject(s: string): boolean { return 'a' < s; }`,
    property: "result === (s.charCodeAt(0) > 97 || (s[0] === 'a' && s.length > 1))",
    replacement: 'result === s.charCodeAt(0) > 97',
    witness: { $result: 'true' },
  },
  {
    title: 'a character that a pattern allows occurs in a constant text',
    source: `const ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz';
/** @requires /^[0-9a-z]$/.test(token)
 * @ensures target: 0 <= result && result < 36 */
export function subject(token: string): number { return ALPHABET.indexOf(token[0]); }`,
    property: '0 <= result && result < 36',
    replacement: '0 < result && result < 36',
    witness: { token: '"0"', $result: '0' },
  },
  {
    title: 'a text with other characters does not occur in it',
    source: `/** @ensures target: implies(result, /^[abc]*$/.test(s)) */
export function subject(s: string): boolean { return 'abc'.includes(s); }`,
    property: 'implies(result, /^[abc]*$/.test(s))',
    replacement: 'implies(result, /^[abc]$/.test(s))',
    witness: { $result: 'true' },
  },
  {
    title: 'the first segment excludes its separator even if there is no match',
    source: `/** @requires separator.length === 1
 * @ensures target: !result.includes(separator) */
export function subject(path: string, separator: string): string {
  const cut = path.indexOf(separator);
  return cut === -1 ? path : path.slice(0, cut);
}`,
    property: '!result.includes(separator)',
    replacement: '!result.includes(separator) && result.length < path.length',
    witness: {},
  },
  {
    title: 'an empty needle still occurs before the first match',
    source: `/** @ensures target: result === (needle.length === 0) */
export function subject(s: string, needle: string): boolean {
  return s.slice(0, s.indexOf(needle)).includes(needle);
}`,
    property: 'result === (needle.length === 0)',
    replacement: '!result',
    witness: { needle: '""' },
  },
  {
    title: 'searching past the first character can skip a match',
    source: `/** @requires s === 'aa'
 * @ensures target: result */
export function subject(s: string): boolean {
  return s.slice(0, s.indexOf('a', 1)).includes('a');
}`,
    property: 'result',
    replacement: '!result',
    witness: { s: '"aa"' },
  },
  {
    title: 'the text occurs at the result of indexOf',
    source: `/** @ensures target: result === -1 || (result >= 1 && text.startsWith('b/', result)) */
export function subject(text: string): number { return text.indexOf('b/', 1); }`,
    property: "result === -1 || (result >= 1 && text.startsWith('b/', result))",
    replacement: "result === -1 || text.startsWith('b/')",
    witness: {},
  },
  {
    title: 'keeping the host or slicing off its port always returns a prefix',
    source: `/** @requires host.length > 0
 * @ensures target: host.startsWith(result) */
export function subject(host: string): string {
  if (host[0] === '[') return host.slice(0, host.indexOf(']') + 1);
  const port = host.indexOf(':');
  return port === -1 ? host : host.slice(0, port);
}`,
    property: 'host.startsWith(result)',
    replacement: "host.startsWith(result) && (host !== 'x' || result.length < host.length)",
    witness: { host: '"x"' },
  },
  {
    title: 'both choices have to be prefixes',
    source: `/** @ensures target: s.startsWith(result) */
export function subject(s: string, keep: boolean): string {
  return keep ? s : s.slice(0, 1);
}`,
    property: 's.startsWith(result)',
    replacement: "s.startsWith(keep ? result : 'a')",
    witness: { keep: 'false' },
  },
  {
    title: 'a slice up to an unsigned index is a prefix',
    source: `/** @ensures target: key.startsWith(result) */
export const subject = (key: string) => key.slice(0, key.indexOf('@') >>> 0);`,
    property: 'key.startsWith(result)',
    replacement: 'key.startsWith(result) && result.length < key.length',
    witness: {},
  },
])('$title', async (pair) => {
  await expectProofPair(pair);
});

test('the lower case of a sum keeps the length if each character comes from a constant ASCII text', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'verifyscript-characters-'));
  try {
    const file = join(dir, 'lower.ts');
    writeFileSync(
      file,
      `/** @requires a.length === 2 && ${hex}.includes(a.charAt(0)) && ${hex}.includes(a.charAt(1))
 * @requires b.length === 1 && ${hex}.includes(b.charAt(0))
 * @ensures result.length === 3 */
export function known(a: string, b: string): string { return (a + b).toLowerCase(); }
/** @requires a.length === 2 && ${hex}.includes(a.charAt(0))
 * @ensures result.length === 3 */
export function unknown(a: string): string { return (a + '-').toLowerCase(); }`,
    );
    const { verified, diagnostics } = await verify([file]);
    expect(verified).toEqual(['known']);
    expect(diagnostics.map((d) => d.message)).toEqual(['Postcondition failed']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
