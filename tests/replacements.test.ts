import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { getContext } from '../packages/ir/src/engine.js';
import { compile, verify } from '../packages/core/src/index.js';
import { removedUnit } from '../packages/ir/src/regex.js';
import { replacedMatches } from '../packages/ir/src/string-functions.js';
import { stringLiteral } from '../packages/ir/src/terms.js';
import { expectProofPair } from './proof-pair.js';

// replace and replaceAll whose result is not modeled exactly: the replacement is not a literal or has a `$`, or each
// match of a regular expression is replaced that matches several texts.
const root = mkdtempSync(join(tmpdir(), 'verifyscript-replacements-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let id = 0;
async function check(code: string) {
  const path = join(root, `r${id++}.ts`);
  writeFileSync(path, code);
  const { verified, diagnostics } = await verify([path]);
  return { verified, messages: diagnostics.map((d) => d.message), abstract: diagnostics.map((d) => !!d.abstract) };
}
const print = ([ensures, body]: readonly [string, string, ...unknown[]], k = 0) =>
  `/** @ensures ${ensures} */\nexport function f${k}(s: string, t: string, v: string): string { ${body} }\n`;

const wraps = 'result.startsWith(t) && result.endsWith(v)';
const yes = [
  // wrapAnsi and wrapAnsiBg of es-toolkit.
  [wraps, 'if (s.includes(v)) s = s.replaceAll(v, v + t); return t + s + v;'],
  [wraps, String.raw`if (s.includes('\n')) s = s.replaceAll(/\r?\n/g, match => v + match + t); return t + s + v;`],
  ['s.includes(t) || result === s', 'return s.replaceAll(t, v);'],
  ['s.includes(t) || result === s', "return s.replaceAll(t, '-');"],
  ["s.includes('a') || result === s", "return s.replaceAll('a', '$&$&');"],
  ["s.includes('a') || result === s", 'return s.replaceAll(/a+/g, v);'],
  ["s.includes('a') || result === s", 'return s.replaceAll(/a+/g, (m) => `${v}${m}`);'],
  ['s.includes(t) || result === s', 'return s.replace(t, v);'],
  // Without a `$`, the replacement is the text itself.
  ["v.includes('$') || result === v + s", "return s.replace('', v);"],
  ["result.startsWith('a') && result.endsWith('c')", "return 'abc'.replace('b', v);"],
  ["v.includes('$') || result === 'a' + v + 'c'", "return 'abc'.replace(/b+/, v);"],
  ["!result.includes('$')", "return s.replaceAll('$', '-');"],
  // Each match of a pattern that matches several texts, with a literal.
  ['/\\s/.test(s) || result === s', String.raw`return s.replace(/\s+/g, ' ');`],
  ['result.length <= s.length', String.raw`return s.replace(/\s+/g, ' ');`],
  ["!result.includes(' ') && !result.includes('\\n')", String.raw`return s.replace(/\s+/g, '\t').replace(/\s/g, '');`],
  ["!result.includes('<') && !result.includes('>') && result.length === s.length", "return s.replace(/[<>]/g, '_');"],
  ['/^[a-z0-9-]*$/.test(result)', "return s.replaceAll(/[^a-z0-9]+/g, '-');"],
  ["!s.includes('a') || result.length < s.length", "return s.replace(/[ab]/g, '');"],
  ['result.length >= s.length', "return s.replace(/[&<]/g, '&amp;');"],
  // Alternatives that can start anywhere.
  ['result.length <= s.length', "return s.replace(/ab|c/, '');"],
  [
    'result.length <= s.length + 2 && result.length >= s.length + 1',
    "return /ab|c/.test(s) ? s.replace(/ab|c/, 'xyz') : s + 'x';",
  ],
  ["!result.includes('<') && result.length <= s.length", "return s.replace(/<[a-z]*>|</g, '');"],
  ["!result.includes('a') && !result.includes('c')", "return s.replaceAll(/a+|b+a|c/g, '-');"],
  ['/ab|c/.test(s) || result === s', 'return s.replace(/ab|c/g, v) + s.replace(/ab|c/, v).slice(s.length);'],
  ['result.length <= s.length', "return s.replace(/x*|y/g, '');"],
  ['result === s.replace(/ab|c/, (x) => t + x)', 'return s.replace(/ab|c/, (m) => t + m);'],
  // Patterns of which only the matching strings are known: a lazy quantifier, the m flag, assertions and groups.
  ["s.includes('-') || result === s", "return s.replace(/-+(BEGIN|END).*?-+/g, '');"],
  ['result.length <= s.length', "return s.replace(/<.*?>/g, '');"],
  ["!result.includes('a')", "return s.replace(/a+?/g, '');"],
  ['result.length === (/^Input:/m.test(s) ? s.length + 1 : s.length)', "return s.replace(/^Input:/m, (m) => m + '!');"],
  ['result.length === (/a/.test(s) ? s.length + t.length : s.length)', 'return s.replace(/a+/, (m) => m + t);'],
  ['s.includes(v) ? result.length > s.length : result === s', "return s.replace(v, (m) => '<' + m + '>');"],
  ['result.length >= s.length + t.length || result === s', 'return s.replace(/^a[^b]*$/m, (m) => m + t + m);'],
  ["s !== '' || result === ''", "return s.replace(/(^|&)[^&]+/g, '$1x');"],
  ['/-[a-z]/.test(s) || result === s', "return s.replace(/-(?=[a-z])/g, '');"],
  ['result.length <= s.length', "return s.replace(/-(?=[a-z])/g, '');"],
  [`/^["']/.test(s) || result === s`, String.raw`return s.replace(/^(["'])(.+)\1$/, '$2');`],
  // A pattern whose match is not known exactly.
  ['s.startsWith(result)', "return s.replace(/(?:ab|c)+$/, '');"],
  ["result === s || result.endsWith('-')", "return s.replace(/a+[ab]c$/, '-');"],
  ['result.length <= s.length', "return s.replace(/a+?b/, 'a');"],
  ['/^a$/m.test(s) || result === s', 'return s.replace(/^a$/gm, v);'],
  ["s.includes('ab') || result === s", 'return s.replace(/a(?=b)/g, v);'],
  // The match and its groups in the text.
  ['result === s || result.length === s.length + 2', "return s.replace(/x+/, '<$&>');"],
  ["!s.startsWith('ab') || result.startsWith('b-a')", "return s.replace(/([ab])([ab])/, '$2-$1');"],
  ['result.length <= s.length', "return s.replace(/<(a+)>/g, '$1');"],
  ['result.length >= s.length', "return s.replace(/(a+)b(c*)/g, '$1$2$1$$');"],
  ["result === s.replaceAll('b', '[b]')", "return s.replace(/(b)/g, '[$1]');"],
  ["result === s.replaceAll('b', 'bb')", "return s.replaceAll('b', '$&$&');"],
  ["result === 'a$c'", "return 'abc'.replace('b', '$$');"],
  ["result === 'abc'", "return 'abc'.replace('b', '$&');"],
  ["s.includes('foo') || result === s", String.raw`return s.replace(/\bfoo\b/g, 'bar');`],
  [`s.includes('"') || result === s`, String.raw`return s.replace(/(?<!\\)"/g, '\\"');`],
  ['/^[a-z]*$/.test(s) ? result === s : true', String.raw`return s.replace(/[^\p{ASCII}]+/gu, '-');`],
  ["!result.includes('a')", "return s.replace(/a+/gu, '');"],
  // The groups of a pattern with the u flag.
  ["!s.startsWith('ab') || result.startsWith('ba')", "return s.replace(/([ab])([ab])/u, '$2$1');"],
  ['result === s || result.length >= s.length', String.raw`return s.replace(/(\u{61})(b+)/gu, '$2$1$1');`],
  ['/^[a-z0-9]*$/.test(s) ? result === s : true', String.raw`return s.replace(/[^\p{L}\p{N}]+/gu, '-');`],
  // The same call gives the same text.
  ['result === s.replaceAll(t, v)', 'return s.replaceAll(t, v);'],
  ['result === s.replaceAll(/a/g, (x) => t + x + v)', 'return s.replaceAll(/a/g, (m) => t + (m + v));'],
  // The match hides a variable with its name, and another one has the value that it has now.
  ['s.includes(v) || result === s', 'let b = t; const r = s.replaceAll(v, (t) => b + t); b = v; return r;'],
] as const;
test('proves what holds for every replacement', async () => {
  const report = await check(yes.map(print).join(''));
  expect(report).toMatchObject({ verified: yes.map((_, k) => `f${k}`), messages: [] });
}, 60_000);

const wrong = [
  [wraps, 'if (s.includes(v)) s = s.replaceAll(v, v + t); return s + v;'],
  ['result === s', String.raw`return s.replaceAll(/\r?\n/g, match => v + match + t);`],
  ['result === s', 'return s.replaceAll(t, v);'],
  ["result.includes(v) || !s.includes('a')", "return s.replaceAll('a', v);"],
  ["result === 'a' + v + 'c'", "return 'abc'.replace('b', v);"],
  // The empty string occurs everywhere, also in the empty string.
  ["s !== '' || result === ''", 'return s.replaceAll(t, v);'],
  ["t !== '' || result === s", "return s.replaceAll(t, '-');"],
  ['result === s.replaceAll(/a/g, (m) => t + v + m)', 'return s.replaceAll(/a/g, (m) => t + m + v);'],
  ['result === s.replaceAll(/a/g, v)', "return s.replaceAll('a', (m) => v + m);"],
  ["!result.includes('  ')", String.raw`return s.replace(/\s+/g, ' ');`],
  ["!result.includes('&')", "return s.replace(/[&<]/g, '&amp;');"],
  // An `a` that has no `b` before it stays.
  ["!result.includes('a')", "return s.replace(/ba+/g, 'c');"],
  ['result.length === s.length', "return s.replace(/[ab]+/g, 'c');"],
  ["result === s.replace('a', v)", "return s.replaceAll('a', v);"],
  // Only the first match changes, and an empty match before a `y` leaves it.
  ["!result.includes('c')", "return s.replace(/ab|c/, '');"],
  ["!result.includes('y')", "return s.replace(/x*|y/g, '');"],
  ["!result.includes('b')", "return s.replace(/a|bc/g, '');"],
  ["!result.includes('a')", "return s.replace(/^a|bc/g, '');"],
  ['result.length <= s.length', "return s.replace(/x*|y/g, '-');"],
  ['result.length < s.length', "return s.replace(/ab|c/g, '');"],
  ["result === s.replace(/ab|c/g, '')", "return s.replace(/ab|c/, '');"],
  // `a---b` stays, and only the first line changes.
  ["!result.includes('-')", "return s.replace(/-+(BEGIN|END).*?-+/g, '');"],
  ["!result.includes('-')", "return s.replace(/-(?=[a-z])/g, '');"],
  ['!/^a/m.test(result)', "return s.replace(/^a/m, '');"],
  ['result.length === s.length + 1', "return s.replace(/^a/m, (m) => m + '!');"],
  ['result.length === s.length + 1 || result === s', "return s.replace(/^a/m, (m) => m + '!' + m);"],
  ['result === s', "return s.replace(/(^|&)[^&]+/g, '$1x');"],
  ['result === s', String.raw`return s.replace(/^(["'])(.+)\1$/, '$2');`],
  ["!result.includes('a')", "return s.replace(/b*?|a/g, '');"],
  ["result.startsWith('a') || s === ''", "return s.replace(/a+[ab]c$/, '-');"],
  ["!result.endsWith('a')", "return s.replace(/a+?b/, '');"],
  ['result.length <= s.length', "return s.replace(/<(a+)>/g, '$1$1');"],
  ['result.length >= s.length', "return s.replace(/<(a+)>/g, '$1');"],
  ['result === s', "return s.replace(/([ab])([ab])/, '$2-$1');"],
  // The groups of a match can be missing.
  ["!s.includes('b') || result.length >= s.length", "return s.replace(/(?:(a)|b)c?/g, '$1$1');"],
  ["!result.includes('foo')", String.raw`return s.replace(/\bfoo\b/g, '');`],
  [`!result.includes('"')`, String.raw`return s.replace(/(?<!\\)"/g, '');`],
  ['result === s', "return s.replace(/[^a]/gu, '-');"],
  ['result.length <= s.length', String.raw`return s.replace(/(\u{61})(b+)/gu, '$2$1$1');`],
  ['result === s', String.raw`return s.replace(/\p{L}+/gu, '-');`],
] as const;
test('rejects contracts that some replacement breaks, and marks the counterexample', async () => {
  const report = await check(wrong.map(print).join(''));
  expect(report).toEqual({
    verified: [],
    messages: wrong.map(() => 'Postcondition failed'),
    abstract: wrong.map(() => true),
  });
}, 60_000);

test.each([
  // #2729
  ["s.replace(/([A-Z])/g, '-$1')", "implies(s === '', result === '')", 'result === s', {}],
  [String.raw`s.replace(/\\(.)/g, '$1')`, String.raw`implies(!s.includes('\\'), result === s)`, 'result === s', {}],
  [String.raw`s.replace(/(\\)/g, '/')`, String.raw`implies(!s.includes('\\'), result === s)`, 'result === s', {}],
  // #2432
  [
    "s.replace(/(a)(ab)/g, '$1-$2')",
    "s !== 'aab' || result === 'a-ab'",
    "s !== 'aab' || result === 'aa-b'",
    { s: '"aab"' },
  ],
  // #2628
  [
    String.raw`s.replace(/Version\s*=\s*\{[^}]*\};/g, '')`,
    "implies(s === '', result === '')",
    'result.length < s.length',
    {},
  ],
  // #2417
  [
    "s.replace(/a+b+$/, '')",
    'result.length <= s.length',
    "s !== 'xaabb' || result !== 'x'",
    { s: '"xaabb"', $result: '"x"' },
  ],
  // #2570
  [
    String.raw`s.replace(/"[^"\\]*(?:\\.[^"\\]*)*"/g, '""')`,
    "s !== '' || result === ''",
    "s !== '\"\"' || result === ''",
    { s: String.raw`"\"\""` },
  ],
  // #2837
  [
    String.raw`s.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')`,
    'result.length >= s.length',
    "s !== '.' || result.length === 1",
    { s: '"."' },
  ],
] as const)('proves and refutes %s', async (call, property, replacement, witness) => {
  const source = `/** @ensures target: ${property} */\nexport function subject(s: string): string { return ${call}; }\n`;
  await expectProofPair({ source, property, replacement, witness });
});

const form = 'A function as the replacement is supported only as (match) => open + match + close';
test.each([
  ["return s.replaceAll('a', () => v);", form],
  ["return s.replaceAll('a', (m) => m.trim());", form],
  ["return s.replaceAll('a', (m) => { return m; });", form],
  ["return s.replaceAll('a', function (m) { return m; });", form],
  ["return s.replaceAll('a', (m, k: number) => m + v);", form],
  ["return s.replaceAll('a', (...m) => v + m);", form],
  ["return s.replaceAll('a', (m = v) => v + m);", form],
  ["const n = s.length; return s.replaceAll('a', (m) => m + n);", 'Expected string, got'],
  ["const r = s.replaceAll('a', (m) => m + later); const later = ''; return r;", "unsupported variable 'later'"],
  ['return s.replaceAll(/a|(?:b\\b)*/g, v);', 'an assertion in a repeated group'],
  ['return s.replaceAll(/a+/, v);', 'replaceAll throws a TypeError without the g flag'],
])('rejects %s', async (body, message) => {
  const report = await check(print(['true', body]));
  expect(report.verified).toEqual([]);
  expect(report.messages.join('\n')).toContain(message);
});

test('keeps the g flag in a runtime check', async () => {
  const path = join(root, 'guard.ts');
  const code = `/** @requires s.replaceAll(/[ab]+/g, t) === 'xcx'
 * @ensures true */
export function g(s: string, t: string): string { return s; }\n`;
  writeFileSync(path, code);
  const { outputs, diagnostics } = await compile([path], { checkedExports: true });
  expect(diagnostics).toEqual([]);
  const javascript = outputs[0]!.javascript.replaceAll(/^import .*$/gm, '').replaceAll('export ', '');
  // oxlint-disable-next-line no-new-func
  const g = new Function(`${javascript}\nreturn g;`)() as (s: string, t: string) => string;
  expect(g('abcb', 'x')).toBe('abcb');
  expect(() => g('abcc', 'x')).toThrow();
});

test('states only facts that hold for what Node.js gives', async () => {
  const ctx = await getContext();
  const alphabet = ['a', 'b', '\\', '\n', '\ud83d'];
  let strings = [''];
  for (let k = 0; k < 3; k++) strings = ['', ...strings.flatMap((s) => alphabet.map((c) => s + c))];
  const patterns = ['a+', '[ab]', '[ab]+', '[^a]', 'ab*', 'ba+', 'b?a', '\\s+', '[\\n\\\\]{2}', '[ab]a*', 'a{2,3}'];
  const pinned = ['^a+', '^a*', 'a$', '[ab]+$', 'a*$', '^[ab]*$', 'a?$'];
  const grouped = [
    '(a)(b)',
    '(a+)(b?)',
    '(?:(a)|b)',
    '((a)b*)',
    '(a)?b',
    '^(a+)b',
    '(a)b$',
    '(a|bb)(a)',
    '(b)|a',
    'a(?=(b))',
  ];
  const several = [
    'a|b',
    'ab|a',
    'a|ab|b+',
    'a*|b',
    'b|a*',
    '^a|b',
    'a$|b+a?',
    'ab|\\n',
    '|a',
    '^|a',
    'b?a|b{2}',
    'a+?|bb',
    'a+?',
    'b*?a',
    'a.*?b',
    '(^|b)a',
    'a(?=b)',
    '([ab])\\1',
  ];
  let count = 0;
  for (const pattern of [...patterns, ...pinned, ...several, ...grouped])
    for (const text of [
      '',
      'a',
      'c',
      '\\',
      '\n',
      'ab',
      'ccc',
      '\ud83d',
      '$&',
      '\\$&',
      '$1',
      '$2$1',
      '$1$1$1',
      '$$',
      '$01-$&$&',
      "$'",
      '$3',
    ]) {
      const matched = strings.filter((s) => new RegExp(pattern).test(s));
      const facts = matched.flatMap((s) =>
        [true, false].flatMap((global) => {
          const result = s.replace(new RegExp(pattern, global ? 'g' : ''), text);
          return replacedMatches(stringLiteral(ctx, s), stringLiteral(ctx, result), text, `/${pattern}/`, global);
        }),
      );
      count += facts.length;
      expect(ctx.isTrue(await ctx.simplify(ctx.And(...facts))), `/${pattern}/g ${JSON.stringify(text)}`).toBe(true);
    }
  expect(count).toBeGreaterThan(10_000);
}, 300_000);

test('agrees with Node.js on random inputs', async () => {
  let state = 656;
  const next = (n: number) => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return Math.floor((state / 2147483648) * n);
  };
  const text = (from: string[], max: number) =>
    Array.from({ length: next(max + 1) }, () => from[next(from.length)]).join('');
  const lines: string[] = [];
  const right: string[] = [];
  const calls = [
    's.replace(t, v)',
    's.replaceAll(t, v)',
    's.replace(/a+/, v)',
    's.replaceAll(/a+/g, v)',
    's.replaceAll(/a+/g, (m) => v + m)',
    's.replace(t, (m) => m + v)',
  ];
  for (let k = 0; k < 60; k++) {
    const call = calls[k % calls.length]!;
    const s = text(['a', 'b', '$'], 4);
    const t = text(['a', 'b'], 2);
    const v = text(['a', '$', '$&', '$$', "$'", '$`', '$1'], 2);
    // oxlint-disable-next-line no-new-func
    const value = new Function('s', 't', 'v', `return ${call};`)(s, t, v) as string;
    const found = call.includes('/a') ? s.includes('a') : s.includes(t);
    const known = !found || (call.startsWith('s.replace(') && !call.includes('=>') && !v.includes('$'));
    for (const [name, sign] of [
      ['right', '==='],
      ['wrong', '!=='],
    ])
      lines.push(
        `export function ${name}${k}(s: string, t: string, v: string): string { requires(s === ${JSON.stringify(s)} && t === ${JSON.stringify(t)} && v === ${JSON.stringify(v)}); ensures((r: string) => r ${sign} ${JSON.stringify(value)}); return ${call}; }`,
      );
    if (known) right.push(`right${k}`);
  }
  const report = await check(`import { ensures, requires } from '@verifyscript/core';\n${lines.join('\n')}`);
  // The known length of a result can decide its text too.
  expect(report.verified).toEqual(expect.arrayContaining(right));
  expect(report.verified.filter((name) => name.startsWith('wrong'))).toEqual([]);
  expect(right.length).toBeGreaterThan(10);
}, 300_000);

test('a replacement text with $& can put a removed character back into the split parts', async () => {
  const report = await check(`
/** @ensures !result.includes('b') */
export function long(s: string): string {
  const parts = s.replace(/b+/g, '$&').split('/');
  for (const part of parts) if (part.length > 2) return part;
  return '';
}`);
  expect(report.verified).toEqual([]);
});

test('global replacement excludes a character from all retained split parts (#3133)', async () => {
  const code = String.raw`
/** @ensures result.every((line) => !line.includes('\r')) */
export function lines(s: string, keep: boolean): readonly string[] {
  const normalized = s.replace(/\r\n?/g, '\n').split('\n');
  return normalized.filter((line) => keep || line.length > 0);
}`;
  expect((await check(code)).messages).toEqual([]);
  expect(removedUnit('/\\r\\n?/', '\n')).toBe('\r');
  expect(removedUnit('/\\r\\n/', '\n')).toBeUndefined();
  expect(removedUnit('/\\r\\n?/', '\r')).toBeUndefined();
  expect(removedUnit('/^\\r\\n?/', '\n')).toBeUndefined();
});
