// Regular expressions whose text and flags are unknown, because a caller gives them.
import { expect, test } from 'vitest';
import { containsParts } from '../packages/ir/src/regex.js';
import type { Options } from '../packages/core/src/verify.js';
import { checker } from './adversarial-helpers.js';

const check = checker('verifyscript-regex-parameters-');
const first = `/** @ensures result === null || text.includes(result) */
export function first(text: string, pattern: RegExp): string | null {
  const match = text.match(pattern);
  return match ? match[0] : null;
}
`;
const inFirst = (params: string, claim: string, type: string, body: string) =>
  `${first}/** @ensures ${claim} */\nexport function f(${params}): ${type} { ${body} }`;
const m = 'const m = text.match(pattern);';
const input = 'text: string, pattern: RegExp';
const list = 'text: string, patterns: readonly RegExp[]';
const anyOf = 'for (const pattern of patterns) if (pattern.test(text)) return true;';

test.each<Options>([{}, { isolated: true }])('a match is a part of the text with options %j', async (options) => {
  const source = (claim: string) => `/** @param {string} text
 * @param {RegExp} pattern
 * @returns {string | null}
 * @ensures ${claim} */
export function first(text, pattern) {
  const match = text.match(pattern);
  if (match === null) return null;
  return match[0];
}`;
  const good = await check(source('result === null || text.includes(result)'), options);
  expect(good.diagnostics).toEqual([]);
  expect(good.verified).toEqual(['first']);
  for (const claim of ['result !== null', 'result === null', 'result !== ""', 'result === null || result === text']) {
    const wrong = await check(source(claim), options);
    expect(wrong.verified, claim).toEqual([]);
    expect(wrong.diagnostics, claim).toMatchObject([{ message: 'Postcondition failed' }]);
  }
});

test.each([
  [input, 'text.includes(result)', 'string', `${m} return m?.[0] ?? '';`],
  [
    'text: string, pattern?: RegExp | null',
    '!!pattern || !result',
    'boolean',
    `if (!pattern) return false; ${m} return !!m;`,
  ],
  [
    'text: string, pattern: string | RegExp',
    'text.includes(result)',
    'string',
    `if (typeof pattern === 'string') return ''; ${m} return m ? m[0] : '';`,
  ],
  [input, 'result.length <= text.length', 'string', "return first(text, pattern) ?? '';"],
  ['text: string', 'result === null || text.includes(result)', 'string | null', 'return first(text, /a+/g);'],
  [input, 'result.length <= text.length', 'string', "return text.replace(pattern, '');"],
  [input, 'result.length <= text.length', 'string', "return text.replaceAll(pattern, '');"],
  [input, 'result.length >= 0', 'string', "return text.replace(pattern, '$1-');"],
  [input, 'result || !result', 'boolean', 'return pattern.test(text);'],
  [input, 'result >= -1 && result <= text.length', 'number', 'return text.search(pattern);'],
  [list, 'patterns.length !== 0 || !result', 'boolean', `${anyOf} return false;`],
  [
    'text: string, patterns: RegExp[]',
    'patterns.length !== 0 || result === undefined',
    'RegExp | undefined',
    'for (const pattern of patterns) if (text.search(pattern) !== -1) return pattern; return;',
  ],
  [
    list,
    'result === undefined || result instanceof RegExp',
    'RegExp | undefined',
    'return patterns.length > 0 ? patterns[0] : undefined;',
  ],
  [input, 'result === null || text.includes(result)', 'string | null', `${m} return m ? (m[1] ?? null) : null;`],
  [input, 'text.includes(result)', 'string', "const m = pattern.exec(text); return m?.[2] ?? '';"],
  [input, 'result', 'boolean', `${m} return m ? m[1] === m[1] : true;`],
  [
    'text: string, chars: string',
    'result.length <= text.length',
    'string',
    "return text.replace(new RegExp(`[${chars}]`, 'g'), '');",
  ],
  [
    'text: string, chars: string',
    'text.includes(result)',
    'string',
    "const m = text.match(new RegExp(chars)); return m ? m[0] : '';",
  ],
  ['text: string, chars: string', 'result || !result', 'boolean', 'const p = new RegExp(chars); return p.test(text);'],
  ['text: string, chars: string', 'text.includes(result)', 'string', "return first(text, new RegExp(chars)) ?? '';"],
  ['pattern: RegExp', 'result === pattern && pattern instanceof RegExp', 'RegExp', 'return pattern;'],
  ['pattern: RegExp', "result === pattern.source && result !== ''", 'string', 'return pattern.source;'],
  ['pattern: RegExp', "!result || pattern.flags === 'g'", 'boolean', "return pattern.global && pattern.flags === 'g';"],
])('accepts (%s) with %s', async (params, claim, type, body) => {
  const report = await check(inFirst(params, claim, type, body), {}, 'ts');
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toEqual(['first', 'f']);
});

