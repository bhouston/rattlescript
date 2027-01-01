import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { getContext } from '../packages/ir/src/engine.js';
import { parseMatch, parseRegex, regexTerm } from '../packages/ir/src/regex.js';
import { stringLiteral } from '../packages/ir/src/terms.js';
import { compile, verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-regex-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
function fixture(text: string, ext = 'ts') {
  const file = join(dir, 'input' + ++id + '.' + ext);
  writeFileSync(file, text);
  return file;
}
const prelude = "import { ensures, requires } from '@verifyscript/core';\n";
async function check(body: string) {
  const report = await verify([fixture(prelude + body)]);
  return {
    verified: report.verified,
    messages: report.diagnostics.map((d) => d.message),
    counterexamples: report.diagnostics.map((d) => d.counterexample),
  };
}

test('plain characters use singleton ranges even in a long pattern', () => {
  const regex = parseRegex('/' + 'a'.repeat(1024) + '/');
  if (regex.kind !== 'seq') throw new Error('Expected a sequence');
  const leaves = regex.items.filter((item) => item.kind === 'units');
  expect(leaves).toHaveLength(1024);
  expect(leaves.every(({ units }) => units.ranges.length === 1 && units.size === 1 && units.has(97))).toBe(true);
});

test('membership and extraction share the same character sets but keep distinct matching rules', () => {
  const literal = '/[q-z]+/';
  const membership = parseRegex(literal);
  const match = parseMatch(literal);
  expect(parseRegex(literal)).toBe(membership);
  expect(parseMatch(literal)).toBe(match);
  const run = membership.kind === 'seq' && membership.items[1];
  expect(run && run.kind === 'repeat' && run.body.kind === 'units' && run.body.units).toBe(match.pivot[0]);
  expect(parseRegex('/z+?/')).toBeDefined();
  expect(() => parseMatch('/z+?/')).toThrow('a lazy quantifier');
  expect(() => parseMatch('/^z/m')).toThrow('the m flag');
  expect(parseRegex('/^z/m')).toBeDefined();
});

test.each(['/\\08/', '/[\\09]/', '/\\q/', '/[\\q-z]/', '/[a-\\d]/', '/(?i:b)/', '/\\cA/', '/a/ii'])(
  'refuses unsupported syntax even if the parser normalizes it in %s',
  (literal) => expect(() => parseRegex(literal)).toThrow('Unsupported regular expression'),
);

// Each pattern exercises one construct whose JS meaning differs from a naive
// reading: unanchored search, anchors per alternative, `.` and line
// terminators, \s and Unicode spaces, case folding, empty and
// negated classes, and repetition counts.
const patterns = [
  /ſ/i,
  /[é]/i,
  /[^é]/i,
  /a/,
  /^a/,
  /a$/,
  /^a$/,
  /^$/,
  /^a|b$/,
  /^(?:a|b)$/,
  /^(a|b)+$/,
  /^a*$/,
  /^a+b?$/,
  /^a{2}$/,
  /^a{2,}$/,
  /^a{1,3}$/,
  /^a{0}$/,
  /^a{0,0}b$/,
  /^a*?b+?$/,
  /^.$/,
  /^.$/s,
  /^.*$/,
  /a.b/,
  /^\s+$/,
  /\S/,
  /^\d\D$/,
  /^\w+$/,
  /\W/,
  /^[a-c]$/,
  /^[^a-c]$/,
  // oxlint-disable-next-line no-empty-character-class
  /^[]$/,
  /^[^]$/,
  /^[\d.-]+$/,
  /^[a-c-e]+$/,
  /^[\b]$/,
  /^[^\W]$/,
  /^\ud83d\ude00$/,
  /^[\ud800-\udfff]+$/,
  /😀/,
  /^\x41\u00e9\0$/,
  /^\.\*\+\?\(\)\[\]\{\}\|\/\\\^\$-$/,
  /^[.*+?()[{}|^$]+$/,
  /\t\n\v\f\r/,
  /^a/i,
  /^[a-z]+$/i,
  /^[^a-z]$/i,
  /^K$/i,
  /^s$/i,
  /^\w$/i,
  /^\W$/i,
  /^.$/i,
  /^[^\s]$/i,
  /^a$/m,
  /^a$|^b/m,
  // Punctuation without a backslash. A formatter must not add one.
  /a]/,
  /^[^]]$/,
  /a{,2}/,
  /^{a}$/,
  /(ab|a)(c|bcd)(d*)$/,
  /^(?:a|ab)(?:c|bcd)$/,
  /^(a*)*b$/,
  /^(?:a|)+$/,
  // Anchors inside groups, also where they can never match.
  /(a|^b)/,
  /^([ab]{2}$)/,
  /(^|-)a(-|$)/,
  /(^a|b$)/m,
  /(?:^|\n)b(?:$|\nb)/m,
  /a$b/,
  /a$\nb/m,
  /a(?:b$)?/,
  /(?:^a)?b$/,
  // Lookahead
  /^(?!aa)[ab]{2}$/,
  /a(?=b)/,
  /a(?!b)/,
  /^(?=.*b)(?=.*a)[^c]+$/,
  /^(?!.*(?:aa|bb))[ab]+$/,
  /a(?=b|$)/,
  /a(?!$)/,
  /(?!^)a/,
  /(?=(?!a).)[ab]/,
  /^(?:(?=a)\w)?b/,
  /(?!a)[ab]$/i,
  /a(?!\n|$)/ms,
  // Backreferences
  /^a([-.])b\1c$/,
  /^([ab])\1$/,
  /^([ab])\1$/i,
  /^(a|b|)c\1$/,
  /^([ab]{1,2})\1$/,
  /^([ab])([ab])\2\1$/,
  /^(?:([ab])\1)+$/,
  /([ab])(?!\1)[ab]/,
  /^(([ab])\2)-\1$/,
  // Word boundaries
  /\ba/,
  /a\b/,
  /\Ba\B/,
  /^\b$/,
  /[a-]\b[a-]/,
  /\b(?:a|-)?\b-/,
  /\bs/i,
  // Lookbehind, and ^ after another part
  /(?<=a)b/,
  /(?<!a)b/,
  /(?<=^|-)a/,
  /(?<!^|-)a/m,
  /(?<=a|b)$/,
  /(?<=ab)c/,
  /(?<!ab|^)c/,
  /(?<=^a)b/,
  /(?<=\n)^a/m,
  /a?^b/,
  /[^]^b/m,
  /([ab])(?<=a)\1/,
  // The u flag
  /^.$/u,
  /^.{2}$/u,
  /^[^a]+$/u,
  /^😀$/u,
  /^\u{1f600}|\ud83d$/u,
  /^\ud83d/u,
  /\ude00$/u,
  /[^\u{1f600}]/u,
  /[😀-😂]/u,
  /[^a][^a]/u,
  /k/iu,
  /\u017f/iu,
  /^\W$/iu,
  /[^\W]\b/iu,
  /^\p{ASCII}+$/u,
  /\P{ASCII}/u,
  /\p{White_Space}/u,
  /^(😀|a)\1$/u,
];

