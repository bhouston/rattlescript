import type { Bool, Context, Seq } from 'z3-solver';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { compile, verify } from '../packages/core/src/index.js';
import { aroundFirst, firstMatch, lastPart } from '../packages/ir/src/string-functions.js';
import {
  parseSeparator,
  endAlternatives,
  exactMatch,
  groupPlaces,
  groupFacts,
  parseMatch,
  startAlternative,
} from '../packages/ir/src/regex.js';

// The facts about the first match are about functions that Z3 knows nothing else about. So they must hold for what
// Node.js finds, and for no other text. Here each term is a function of the string and of the parts it is cut into.
type Values = Map<string, string>;
type Term<T> = (values: Values) => T;
type Text = Term<string> & { concat: (other: Term<string>) => Text };
const input = 's';
const text = (value: Term<string>): Text => {
  const term = (v: Values) => value(v);
  Object.defineProperty(term, 'length', {
    value: () => ({ eq: (n: number) => bool((v) => value(v).length === n) }),
  });
  return Object.assign(term, {
    concat: (other: Term<string>) => text((v) => value(v) + other(v)),
    eq: (other: Term<string>) => bool((v) => value(v) === other(v)),
  });
};
const bool = (value: Term<boolean>): Term<boolean> => {
  const term = (v: Values) => value(v);
  return Object.assign(term, {
    not: () => bool((v) => !value(v)),
    or: (other: Term<boolean>) => bool((v) => value(v) || other(v)),
    implies: (other: Term<boolean>) => bool((v) => !value(v) || other(v)),
  });
};
const unit = (term: Term<string>) => {
  const value = term(new Map());
  const [, code] = /^\\u\{(\w+)\}$/.exec(value) ?? [];
  return `\\u${(code ? Number.parseInt(code, 16) : value.charCodeAt(0)).toString(16).padStart(4, '0')}`;
};
const context = {
  Re: { sort: () => '', toRe: () => '' },
  String: { sort: () => '', val: (value: string) => text(() => value) },
  Function: { declare: (name: string) => ({ call: () => text((v) => v.get(name.slice('#string.'.length))!) }) },
  If: (test: Term<boolean>, yes: Term<unknown>, no: Term<unknown>) => text((v) => (test(v) ? yes(v) : no(v)) as string),
  InRe: (z: Term<string>, source: string) => {
    const regex = new RegExp(`^(?:${source})$`);
    return bool((v) => regex.test(z(v)));
  },
  Empty: () => '[]',
  AllChar: () => '[^]',
  Range: (lo: Term<string>, hi: Term<string>) => `[${unit(lo)}-${unit(hi)}]`,
  Union: (...items: string[]) => `(?:${items.join('|')})`,
  ReConcat: (...items: string[]) => items.map((item) => `(?:${item})`).join(''),
  Loop: (body: string, min: number, max: number) => `(?:${body}){${min},${max}}`,
  Star: (body: string) => `(?:${body})*`,
} as unknown as Context;
const subject = text((v) => v.get(input)!) as unknown as Seq;
/** What a term of Z3 is here. */
const term = <T = boolean>(z: Bool | Seq) => z as unknown as Term<T>;
/** The only cut of the string that all facts allow. */
function solution(s: string, names: string[], facts: Term<boolean>[]): Values {
  const found = [...cuts(s, names)].map((v) => v.set(input, s)).filter((v) => facts.every((fact) => fact(v)));
  expect(found.length, s).toBe(1);
  return found[0]!;
}
/** Every way to cut a string into parts with these names. */
function* cuts(s: string, [name, ...names]: string[]): Generator<Values> {
  if (!names.length) return yield new Map([[name!, s]]);
  for (let k = 0; k <= s.length; k++)
    for (const rest of cuts(s.slice(k), names)) yield new Map(rest).set(name!, s.slice(0, k));
}
const words = (alphabet: string, max: number): string[] =>
  max ? ['', ...words(alphabet, max - 1).flatMap((w) => Array.from(alphabet, (c) => c + w))] : [''];