const reads = /^Use the result of match only as a condition/;
const uses = /^A pattern of the type RegExp can only be tested, passed on and given to match, search or replace/;
const form = /^match and exec with a pattern of the type RegExp are supported only as the value of a const/;
const running = /^A pattern of the type RegExp can only be used in code that runs/;
test.each<[string, string, string, string, RegExp]>([
  // With the flag g or y, a call can change where the next one starts.
  [
    'the same answer twice',
    input,
    'boolean',
    `${m} const n = text.match(pattern); return (m === null) === (n === null);`,
    /^Postcondition failed/,
  ],
  [
    'the same text twice',
    input,
    'boolean',
    `${m} const n = text.match(pattern); return m && n ? m[0] === n[0] : true;`,
    /^Postcondition failed/,
  ],
  [
    'the same result of two calls',
    input,
    'boolean',
    'return first(text, pattern) === first(text, pattern);',
    /^Postcondition failed/,
  ],
  ['two literals', 'text: string', 'boolean', 'return first(text, /a/) === first(text, /a/);', /^Postcondition failed/],
  // A frozen pattern with the flag g throws.
  ['no exception', input, 'boolean', `try { ${m} return true; } catch { return false; }`, /^Postcondition failed/],
  ['a missing match', input, 'boolean', `${m} return m![0] === '' || true;`, /^There may be no match here/],
  ['the index', input, 'boolean', `${m} return m ? m.index === 0 : true;`, reads],
  ['the length', input, 'boolean', `${m} return m ? m.length > 0 : true;`, reads],
  ['the result as a value', input, 'unknown', `${m} return m;`, reads],
  ['a let', input, 'boolean', 'let m = text.match(pattern); return m !== null;', form],
  ['no name', input, 'boolean', 'return text.match(pattern) !== null;', form],
  ['exec without a name', input, 'boolean', 'return pattern.exec(text) !== null;', form],
  ['a search that finds something', input, 'boolean', 'return text.search(pattern) >= 0;', /^Postcondition failed/],
  ['a search after the text', input, 'boolean', 'return text.search(pattern) < text.length;', /^Postcondition failed/],
  [
    'the same search twice',
    input,
    'boolean',
    'return text.search(pattern) === text.search(pattern);',
    /^Postcondition failed/,
  ],
  [
    'a search that throws',
    input,
    'boolean',
    'try { return text.search(pattern) < 9 || true; } catch { return false; }',
    /^Postcondition failed/,
  ],
  ['a list without a match', list, 'boolean', `${anyOf} return false;`, /^Postcondition failed/],
  [
    'a list of other objects',
    'text: string, given: readonly unknown[]',
    'boolean',
    'const pattern = given[0] as RegExp; return pattern.test(text) || true;',
    /./,
  ],
  ['split', input, 'boolean', 'return text.split(pattern).length > 0;', /./],
  ['a missing group', input, 'boolean', `${m} return m ? (m[1] ?? null) !== null : true;`, /^Postcondition failed/],
  ['a group of no match', input, 'boolean', `${m} return (m![1] ?? '') === '' || true;`, /^There may be no match here/],
  ['a group of the text', input, 'boolean', `${m} return m ? (m[1] ?? m[0]) === m[0] : true;`, /^Postcondition failed/],
  [
    'the same test twice',
    input,
    'boolean',
    'return pattern.test(text) === pattern.test(text);',
    /^Postcondition failed/,
  ],
  ['a test', input, 'boolean', 'return pattern.test(text);', /^Postcondition failed/],
  [
    'a test that throws',
    input,
    'boolean',
    'try { return pattern.test(text) || true; } catch { return false; }',
    /^Postcondition failed/,
  ],
  [
    'a test in a callback',
    'texts: string[], pattern: RegExp',
    'boolean',
    'return texts.every((text) => pattern.test(text)) || true;',
    running,
  ],
  [
    'a shorter text',
    input,
    'boolean',
    "return text.replace(pattern, '').length < text.length;",
    /^Postcondition failed/,
  ],
  [
    'a longer replacement',
    input,
    'boolean',
    "return text.replace(pattern, 'b').length <= text.length;",
    /^Postcondition failed/,
  ],
  [
    'an unknown replacement',
    input + ', by: string',
    'boolean',
    'return text.replace(pattern, by).length <= text.length;',
    /^Postcondition failed/,
  ],
  [
    'a replacement as text',
    input,
    'boolean',
    "return text.includes(text.replace(pattern, ''));",
    // The solver may find no text and pattern for this.
    /^Postcondition failed|unproved postcondition/,
  ],
  [
    'the same replacement twice',
    input,
    'boolean',
    "return text.replace(pattern, 'b') === text.replace(pattern, 'b');",
    /^Postcondition failed/,
  ],
  [
    'a function as the replacement',
    input,
    'boolean',
    'return text.replace(pattern, (part, group: string) => part + group) === text || true;',
    /^With a pattern of the type RegExp, a replacement function can take only the match/,
  ],
  [
    'new RegExp without an exception',
    'text: string',
    'boolean',
    'try { const p = new RegExp(text); return p.test(text) || true; } catch { return false; }',
    /^Postcondition failed/,
  ],
  [
    'a cast in a test',
    'text: string, pattern: unknown',
    'boolean',
    'return (pattern as RegExp).test(text) || true;',
    /^The pattern may not be a RegExp here/,
  ],
  ['lastIndex', input, 'boolean', 'return pattern.lastIndex >= 0;', uses],
  [
    'the source of two patterns',
    'a: RegExp, b: RegExp',
    'boolean',
    'return a.source === b.source;',
    /^Postcondition failed/,
  ],
  ['a known source', 'pattern: RegExp', 'boolean', "return pattern.source !== 'a';", /^Postcondition failed/],
  [
    'the source of another object',
    'given: unknown',
    'boolean',
    "const pattern = given as RegExp; return pattern.source !== '';",
    /^The pattern may not be a RegExp here/,
  ],
  [
    'another object',
    'text: string, pattern: object',
    'boolean',
    'const m = text.match(pattern as RegExp); return !!m;',
    /^The pattern may not be a RegExp here/,
  ],
  [
    'another object in a call',
    'text: string, pattern: object',
    'boolean',
    'return first(text, pattern as RegExp) !== null || true;',
    /^Precondition failed calling first/,
  ],
])('refuses %s', async (_, params, type, body, message) => {
  const report = await check(inFirst(params, type === 'unknown' ? 'true' : 'result', type, body), {}, 'ts');
  expect(report.verified).toEqual(['first']);
  expect(report.diagnostics).toHaveLength(1);
  expect(report.diagnostics[0]!.message).toMatch(message);
});