// Small deterministic generator over units chosen to separate the cases above.
function random(seed: number) {
  let state = seed;
  const next = () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state / 2147483648;
  };
  const units = [
    'a',
    'A',
    'b',
    'c',
    'd',
    'e',
    'k',
    'K',
    's',
    'S',
    '\u017f', // ſ, upper case S
    '\u212a', // Kelvin sign, lower case k
    'é',
    'É',
    '0',
    '_',
    '-',
    '.',
    ' ',
    '\u00a0',
    '\u2028',
    '\n',
    '\r',
    '\t',
    '\b',
    '\u0000',
    '\ud83d',
    '\ude00',
    '\ud800',
    '\uffff',
    '\ufeff',
  ];
  return () => Array.from({ length: Math.floor(next() * 5) }, () => units[Math.floor(next() * units.length)]).join('');
}

test('regex membership agrees with RegExp.prototype.test on random and boundary strings', async () => {
  const ctx = await getContext();
  const next = random(7);
  const inputs = [
    '',
    'a',
    'aa',
    'aaa',
    'b',
    'ab',
    'ba',
    'abcd',
    'abcdd',
    'xaby',
    'a\nb',
    'a\u2028b',
    'abc',
    '😀',
    '\ud83d',
    'x😀y',
    'Aé\0',
    '.*+?()[]{}|/\\^$-',
    '\t\n\v\f\r',
    'K',
    'k',
    '\u212a',
    's',
    '\u017f',
    ' \u00a0\u2028\ufeff\u3000',
    'a\nb\n',
    'a]',
    'a{,2}',
    '{a}',
    '-a',
    'b-a',
    'a-b',
    '\nb',
    '😀😀',
    '\ude00\ud83d',
    '😁',
    '\ud83da',
    'k\u017f',
  ];
  for (let i = 0; i < 80; i++) inputs.push(next());
  for (const pattern of patterns) {
    const re = regexTerm(ctx, parseRegex(String(pattern)));
    const solver = new ctx.Solver();
    // One query per pattern: some input whose membership differs from Node.
    solver.add(
      ctx.Or(
        ...inputs.map((s) => {
          const member = ctx.InRe(stringLiteral(ctx, s), re);
          return pattern.test(s) ? member.not() : member;
        }),
      ),
    );
    const result = await solver.check();
    if (result !== 'unsat') {
      const wrong = [];
      for (const s of inputs) {
        const one = new ctx.Solver();
        const member = ctx.InRe(stringLiteral(ctx, s), re);
        one.add(pattern.test(s) ? member.not() : member);
        if ((await one.check()) !== 'unsat') wrong.push(s);
      }
      expect({ pattern: String(pattern), wrong }).toEqual({ pattern: String(pattern), wrong: [] });
    }
  }
}, 120_000);