const patterns = [
  '[ab]',
  '[ab]+',
  '[ab]{1,2}',
  '[ab]c',
  'a+',
  'a{2}',
  'a{2,3}',
  'a{2,}',
  '[ab]a',
  '[ab]{2}c?',
  'a[ab]a',
  'ab*',
  'ab?c*',
  'a*b',
  'a?b',
  'a{0,2}b',
  'a*b+a*',
  'a?bc',
  'b*[ac]b',
  '[ab]*c[ab]*',
  '[^a]',
  '[^a]+',
  '.',
  'ab*a*',
  'a?ba',
  'a?bab',
  '^a',
  '^a*',
  '^a+',
  '^a+b',
  '^a[^c]+c',
  '^ab{1,2}ca',
  '^ab*c',
  '^[ab]+',
  '^a?b',
  '^a*b',
  '^ab',
  '^',
  '^a{0,2}b?',
  '^a{1,2}',
  '^b*ab*',
  'a$',
  'a+$',
  'a*$',
  'a{0,2}$',
  'a{2,}$',
  '[ab]c$',
  'a[^a]*$',
  'c[^c]+$',
  'cb?a*$',
  '$',
  'ab$',
  '[ab]{2}$',
  '^a$',
  '^a*b*$',
  '^[ab]*a$',
  '^$',
  '^a?a?$',
];

const more = ['a+b+$', '[ab]+c?$', 'a{2,}b?c*$', '(a)(ab)', '(?:a|b)+(c)?', '((a)b)$', '^(a+)b'];
test.each([...patterns, ...more])('the facts about /%s/ have one solution, the match in Node.js', (pattern) => {
  const literal = `/${pattern}/`;
  const { start, end, lead, tail, uniquePrefix } = parseMatch(literal);
  const names =
    start && end
      ? ['whole']
      : end
        ? ['before', 'match']
        : uniquePrefix
          ? ['match', 'after']
          : ['before', ...(lead ? ['lead'] : []), 'pivot', ...tail.map((_, k) => 'tail' + k), 'after'];
  const facts: Term<boolean>[] = [];
  const terms = firstMatch(context, subject, literal, (fact) => facts.push(term(fact)));
  const steps = new Map<string, string[]>();
  for (const s of words('abc', 5)) {
    const found = new RegExp(pattern).exec(s);
    const wanted = found
      ? [true, s.slice(0, found.index), found[0], s.slice(found.index + found[0].length)]
      : [false, s, '', ''];
    const values = solution(
      s,
      names.map((name) => `${name} ${literal}`),
      facts,
    );
    const cut = [terms.found, terms.before, terms.match, terms.after].map((z) => term<unknown>(z)(values));
    expect(cut, s).toEqual(wanted);
    steps.set(s, cut.slice(2) as string[]);
  }
  // `it.next()` of a `matchAll` takes the first match of what the last one left, until there is none.
  if (start || end) return;
  for (const s of steps.keys()) {
    const read: string[] = [];
    for (let [match, rest] = steps.get(s)!; match; [match, rest] = steps.get(rest!)!) read.push(match);
    expect(read, s).toEqual(Array.from(s.matchAll(new RegExp(pattern, 'g')), ([match]) => match));
  }
});

test.each([
  '(?:ab)+',
  'a|bc',
  '^a|^bc',
  'ab$|c$',
  'a+[ab]',
  'a+b?a',
  'a+[ab]c$',
  '(a|bc)*$',
  'a+?b',
  'a*',
  '^a+[ab]',
  'a(?=b)',
])('the facts about /%s/ hold for the match in Node.js', (pattern) => {
  const literal = `/${pattern}/`;
  const facts: Term<boolean>[] = [];
  const found = bool((v) => new RegExp(pattern).test(v.get(input)!)) as unknown as Bool;
  aroundFirst(context, subject, literal, found, (fact) => facts.push(term(fact)));
  expect(facts.length).toBeGreaterThan(0);
  for (const s of words('abc', 5)) {
    const { index, 0: match } = new RegExp(pattern).exec(s) ?? { index: 0, 0: '' };
    const values = new Map([
      [input, s],
      [`before ${literal}`, s.slice(0, index)],
      [`match ${literal}`, match],
      [`after ${literal}`, s.slice(index + match.length)],
    ]);
    for (const fact of facts) expect(fact(values), s).toBe(true);
  }
});