const word = '/^[a-z]+$/.test(name)';
const digits = '/^[0-9]+$/.test(name)';
const nonempty = "text !== '' || !result";
const made = (requires: string, claim: string, pattern: string, flags = '') =>
  check(
    `/** @requires ${requires}
 * @ensures ${claim} */
export const f = (text: string, name: string, other: string) => new RegExp(${pattern}${flags && `, '${flags}'`}).test(text);`,
    {},
    'ts',
  );
test.each([
  [word, nonempty, '`\\\\b${name}\\\\b`'],
  [word, 'text.includes(name) || !result', "'^(a|b)' + name + '$'"],
  [word, nonempty, '`(^|/)${name}`', 'gi'],
  [
    "!name.includes('\\\\') && " + word + ' && /^x+$/.test(other)',
    'text.includes(other) || !result',
    '`${name}-${other}`',
  ],
])('with %s, a test shows %s for %s', async (requires, claim, pattern, flags?: string) => {
  const report = await made(requires, claim, pattern, flags);
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toEqual(['f']);
});
test.each([
  ['true', nonempty, '`${name}`'],
  ["name !== ''", nonempty, '`${name}`'],
  [word, 'text.includes(name) || !result', 'name', 'i'],
  [word, '!result', 'name'],
  [word, 'text !== name || result', 'name'],
  [word, nonempty, '`${name}*`'],
  [word, nonempty, '`${name}|`'],
  [word, nonempty, '`[^${name}]*`'],
  [word, nonempty, '`(?!${name})`'],
  [digits, nonempty, '`()\\\\${name}`'],
  [digits, nonempty, '`()\\\\1${name}`'],
  [digits, nonempty, '`a{${name}}`'],
])('with %s, a test does not show %s for %s', async (requires, claim, pattern, flags?: string) => {
  const report = await made(requires, claim, pattern, flags);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics).toMatchObject([{ message: 'Postcondition failed' }]);
});

test('a pattern contains the texts between its parts', () => {
  const befores = ['', '^', 'a', '(', '[', '[a]', 'a|', '\\', '\\\\', '\\1', '()\\1', '\\x', '\\x4', '\\u004', '\\c'];
  const afters = ['', '$', '*', '?', '{0}', ')', ']', ']*', '|b', '|', '+', '(?=a)', '}', ')?', ',2}'];
  const names = ['0', '1', '01', '41', 'A', 'ab', 'x', ',', '-'];
  const texts = [...names, '', 'a', 'aa', 'aab', 'a1', 'A1', '\u0001', '\u0010', '-1', '\\'];
  let accepted = 0;
  for (const before of [...befores, 'a{', '(?', '(?<', '\\k<'])
    for (const after of afters) {
      if (!containsParts([before, after])) continue;
      accepted++;
      for (const name of names) {
        const pattern = new RegExp(before + name + after);
        for (const text of texts)
          if (pattern.test(before + text) || pattern.test(text))
            expect((pattern.test(text) ? text : before + text).includes(name), `${pattern} ${text}`).toBe(true);
      }
    }
  expect(accepted).toBeGreaterThan(20);
});

test('a class derived from RegExp can have an exec of its own', async () => {
  const report = await check(
    `declare class Other extends RegExp { exec(text: string): RegExpExecArray | null }
/** @ensures text.includes(result) */
export function f(text: string, pattern: Other): string { const m = text.match(pattern); return m ? m[0] : ''; }`,
    {},
    'ts',
  );
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.length).toBeGreaterThan(0);
});