test('a fixed unit beside an unbounded run determines an anchored match at that end', async () => {
  const report = await check(`
    /**
     * @requires /^[A-Z][A-Za-z]*$/.test(s)
     * @ensures result.length === s.length
     */
    export function lowerFirst(s: string) {
      return s.charAt(0).toLowerCase() + s.slice(1);
    }
    /** @ensures !result || (s.length >= 1 && s[s.length - 1] >= '1' && s[s.length - 1] <= '5') */
    export function endsInDigit(s: string) {
      return /^0*[1-5]$/.test(s);
    }
  `);
  expect(report.messages).toEqual([]);
  expect(report.verified).toHaveLength(2);
});

test('a fixed unit beside an unbounded run respects anchors, endpoints and non-ASCII case expansion', async () => {
  const report = await check(`
    /** @ensures !result || s[s.length - 1] <= '4' */
    export function offByOne(s: string) {
      return /^0*[1-5]$/.test(s);
    }
    /**
     * @requires s === '5z'
     * @ensures !result
     */
    export function openEnd(s: string) {
      return /^0*[1-5]/.test(s);
    }
    /**
     * @requires /^İ[a-z]*$/.test(s)
     * @ensures result.length === s.length
     */
    export function expands(s: string) {
      return s.charAt(0).toLowerCase() + s.slice(1);
    }
  `);
  expect(report.messages).toEqual(Array(3).fill('Postcondition failed'));
});

test('regex tests are proved and refuted with JavaScript semantics', async () => {
  // Unanchored: any substring may match. Anchored: the whole string.
  expect(
    (
      await check(`export function f(s: string): boolean {
        requires(/^[a-z]+@[a-z]+\\.com$/.test(s));
        ensures((r: boolean) => r);
        return s.includes('@') && s.length >= 7 && /@/.test(s) && /[a-z]/.test(s);
      }`)
    ).verified,
  ).toEqual(['f']);
  const unanchored = await check(`export function f(s: string): boolean {
    requires(/[0-9]+/.test(s));
    ensures((r: boolean) => r);
    return /^[0-9]+$/.test(s);
  }`);
  expect(unanchored.messages).toEqual(['Postcondition failed']);
  const s = JSON.parse(unanchored.counterexamples[0]!.s!) as string;
  expect([/[0-9]+/.test(s), /^[0-9]+$/.test(s)]).toEqual([true, false]);
  // `.` excludes line terminators, so a newline between a and b refutes this.
  const dot = await check(`export function f(s: string): boolean {
    requires(s.length === 3 && s[0] === 'a' && s[2] === 'b');
    ensures((r: boolean) => r);
    return /a.b/.test(s);
  }`);
  expect(dot.messages).toEqual(['Postcondition failed']);
  expect(/a.b/.test(JSON.parse(dot.counterexamples[0]!.s!) as string)).toBe(false);
  // The non-Unicode i flag keeps ASCII distinct from non-ASCII.
  const fold = await check(`export function f(s: string): boolean {
    requires(/^k$/i.test(s));
    ensures((r: boolean) => r === (s === 'k' || s === 'K'));
    return true;
  }`);
  expect(fold.verified).toEqual(['f']);
});

describe('assertions and backreferences', () => {
  const f = (body: string, claim: string) =>
    `/** @param {string} s\n * @ensures ${claim} */\nexport function f(s) { ${body} }`;
  const cases = [
    ['return /^(?!00)[0-9]{2}$/.test(s);', 'implies(result, s.length === 2)', "implies(result, s !== '01')"],
    ['return /^(?!00)[0-9]{2}$/.test(s);', "implies(result, s !== '00')", "implies(s === '00', result)"],
    [
      'return /^(?!a)[a-z]+$/.test(s);',
      'result === (!/^a/.test(s) && /^[a-z]+$/.test(s))',
      "implies(s.includes('a'), !result)",
    ],
    [
      'return /^[0-9]([-:])[0-9]\\1[0-9]$/.test(s);',
      'implies(result, s.length === 5 && s.charAt(1) === s.charAt(3))',
      "implies(result, s.charAt(1) === '-')",
    ],
    [
      'return /^[0-9]([-:])[0-9]\\1[0-9]$/.test(s);',
      "implies(s === '1-2:3', !result)",
      "implies(s === '1-2-3', !result)",
    ],
    ['return /^([0-9]{2}$)/.test(s);', 'implies(result, s.length === 2)', 'implies(result, s.length === 3)'],
    [
      'return /(^|,)a(,|$)/.test(s);',
      "implies(result, s === 'a' || s.includes(',a') || s.includes('a,'))",
      "implies(result, s.startsWith('a'))",
    ],
    ['return s.match(/a(?=b)/) !== null;', "result === s.includes('ab')", "result === s.includes('a')"],
    // The pattern stands for both cases of each letter.
    ['return /^(?!aa)[ab]+$/.test(s.toLowerCase());', "implies(s === 'Aa', !result)", "implies(s === 'AB', !result)"],
  ] as const;
  test.each(cases)('%s', async (body, claim, wrong) => {
    for (const isolated of [false, true]) {
      const proved = await verify([fixture(f(body, claim), 'js')], { isolated });
      expect(proved.diagnostics.map((d) => d.message)).toEqual([]);
      expect(proved.verified).toEqual(['f']);
      const refuted = await verify([fixture(f(body, wrong), 'js')], { isolated });
      expect(refuted.diagnostics.map((d) => d.message)).toEqual(['Postcondition failed']);
    }
  });
});