test.each([
  ['^(a+)$', 2],
  ['^b(.*)c$', 2],
  ['^([ab]{2})c?(a*)$', 2],
  ['^([ab]{2})(c?)a$', 3],
  ['(a)(b)$', 3],
  ['(a*)b$', 0],
  ['^(a)b', 2],
  ['^(a)b*', 1],
  ['^((a|b)c)(b)$', 3],
  ['^(a|bc)(?:a|b)$', 2],
  ['^(a*?)(a*)$', 1],
  ['^(a)?b$', 1],
  ['^(?:(a)|b)$', 1],
  ['^a(b*)$', 2],
  ['^([^c]c){2}$', 1],
  ['()$', 0],
] as [string, number][])('the places of the groups of /%s/ are those in Node.js', (pattern, count) => {
  const places = groupPlaces(`/${pattern}/`)!;
  const regex = new RegExp(pattern);
  expect(places).toHaveLength(new RegExp(pattern + '|').exec('')!.length);
  expect(places.filter(Boolean)).toHaveLength(count);
  for (const s of words('abc', 6)) {
    const match = regex.exec(s);
    if (match)
      for (const [k, place] of places.entries()) if (place) expect(s.slice(place.from, place.to), s).toBe(match[k]);
  }
});

test.each([
  ['a(b)', 1],
  ['(a)(?=b)', 0],
  ['(?=(a))a', 0],
  ['(?<x>a+)(b)', 2],
  ['(?<x>a+)(b)(c?)', 0],
  ['(a|bc)(?<y>a)$', 2],
  ['^(a)|b', 0],
  ['(?:(a)|b)+c', 0],
  ['(?!(b))(a|c)', 0],
  ['(a){2}(b)?', 0],
] as [string, number][])('the groups of /%s/ in the text of each match are those in Node.js', (pattern, count) => {
  const places = groupPlaces(`/${pattern}/`, undefined, true)?.slice(1) ?? [];
  const { certain, names } = groupFacts(`/${pattern}/`);
  expect(places.filter(Boolean)).toHaveLength(count);
  const absent = new Set<number>();
  for (const s of words('abc', 6))
    for (const match of s.matchAll(new RegExp(pattern, 'g'))) {
      for (const [k, place] of places.entries())
        if (place) expect(match[0].slice(place.from, place.to), s).toBe(match[k + 1]);
      for (const [name, [k]] of names) expect(match.groups![name], s).toBe(match[k!]);
      for (const k of match.keys()) if (match[k] === undefined) absent.add(k);
    }
  // A group that is not certain is missing in some match.
  const all = Array.from(new RegExp(pattern + '|').exec('')!.keys()).slice(1);
  expect(all.filter((k) => !certain.has(k))).toEqual(all.filter((k) => absent.has(k)));
});

test.each(['a(b)', 'a$|^b', '^(a)|b', '(a)'])('/%s/ can match in several places', (pattern) => {
  expect(groupPlaces(`/${pattern}/`)?.[0]).toBeUndefined();
});

test.each(['^ab*|c', '^a*|b', '^a|^b|c', '^|c', '^a|', '^(?:a|\\|)|[|]', '^ab?$|a'])(
  'the first match of /%s/ is that of its first alternative, or of the others',
  (pattern) => {
    const [first, others] = startAlternative(`/${pattern}/`)!.map((literal) => new RegExp(literal.slice(1, -1)));
    for (const s of words('abc|', 5)) {
      const chosen = first!.test(s) ? first! : others!;
      expect(s.replace(chosen, '<$&>'), s).toBe(s.replace(new RegExp(pattern), '<$&>'));
    }
  },
);

test.each(['^a+|a+$', '^a|a+$', 'a+$|^a', '^ab|b$', 'b$|^[ab]+', '^a+|(?:a|b)$', '^(?:a|b)|ba$', 'ab$|^a'])(
  'all matches of /%s/ are that at the start and that at the end',
  (pattern) => {
    const { first, last, whole } = endAlternatives(`/${pattern}/`)!;
    const regex = (literal: string) => new RegExp(literal.slice(1, -1));
    for (const s of words('abc', 6))
      for (const text of ['', 'a', 'ab', 'c']) {
        const rest = s.replace(regex(first), '').replace(regex(last), text);
        const both = regex(first).test(s) ? text + rest : s.replace(regex(last), text);
        const result = whole && regex(whole).test(s) ? text : both;
        expect(result, s).toBe(s.replaceAll(new RegExp(pattern, 'g'), text));
        if (!text && !(whole && regex(whole).test(s))) expect(rest, s).toBe(result);
      }
  },
);