test.each([
  ['/a/g', 'Unsupported regular expression /a/g: the g flag makes test() stateful'],
  ['/a/y', 'Unsupported regular expression /a/y: the y flag makes test() stateful'],
  ['/a/v', 'Unsupported regular expression /a/v: the v flag'],
  ['/(.)\\1/', 'Unsupported regular expression /(.)\\1/: a backreference to a group that can match more than 64 texts'],
  [
    '/(a*)\\1/',
    'Unsupported regular expression /(a*)\\1/: a backreference to a group that can match more than 64 texts',
  ],
  ...['(a)?\\1', '(a)|\\1', '\\1(a)', '(a\\1)', '(?:(a)|b)*\\1', '(?=(a))\\1'].map((source) => [
    `/${source}/`,
    `Unsupported regular expression /${source}/: a backreference to a group that is not always matched before it`,
  ]),
  ['/([ab]{3})([ab]{3})([ab]{3})([ab]{3})\\1\\2\\3\\4/', ': too many combinations of its parts'],
  ['/(a)\\2/', 'Unsupported regular expression /(a)\\2/: backreferences'],
  ['/a(?<=ba)/', ': a lookbehind of more than one character after another part'],
  ['/(?<=(?<=a)b)c/', ': an assertion here'],
  ['/(?<=(a))\\1/', ': a backreference to a group that is not always matched before it'],
  ['/(?:\\bx)+/', ': an assertion in a repeated group'],
  ['/(?:.a)+/u', ': a set such as . or [^a] in a repeated group or a lookbehind with the u flag'],
  ['/(?<=.a)b/u', ': a set such as . or [^a] in a repeated group or a lookbehind with the u flag'],
  ['/\\B/u', ': an assertion in a pattern that can match an empty string, with the u flag'],
  ['/(😀)\\1/iu', ': a backreference to a surrogate pair with the i flag'],
  ['/^\\p{L}/u', ': a large Unicode property here'],
  ['/\\-/u', 'Unsupported regular expression'],
  ['/(?:(?!a).)*/', 'Unsupported regular expression /(?:(?!a).)*/: an assertion in a repeated group'],
  ['/\\p{L}/', 'Unsupported regular expression /\\p{L}/: the escape \\p'],
  ['/\\012/', 'Unsupported regular expression /\\012/: the escape \\0'],
  ['/\\u{41}/', 'Unsupported regular expression /\\u{41}/: the escape \\u{41}'],
  ['/[\\d-z]/', 'Unsupported regular expression /[\\d-z]/: a range with a class escape'],
  ['/a{1001}/', 'Unsupported regular expression /a{1001}/: repetition counts above 1000'],
  ['/(/', 'Unsupported regular expression /(/: an unbalanced parenthesis'],
  ['/)/', 'Unsupported regular expression /)/: an unbalanced parenthesis'],
  ['/a{3,2}/', 'Unsupported regular expression /a{3,2}/: an out-of-order repetition count'],
  ['/a**/', 'Unsupported regular expression /a**/: a repeated quantifier'],
  ['/(?:a|$)+/', 'Unsupported regular expression /(?:a|$)+/: an assertion in a repeated group'],
])('rejects %s', (regex, message) => {
  // TypeScript itself rejects some of these; the parser must not depend on that.
  expect(() => parseRegex(regex)).toThrow(message);
});

const matchForm =
  'match is supported only with a regular expression literal, or a constant that holds one. Name its result in a const, compare it with null or use it as a condition, as in s.match(/a/) !== null';
const searchForm = 'search needs one argument, which is a regular expression literal or a constant that holds one';

test('rejected patterns are reported at the literal', async () => {
  const result = await check(
    `export function f(s: string): boolean { return /(?:(?!a).)*b/.test(s) || /a/g.test(s); }`,
  );
  expect(result.messages).toEqual(['Unsupported regular expression /(?:(?!a).)*b/: an assertion in a repeated group']);
});

test.each([
  ["s.match('a') === null", matchForm],
  ['s.match(/a/) === undefined', matchForm],
  ['Boolean(s.match(/a/))', matchForm],
  ["(s.match(/a/) || s) === 'b'", matchForm],
  ['s.match(/a/y) === null', 'Unsupported regular expression /a/y: the y flag makes test() stateful'],
  [
    's.match(/(?:(?!a).)*b/) === null',
    'Unsupported regular expression /(?:(?!a).)*b/: an assertion in a repeated group',
  ],
  ["s.search('a.') === 0", searchForm],
  ['s.search(/a/y) === 0', 'Unsupported regular expression /a/y: the y flag makes test() stateful'],
  ['s.search(/(?:\\ba)*/) === 0', 'Unsupported regular expression /(?:\\ba)*/: an assertion in a repeated group'],
  ['(/a/g).test(s)', 'Unsupported regular expression /a/g: the g flag makes test() stateful'],
  ['/a/.exec(s) === null', 'Only regex.test(s) with a regular expression literal and a string argument is supported'],
])('rejects %s', async (expr, message) => {
  const result = await check(`export function f(s: string): boolean { return ${expr}; }`);
  expect(result.messages).toEqual([message]);
});

test('a large Unicode property has bounds, which the claims of a contract have to respect', async () => {
  const claims = [
    ["implies(result, s !== '')", "implies(result, s !== 'abc')"],
    ["implies(s === 'été' || s === '日本', result)", "implies(s === '\\u0100', !result)"],
    ["implies(s.includes(' '), !result)", "implies(s.includes(' '), result)"],
    // A letter above U+00FF is only known to be possible.
    ["implies(result, !s.startsWith('-'))", "implies(s === '\\u0101', result)"],
  ];
  const f = (claim: string, k: number) =>
    `/** @ensures ${claim} */\nexport function f${k}(s: string): boolean { return /^[\\p{L}\\p{N}]+$/u.test(s); }\n`;
  const report = await check(claims.flat().map(f).join(''));
  expect(report.verified).toEqual(['f0', 'f2', 'f4', 'f6']);
  expect(report.messages).toEqual(claims.map(() => 'Postcondition failed'));
  expect(() => parseRegex('/(?!\\p{L})a/u')).toThrow('a large Unicode property in a negative lookahead or lookbehind');
  // Less is known of a cased string, but nothing wrong.
  const cased = await check(`/** @ensures implies(s === 'a', !result) */
export function up(s: string): boolean { return /^\\p{Lu}+$/u.test(s.toUpperCase()); }`);
  expect(cased.verified).toEqual([]);
});