test('only an alternative for each end that takes something has such matches', () => {
  // After an empty match at the start, the search goes on at the second character.
  for (const literal of ['/^a*|a$/', '/^a|b*$/', '/^a|b/', '/^a|^b/', '/^a$|b$/', '/^a|b$|c$/', '/^a|b$/m'])
    expect(endAlternatives(literal), literal).toBeUndefined();
});

test('only a start alternative comes before the others', () => {
  for (const literal of ['/a|b/', '/a|^b/', '/^a/', '/^a|b/m'])
    expect(startAlternative(literal), literal).toBeUndefined();
});

test.each(['ba|b|a', 'b?a|b', 'b|ba|a', '(?:ab|cb)|a|b|c', 'a|b'])(
  'the first unit of /%s/ and the first of its texts tell the match in Node.js',
  (pattern) => {
    const { loose, units } = parseSeparator(`/${pattern}/`);
    const texts = loose?.texts ?? ['a', 'b'];
    for (const s of words('abc', 5)) {
      const at = Array.from(s).findIndex((c) => units!.has(c.charCodeAt(0)));
      const found = new RegExp(pattern).exec(s);
      expect([at, texts.find((x) => at >= 0 && s.startsWith(x, at))], s).toEqual([found?.index ?? -1, found?.[0]]);
    }
  },
);

test('the texts of alternatives do not tell a match that can start or end inside another', () => {
  for (const pattern of ['ab|b', 'and|or', 'a|ac', '(?:a|ab)|b|c', '(?:a|b)+?c|a'])
    expect(parseSeparator(`/${pattern}/`).loose?.texts, pattern).toBeUndefined();
});

test.each(['[ab]', '[ab]+', 'a{1,2}', '[ab]a*', 'b?a', 'ba|b|a', 'b?a|b'])(
  'the facts about the last part for /%s/ have one solution',
  (pattern) => {
    const literal = `/${pattern}/`;
    expect(parseSeparator(literal).ends).toBe(true);
    const facts: Term<boolean>[] = [];
    const last = lastPart(context, subject, literal, (fact) => facts.push(term(fact)));
    for (const s of words('abc', 5)) {
      const values = solution(s, [`toLast ${literal}`, `last ${literal}`], facts);
      expect(term<string>(last)(values), s).toBe(s.split(new RegExp(pattern)).at(-1));
    }
  },
);

test.each([
  ['^a+[ab]', 'a part of fixed length after one that can repeat'],
  ['^a+b*c', 'a part of fixed length after one that can repeat'],
  ['a+b', 'a part of fixed length after one that can repeat'],
  ['[ab]*b', 'an optional part that can take the character after it'],
  ['a*b*c', 'several optional parts before the part that every match has'],
  ['a*', 'a pattern that can match an empty string'],
  ['a|b', 'alternatives'],
  ['(a|bc)', 'a group'],
  ['(?:ab)+', 'a group'],
  ['a+?', 'a lazy quantifier'],
  ['[ab]+a$', 'a match at the end that can start in several places'],
  ['a{21}', 'a match of more than 20 characters'],
  ['a\\b', 'backreferences, lookahead, lookbehind, word boundaries and anchors inside the pattern'],
  ['(?<=a)b', 'backreferences, lookahead, lookbehind, word boundaries and anchors inside the pattern'],
])('rejects /%s/', (pattern, message) => {
  expect(() => parseMatch(`/${pattern}/`)).toThrow(message);
});
test('rejects flags that change where a match can be', () => {
  for (const flag of ['m', 'g', 'y', 'v']) expect(() => parseMatch(`/^a/${flag}`)).toThrow(`the ${flag} flag`);
  expect(parseMatch('/^a/u').runs).toHaveLength(1);
  expect(() => parseMatch('/^[^a]/u')).toThrow('a set such as . or [^a] with the u flag');
});