test('checked exports evaluate regex preconditions at runtime', async () => {
  const file = fixture(
    `export function code(s: string): string
  requires /^[A-Z]{3}$/.test(s);
  ensures result.length === 3;
{
  return s;
}
`,
    'vts',
  );
  const { diagnostics, outputs } = await compile([file], { checkedExports: true });
  expect(diagnostics).toEqual([]);
  const { javascript } = outputs[0]!;
  const module = await import(/* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(javascript));
  expect(module.code('ABC')).toBe('ABC');
  expect(() => module.code('ABCD')).toThrow('precondition failed');
});

const named = (declaration: string, rest = '', body = 'return re.test(s);', claim = "implies(s === '', !result)") =>
  `${declaration}
/** @param {string} s
 * @returns {${body.includes('test') ? 'boolean' : 'string'}}
 * @ensures ${claim} */
export function f(s) { ${body} }
${rest}`;
const verified = async (code: string) => (await verify([fixture(code, 'js')])).verified;

test('a top-level constant stands for its regular expression', async () => {
  expect(await verified(named('const re = /\\s/;'))).toEqual(['f']);
  expect(await verified(named('var re = /\\s/;'))).toEqual(['f']);
  expect(await verified(named('const re = /\\s*/;'))).toEqual([]);
  const replace = "return s.replace(re, '');";
  expect(await verified(named('const re = /a/g;', '', replace, "!result.includes('a')"))).toEqual(['f']);
  expect(await verified(named('const re = /a/;', '', replace, "!result.includes('a')"))).toEqual([]);
  const split = 'return s.split(re)[0] ?? s;';
  expect(await verified(named('const re = /,/;', '', split, "!result.includes(',')"))).toEqual(['f']);
}, 60_000);

test.each([
  ['parentheses', 'const re = (/\\s/);', 'return (re).test(s);'],
  ['a type assertion', 'const re = /\\s/ as RegExp;', 'return (re as RegExp).test(s);'],
  ['search with the g flag', 'const re = /\\s/g;', 'return s.search(re) !== -1;'],
  ['match with the g flag', 'const re = (/\\s/g);', 'return s.match((re)) !== null;'],
  ['a literal', '', 'return (/\\s/).test(s);'],
])('looks through %s', async (_, declaration, body) => {
  const code = (claim: string) =>
    `${declaration}\n/** @ensures ${claim} */\nexport function f(s: string): boolean { ${body} }\n`;
  expect((await verify([fixture(code("result === (s !== s.replace(/\\s/, ''))"))])).verified).toEqual(['f']);
  expect((await verify([fixture(code("result === s.includes(' ')"))])).verified).toEqual([]);
});

test.each([
  ['another value', 'var re = /\\s/;', 'export function h() { re = /x*/; }'],
  ['let', 'let re = /\\s/;', ''],
  ['another method', 'const re = /\\s/;', 're.test = () => true;'],
  ['another method in parentheses', 'const re = (/\\s/);', '(re).test = () => true;'],
  ['a cast', 'const re = /\\s/;', '(/** @type {any} */ (re)).test = () => true;'],
  ['source assignment', 'const re = /a/;', "re.source = 'x';"],
  [
    'search of another object',
    'const re = /\\s/;',
    '/** @param {any} o */\nexport const h = (o) => { o.search(re); };',
  ],
  ['a computed name', 'const re = /\\s/;', "re['test'] = () => true;"],
  ['a symbol', 'const re = /\\s/;', "re[Symbol.replace] = () => 'x';"],
  ['compile', 'const re = /\\s/;', "re.compile('x*');"],
  ['another name', 'const re = /\\s/;', 'const other = re; other.test = () => true;'],
  ['an argument', 'const re = /\\s/;', 'Object.assign(re, { test: () => true });'],
  ['a property', 'const re = /\\s/;', 'export const o = { re };'],
  ['an export', 'export const re = /\\s/;', ''],
  ['a later export', 'const re = /\\s/;', 'export { re };'],
  ['a frozen one with a state', 'export const re = Object.freeze(/\\s/g);', ''],
  ['another Object', 'const Object = { freeze: () => /x*/ };\nexport const re = Object.freeze(/\\s/);', ''],
  ['compile of a frozen one', 'export const re = Object.freeze(/\\s/);', "re.compile('x*');"],
  ['another name of a frozen one', 'const re = Object.freeze(/\\s/);', 'export const other = re;'],
  ['eval next to a frozen one', 'export const re = Object.freeze(/\\s/);', 'eval("re.compile(\'x*\')");'],
  ['eval', 'const re = /\\s/;', "eval('re.test = () => true');"],
])('a regular expression that can change is no constant: %s', async (_, declaration, rest) => {
  expect(await verified(named(declaration, rest))).toEqual([]);
});

test('another script could change the regular expression of a script', async () => {
  const script = named('const re = /\\s/;').replace('export function', 'function');
  expect(await verified(script)).toEqual([]);
  expect(await verified(script + 'export {};')).toEqual(['f']);
});

test.each(['/a/gi', String.raw`/a\/b[/]\d+/y`, '/(?:)/'])(
  'reads source and typeof for %s without changing lastIndex',
  async (pattern) => {
    const re = new Function('return ' + pattern)() as RegExp;
    const code = (post: string) => `const re = (${pattern}) as RegExp;
 /** @ensures ${post} */
 export function f(): string { return typeof re === 'object' ? re.source : 'wrong'; }
 /** @ensures result === 'object' */
 export function tag(): string { return typeof ${pattern}; }
 /** @ensures result === ${JSON.stringify(re.source)} */
 export function literal(): string { return (${pattern}).source; }`;
    expect((await check(code('result === ' + JSON.stringify(re.source)))).messages).toEqual([]);
    expect((await check(code("result === 'wrong'"))).messages).toEqual(['Postcondition failed']);
  },
);

test('fresh RegExp tests start at zero and respect sticky matching', async () => {
  const r = await check(`const R = '^[0-9]+$';
 const flags = 'g';
 /** @ensures result === /^[0-9]+$/.test(s) */
 export function dig(s: string): boolean { return new RegExp(R, flags).test(s); }
 /** @ensures !result */
 export function sticky(): boolean { return new RegExp('a|b', 'y').test('xb'); }
 /** @ensures result */
 export function wrong(): boolean { return new RegExp('a', 'y').test('xa'); }`);
  expect(r.messages).toEqual(['Postcondition failed']);
  expect(r.verified.toSorted()).toEqual(['dig', 'sticky']);
});

test('a constant RegExp assembled from earlier literals remains subject to mutation checks', async () => {
  const code = (extra: string, flags = '') =>
    "const part = '[0-9]';\nconst re = new RegExp(`^${part}+$`, '" +
    flags +
    "');\n" +
    extra +
    `
 /** @ensures result === /^[0-9]+$/.test(s) */
 export function digits(s: string): boolean { return re.test(s); }`;
  expect((await check(code(''))).verified).toEqual(['digits']);
  expect((await check(code('export { re };'))).verified).toEqual([]);
  expect((await check(code('', 'g'))).verified).toEqual([]);
});

describe('a string type that hides another object', () => {
  const head = `const re = /^ok$/;
/** @ensures s !== 'ok' || result */
export function test(s: string): boolean { return re.test(s); }
`;
  const liar = (change: string, method = 'search') =>
    `const liar: any = { ${method}: (r: any) => { ${change} } };\nconst text: string = liar;\n`;
  const compiles = liar("r.compile('no');");
  const contract = '/** @ensures true */\nexport function f';
  const messages = async (code: string) => (await verify([fixture(head + code)])).diagnostics.map((d) => d.message);
  const changed = expect.stringMatching(/^re is a regular expression that other code could change/);

  test.each([
    ['a constant', compiles + 'text.search(re);'],
    ['a cast', compiles + '(liar as string).search(re);'],
    ['a replacement', liar("r.compile('no');", 'replace') + "text.replace(re, '');"],
    ['another prototype', liar('Object.setPrototypeOf(r, { test: () => false });') + 'text.search(re);'],
    ['a symbol', liar('r[Symbol.search] = () => 0;') + 'text.search(re);'],
    ['other flags', liar("Object.defineProperty(r, 'flags', { value: '' });") + 'text.search(re);'],
    ['a parameter without a contract', compiles + 'function g(s: string) { return s.search(re); }\ng(liar);'],
    ['a parameter that is assigned', compiles + contract + '(s: string): number { s = liar; return s.search(re); }'],
    ['a default value', compiles + contract + '(s: string = liar): number { return s.search(re); }'],
    ['a let', compiles + "let t = 'a';\nt = liar;\nt.search(re);"],
    ['a pattern', compiles + "let t = 'a';\n[t] = [liar];\nt.search(re);"],
    ['a loop', compiles + 'for (const t of [liar] as string[]) t.search(re);'],
    ['the result of its own method', compiles + 'text.slice(1).search(re);'],
  ])('can change a private pattern: %s', async (_, code) => {
    expect(await messages(code)).toContainEqual(changed);
  });

  test('does not matter where the code shows a string', async () => {
    const engine = 'export interface Engine { compile(schema: string): string }\n';
    const code = (claim: string) => `${engine}/** @ensures ${claim} */
export function f(s: string): string { return s.replace(re, ''); }
/** @ensures ${claim} */
export const g = (s: string): string => { const t = s + ''; return t.slice(0).replace(re, ''); };
export const found = 'x'.search(re);`;
    const { verified, diagnostics } = await verify([fixture(head + code("s !== 'ok' || result === ''"))]);
    expect(diagnostics).toEqual([]);
    expect(verified).toEqual(expect.arrayContaining(['test', 'f', 'g']));
    expect(await messages(code("s !== 'ok' || result === 'ok'"))).toEqual([
      'Postcondition failed',
      'Postcondition failed',
    ]);
  });

  test('does not matter where no code can change a pattern', async () => {
    expect(await messages('export function g(s: string) { return s.search(re); }')).toEqual([]);
  });
});

describe.each([false, true])('one of several constant patterns, isolated=%s', (isolated) => {
  const run = async (rest: string, body: string, claim: string) => {
    const code = `const digits = /^[0-9]+$/;
const plain = /^[1-9][0-9]*$/;
const patterns = { DE: /^[0-9]{5}$/, US: /^[0-9]{5}(-[0-9]{4})?$/, 'x-y': /^\\$$/i };
${rest}
/**
 * @param {string} s
 * @param {boolean} strict
 * @param {'DE' | 'US'} key
 * @param {string} name
 * @returns {boolean}
 * @ensures ${claim}
 */
export function f(s, strict, key, name) { ${body} }
`;
    const report = await verify([fixture(code, 'js')], { isolated });
    return { verified: report.verified, messages: report.diagnostics.map((d) => d.message).join('\n') };
  };
  test.each([
    [
      'const p = strict ? plain : digits; return p.test(s);',
      'implies(result, digits.test(s))',
      'implies(result, plain.test(s))',
    ],
    [
      'return (strict ? plain : digits).test(s);',
      'implies(strict && result, plain.test(s))',
      'implies(result, strict)',
    ],
    [
      "const p = strict ? plain : name === '' ? /^a$/ : digits; return p.test(s);",
      "implies(!strict && name === '', result === (s === 'a'))",
      "implies(!strict, result === (s === 'a'))",
    ],
    ['const p = digits; return p.test(s) && p.test(s);', 'result === digits.test(s)', 'result'],
    // The condition has its value from before the assignment.
    [
      'const p = strict ? plain : digits; strict = false; return p.test(s);',
      "implies(result, s !== '')",
      'result === digits.test(s)',
    ],
    [
      'return patterns[key].test(s);',
      "implies(key === 'DE' && result, s.length === 5)",
      'implies(result, s.length === 5)',
    ],
    [
      'const p = patterns[key]; return p.test(s);',
      'implies(result, s.length === 5 || s.length === 10)',
      'implies(result, s.length === 10)',
    ],
    [
      "return patterns.DE.test(s) || patterns['x-y'].test(s);",
      "implies(result, s.length === 5 || s === '$')",
      'implies(result, s.length === 5)',
    ],
    [
      'return (strict ? patterns[key] : digits).test(s);',
      'implies(!strict, result === digits.test(s))',
      'result === digits.test(s)',
    ],
    [
      "return name in patterns && s === '';",
      "implies(result && name !== 'DE' && name !== 'US' && name.length === 3, name === 'x-y')",
      "implies(result, name === 'DE')",
    ],
  ])('%s', async (body, claim, wrong) => {
    expect(await run('', body, claim)).toEqual({ verified: ['f'], messages: '' });
    const refuted = await run('', body, wrong);
    expect(refuted.verified).toEqual([]);
    expect(refuted.messages).toMatch(/^(Postcondition failed|Inconclusive)/);
  });
  test.each([
    ['export const leak = () => patterns.DE;', 'patterns[key]'],
    ['export function other() { patterns.DE = /x/; }', 'patterns[key]'],
    ['export function other() { return patterns; }', 'patterns[key]'],
    ['export function other() { return Object.values(patterns); }', 'patterns[key]'],
    ['export function other() { return { ...patterns }; }', 'patterns[key]'],
    ["export function other() { const p = patterns.DE; p.compile('x'); }", 'patterns[key]'],
    ['export function other() { patterns.DE.lastIndex = 3; }', 'patterns[key]'],
    ['export { patterns };', 'patterns[key]'],
    [
      'export function other(/** @type {boolean} */ a) { const p = a ? digits : plain; return p; }',
      '(strict ? plain : digits)',
    ],
    [
      "export function other(/** @type {boolean} */ a) { const p = a ? digits : plain; p.compile('x'); }",
      '(strict ? plain : digits)',
    ],
    ['const all = [digits]; export { all };', '(strict ? plain : digits)'],
  ])('refuses a pattern that other code gets: %s', async (rest, pattern) => {
    const report = await run(rest, `return ${pattern}.test(s);`, "implies(s === '', !result)");
    expect(report.verified).not.toContain('f');
    expect(report.messages).not.toBe('');
  });
  test.each([
    ['let p = strict ? plain : digits; return p.test(s);', ''],
    ['const p = strict ? /a/g : digits; return p.test(s);', 'the g flag makes test() stateful'],
    ['const p = strict ? plain : digits; return p.source === s;', ''],
    ['return patterns[/** @type {any} */ (name)].test(s);', ''],
    ['return patterns.FR.test(s);', ''],
    ['return Object.freeze({ a: /a/ }).a.test(s);', ''],
  ])('refuses %s', async (body, message) => {
    const report = await run('', body, 'true');
    expect(report.verified).toEqual([]);
    expect(report.messages).toContain(message);
    expect(report.messages).not.toBe('');
  });
});

test('a frozen table of patterns can change', async () => {
  const code = `export const patterns = Object.freeze({ DE: /^a$/ });
/** @param {string} s @returns {boolean} @ensures implies(result, s === 'a') */
export function f(s) { return patterns.DE.test(s); }`;
  const report = await verify([fixture(code, 'js')]);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]!.message).toContain('Other code can change its regular expressions');
});

test('literal alternatives decide membership even with a long optional suffix (#3133)', async () => {
  const source = String.raw`
    /** @ensures implies(id === "" || id === "task-" || id === "build" || id === "task-1a", result === undefined) */
    export function numbered(id: string): string | undefined {
      const match = /^task(?:name)?-(\d+)(?:-[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})?$/i.exec(id);
      return match === null ? undefined : match[1];
    }`;
  let steps = 0;
  const proved = await verify([fixture(source)], {
    queryResourceLimit: 100_000,
    onQuery: ({ resources }) => (steps += resources),
  });
  expect(steps).toBeLessThan(10_000);
  expect(proved.diagnostics.map((d) => d.message)).toEqual([]);
  expect(proved.verified).toEqual(['numbered']);
  const refuted = await verify([fixture(source.replace('task-1a', 'task-1'))]);
  expect(refuted.diagnostics.map((d) => d.message)).toEqual(['Postcondition failed']);
});