const root = mkdtempSync(join(tmpdir(), 'verifyscript-regex-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let count = 0;
async function check(code: string, options = {}, extension = 'ts') {
  const path = join(root, `m${++count}.${extension}`);
  writeFileSync(path, code);
  const report = await verify([path], options);
  return { verified: report.verified, messages: report.diagnostics.map((d) => d.message) };
}
const f = (ensures: string, body: string, result = 'string', k = 0) =>
  `/** @ensures ${ensures} */\nexport function f${k}(s: string): ${result} { ${body} }\n`;

const yes = [
  ['result.length <= s.length', String.raw`return s.replace(/^@[^/]+\//, '');`],
  ["s !== '\\x40a/b/c' || result === 'b/c'", String.raw`return s.replace(/^@[^/]+\//, '');`],
  ["s.startsWith('\\x40') || result === s", String.raw`return s.replace(/^@[^/]+\//, '');`],
  // The split in dirname of Hono.
  ["!result.includes('/') && s.endsWith(result)", String.raw`return s.split(/[\\/]/).pop()!;`],
  ["!result.includes('/') && s.startsWith(result)", String.raw`return s.split(/[\\/]/)[0];`],
  ["s === '' || !result.endsWith('/')", String.raw`return s.replace(/\/+$/, '');`],
  ["s.endsWith('.js') ? s === result + '.js' : result === s", String.raw`return s.replace(/\.js$/, '');`],
  ['result.length <= s.length', String.raw`return s.replace(/^\s+/, '');`],
  ["s.includes('=') || result === ''", String.raw`const p = s.split(/\s*=\s*/); return p.length === 2 ? p[1] : '';`],
  ["s.includes('=') || result === ''", String.raw`return s.split(/\s*=\s*/)[1] ?? '';`],
  ["!result.includes('\\n')", String.raw`return s.split(/\r?\n/)[0];`],
  ["!result.includes('_')", "return s.replace(/_/g, '-');"],
  ["result === s.replaceAll('ab', 'c')", "return s.replaceAll(/ab/g, 'c');"],
  ["result === s.replace('ab', 'c')", "return s.replace(/ab/, 'c');"],
  ["result === s.split(',')[0]", 'return s.split(/,/g)[0];'],
  ["result === s.replace(/[ab]/, '-') && result.length === s.length", "return s.replace(/a|b/, '-');"],
  ["!result.includes('a') && !result.includes('b')", "return s.replace(/a|b/g, '');"],
  // One match at the start and one at the end.
  ['result.length <= s.length && s.includes(result)', String.raw`return s.replace(/^\s+|\s+$/g, '');`],
  ["!result.startsWith('/') && !result.endsWith('/')", String.raw`return s.replace(/^\/+|\/+$/g, '');`],
  ["s !== '//' || result === ''", String.raw`return s.replace(/\/+$|^\//g, '');`],
  ["s !== 'aaba' || result === '-b-'", "return s.replace(/^a+|a+$/g, '-');"],
  ["s !== 'aa' || result === '-'", "return s.replace(/a+$|^a/g, '-');"],
  ["s !== 'aa' || result === '--'", "return s.replace(/^a|a+$/g, '-');"],
] as const;
test('proves facts about replace and split with a regular expression', async () => {
  const report = await check(yes.map(([ensures, body], k) => f(ensures, body, 'string', k)).join(''));
  expect(report).toEqual({ verified: yes.map((_, k) => `f${k}`), messages: [] });
}, 60_000);

test.each([
  ['result === s', "return s.replace(/[ab]/, 'a');", 'Postcondition failed'],
  ["!result.includes('a')", "return s.replace(/[ab]+/, '');", 'Postcondition failed'],
  ["!result.endsWith('/')", String.raw`return s.replace(/\/$/, '');`, 'Postcondition failed'],
  ['result !== s', String.raw`return s.replace(/\s+/, '');`, 'Postcondition failed'],
  ["result === ''", 'return s.split(/[ab]/).pop()!;', 'Postcondition failed'],
  ['true', 'return s.split(/[ab]/)[1];', 's.split(/[ab]/)[1] can be undefined'],
  ['true', "return s.replaceAll(/a/, '');", 'replaceAll throws a TypeError without the g flag'],
  ['true', "return s.replace(/a/y, '');", 'the y flag'],
  // Another match can be left, also of the alternative that did not win.
  ["!result.includes('a')", "return s.replace(/a|b/, '');", 'Postcondition failed'],
  ["!result.startsWith('a')", "return s.replace(/^a|b+$/g, '');", 'Postcondition failed'],
  ['true', 'return s.split(/(,)/)[0];', 'a capturing group in split'],
  ['true', 'return s.split(/^a/)[0];', 'the anchors ^ and $ in split'],
  ['true', 'return s.split(/a*/)[0];', 'a pattern that can match an empty string'],
])('rejects %s for %s', async (ensures, body, message) => {
  const report = await check(f(ensures, body));
  expect(report.verified).toEqual([]);
  expect(report.messages.join('\n')).toContain(message);
});

const n = (body: string) => `const i = ${body}; return i;`;
test('proves facts about search and match', async () => {
  const claims: [ensures: string, body: string, result: string][] = [
    ['result === -1 || /[ab]/.test(s[result])', n('s.search(/[ab]/)'), 'number'],
    ["result === s.indexOf('ab')", n('s.search(/ab/)'), 'number'],
    ["result === (s === 'a' ? 0 : -1)", n('s.search(/^a$/)'), 'number'],
    ['result === s.length', n('s.search(/$/)'), 'number'],
    ['!/[ab]/.test(result)', 'const i = s.search(/[ab]/); return i < 0 ? s : s.slice(0, i);', 'string'],
    // Of these patterns only the strings with a match are known.
    ['result >= -1 && result <= s.length', n('s.search(/a|b/)'), 'number'],
    ['result === /(ab|c)d/.test(s)', 'return s.search(/(ab|c)d/) >= 0;', 'boolean'],
    ["result === !s.includes('a')", 'return s.match(/a/) == null;', 'boolean'],
    ["result === s.includes('a')", 'return null !== s.match(/a/g);', 'boolean'],
    ["result === s.includes('a')", 'if (s && s.match(/a/)) return true; return false;', 'boolean'],
    ['result === (s.match(/a/) !== null)', "return s.includes('a');", 'boolean'],
  ];
  const report = await check(claims.map((claim, k) => f(...claim, k)).join(''));
  expect(report).toEqual({ verified: claims.map((_, k) => `f${k}`), messages: [] });
}, 60_000);

test.each([
  ['result <= 0', 's.search(/[ab]/)', 'number', 'Postcondition failed'],
  ['result <= 0', 's.search(/a|b/)', 'number', 'Postcondition failed'],
  ['result === s.length', 's.search(/$/m)', 'number', 'Postcondition failed'],
  ['result === s.length - 1', 's.search(/a$/)', 'number', 'Postcondition failed'],
  ['result === (s.length > 0)', 's.match(/^./) !== null', 'boolean', 'Postcondition failed'],
  // The result of a comparison is never null.
  ["result === s.includes('a')", '(s.match(/a/) !== null) !== null', 'boolean', 'Postcondition failed'],
  [
    'forall(0, 1, (i) => s.search(/[ab]/) <= i)',
    '0',
    'number',
    'String method search is unsupported in a quantifier or an array callback',
  ],
])('rejects %s for %s of a search or match', async (ensures, body, result, message) => {
  const report = await check(f(ensures, `return ${body};`, result));
  expect(report.verified).toEqual([]);
  expect(report.messages.join('\n')).toContain(message);
});

test('search and match agree with Node.js on random inputs', async () => {
  let state = 920;
  const next = (max: number) => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return Math.floor((state / 2147483648) * max);
  };
  const known = ['a|b', '(ab|c)a', '(?:ab)+', 'a*', 'a+?b', '^a|c$', 'a*b*c', '\\ude00|\\n', '[]', '(?:)'];
  const all = [...patterns, ...known, '\\ud83d', '\\ude00', '[^\\w]a?', '\\s'];
  const lines: string[] = [];
  const exact: string[] = [];
  for (let k = 0; k < 60; k++) {
    const pattern = all[next(all.length)]!;
    const flags = pattern.includes('\\\\ud') ? '' : ['', '', 'g', 'i', 's', 'm', 'gim'][next(7)]!;
    const s = Array.from({ length: next(7) }, () => ['a', 'b', 'c', 'A', '\n', '\u{1f600}'][next(6)]).join('');
    const regex = `/${pattern}/${flags}`;
    const search = next(3) > 0;
    const call = search ? `s.search(${regex})` : `s.match(${regex}) ${['===', '!==', '==', '!='][next(4)]} null`;
    // oxlint-disable-next-line no-new-func
    const value: unknown = new Function('s', `return ${call};`)(s);
    const result = search ? 'number' : 'boolean';
    for (const [name, sign] of [
      ['right', '==='],
      ['wrong', '!=='],
    ])
      lines.push(
        `export function ${name}${k}(s: string): ${result} { requires(s === ${JSON.stringify(s)}); ensures((r: ${result}) => r ${sign} ${String(value)}); return ${call}; }`,
      );
    // Without the exact match, only its absence is known, and an index in the empty string.
    if (value === -1 || !search || !s || exactMatch(regex.replace(/g(?=\w*$)/, ''))) exact.push(`right${k}`);
  }
  const report = await check(`import { ensures, requires } from '@verifyscript/core';\n${lines.join('\n')}`);
  expect(report.verified).toEqual(exact);
}, 120_000);

test('rejects a file that replaces exec, and prints the pattern in a runtime check', async () => {
  const code = `/** @param {string} s
 * @returns {string}
 * @ensures result === s || s.includes('a') || s.includes('b') */
export function f(s) { return s.replace(/[ab]/, ''); }\n`;
  expect((await check(code, { isolated: true }, 'js')).verified).toEqual(['f']);
  const own = 'RegExp.prototype.exec = () => null;\n';
  expect((await check(own + code, { isolated: true }, 'js')).verified).toEqual([]);
  const path = join(root, 'guard.ts');
  writeFileSync(
    path,
    `/** @requires s.replace(/[ab]+/, '') === 'c' && s.split(/[ab]/)[0] === 'c'
 * @requires s.search(/[ab]/) === 1 && s.match(/a/g) !== null
 * @ensures true */
export function g(s: string): string { return s; }\n`,
  );
  const { outputs, diagnostics } = await compile([path], { checkedExports: true });
  expect(diagnostics).toEqual([]);
  const javascript = outputs[0]!.javascript.replaceAll(/^import .*$/gm, '').replaceAll('export ', '');
  // oxlint-disable-next-line no-new-func
  const g = new Function(`${javascript}\nreturn g;`)() as (s: string) => string;
  expect(g('cab')).toBe('cab');
  for (const bad of ['caxb', 'abc']) expect(() => g(bad), bad).toThrow();
});

test('agrees with Node.js on random inputs', async () => {
  let state = 391;
  const next = (n: number) => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return Math.floor((state / 2147483648) * n);
  };
  const lines: string[] = [];
  const right: string[] = [];
  const show = (x: unknown) => (x === undefined ? 'undefined' : JSON.stringify(x));
  for (let k = 0; k < 30; k++) {
    const pattern = patterns[next(patterns.length)]!;
    const s = Array.from({ length: next(7) }, () => ['a', 'b', 'c', '\ud83d'][next(4)]).join('');
    const { start, end } = parseMatch(`/${pattern}/`);
    const call =
      start || end || k % 2
        ? `s.replace(/${pattern}/, '${['', 'a', 'cb'][next(3)]}')`
        : `s.split(/${pattern}/)${['[0]', '[1]', '[2]', '.length'][next(4)]}`;
    // oxlint-disable-next-line no-new-func
    const value: unknown = new Function('s', `return ${call};`)(s);
    const result = typeof value === 'number' ? 'number' : 'string | undefined';
    for (const [name, sign] of [
      ['right', '==='],
      ['wrong', '!=='],
    ])
      lines.push(
        `export function ${name}${k}(s: string): ${result} { requires(s === ${show(s)}); ensures((r: ${result}) => r ${sign} ${show(value)}); return ${call}; }`,
      );
    right.push(`right${k}`);
  }
  const report = await check(`import { ensures, requires } from '@verifyscript/core';\n${lines.join('\n')}`);
  expect(report.verified).toEqual(right);
}, 300_000);

test('matchAll saves the original string and keeps the cursors and previous results independent', async () => {
  const report = await check(`
    /** @ensures result */
    function cursors(skip: boolean): boolean {
      let source = 'abaaa';
      const left = source.matchAll(/a+/g);
      const right = source.matchAll(/a+/g);
      source = 'b';
      if (skip) left.next();
      const first = right.next();
      const selected = left.next();
      const last = right.next();
      return !first.done && !selected.done && !last.done &&
        first.value[0] === 'a' && selected.value[0] === (skip ? 'aaa' : 'a') && last.value[0] === 'aaa';
    }
  `);
  expect(report).toEqual({ verified: ['cursors'], messages: [] });
}, 60_000);

test('matchAll refuses a method with a user-defined overload', async () => {
  const report = await check(`
    export {};
    declare global {
      interface String { matchAll(pattern: RegExp): RegExpStringIterator<RegExpExecArray>; }
    }
    /** @ensures result === value.includes('a') */
    function anyRun(value: string): boolean {
      const it = value.matchAll(/a+/g);
      return !it.next().done;
    }
  `);
  expect(report.verified).toEqual([]);
  expect(report.messages.join('\n')).toContain('depends on the overload of matchAll');
});
