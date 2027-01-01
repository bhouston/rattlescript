import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { verify } from '../packages/core/src/index.js';
import { expectProofPair } from './proof-pair.js';

const root = mkdtempSync(join(tmpdir(), 'verifyscript-match-results-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let count = 0;
async function check(code: string, extension = 'ts') {
  const path = join(root, `m${++count}.${extension}`);
  writeFileSync(path, code);
  const { verified, diagnostics } = await verify([path]);
  return { verified, messages: diagnostics.map((d) => d.message) };
}
const f = (body: string, result: string, claim: string) =>
  `/** @ensures target: ${claim} */\nexport function subject(s: string): ${result} { ${body} }\n`;

const proves = (rows: [body: string, result: string, claim: string, wrong: string, value?: string][]) =>
  test.each(rows)('%s', async (body, result, property, replacement, value) => {
    const witness: Record<string, string> = value === undefined ? {} : { $result: value };
    await expectProofPair({ source: f(body, result, property), property, replacement, witness });
  });
const refuses = (rows: [body: string, message: string][]) =>
  test.each(rows)('refuses %s', async (body, message) => {
    const { verified, messages } = await check(f(body, 'unknown', 'true'));
    expect(verified).toEqual([]);
    expect(messages.join('\n')).toContain(message);
  });

const maybe = 'string|undefined';
describe('a group is a text if it takes part in each match', () => {
  proves([
    ['const m = /^(a+)-(?:(b)|c)$/.exec(s); return m ? m[1].length : 1;', 'number', 'result >= 1', 'result === 1'],
    ["const m = s.match(/a(b)c/); return m ? m[1] : '';", 'string', 's.includes(result)', "result === ''"],
    ["const m = s.match(/a(b)?/); return m?.[1] ?? '';", 'string', 's.includes(result)', "result === ''"],
    [
      "const m = /(a)?b/.exec(s); if (!m) return 'x'; const [, a = 'x'] = m; return a;",
      'string',
      "result === 'x' || s.includes(result)",
      's.includes(result)',
    ],
  ]);
  // A literal is new in each call. exec gives its first match, not all.
  proves([
    [
      "const p = /^(a)b/; const m = p.exec(s); return m ? m[1] : '';",
      'string',
      "result === '' || result === s[0]",
      "result === ''",
    ],
    [
      "const m = /^(a)b/g.exec(s); return m ? m[1] : '';",
      'string',
      "result === '' || result === s[0]",
      "result === ''",
    ],
  ]);
  refuses([
    ['const m = /a/g.exec(s); return m ? m[1].length : 0;', maybe],
    ['const m = /^(a+)-(?:(b)|c)$/.exec(s); return m ? m[2].length : 1;', maybe],
    ['const m = /(?!(a))b/.exec(s); return m ? m[1].length : 1;', maybe],
    ['const m = /(?:(a)|b)+/.exec(s); return m ? m[1].length : 1;', maybe],
    ['const m = /(a)/.exec(s); const [, a] = m!; return a;', 'There may be no match here'],
  ]);
});

describe('a group that can be undefined converts to a number', () => {
  const read = (convert: string) =>
    `const m = /^(\\d)?a$/.exec(s); const v = m?.[1]; return v === undefined ? ${convert} : 0;`;
  proves([
    [read('Number(v)'), 'number', 'result === 0 || Number.isNaN(result)', 'result === 0', 'NaN'],
    [
      "const m = /^(\\d)?a$/.exec(s); return m ? Number(m[1] ?? '7') : 0;",
      'number',
      "implies(s === 'b', result === 0)",
      'result === 0',
    ],
    [
      'const m = /^(\\d)?a$/.exec(s); return m ? +m[1] : 0;',
      'number',
      "result === 0 || s !== ''",
      '!Number.isNaN(result)',
    ],
  ]);
});

const date = 'const m = /^(?<year>\\d{4})-(?<month>\\d\\d)(?<rest>x)?$/.exec(s);';
test('exec reads a required capture from a module constant', async () => {
  await expectProofPair({
    source: `const PORT = /^([a-z]+):([0-9]+)$/;
/** @ensures target: implies(text === '', result === null) */
export function subject(text: string): string | null {
  const match = PORT.exec(text);
  return match === null ? null : match[1];
}`,
    property: "implies(text === '', result === null)",
    replacement: "implies(text === '', result !== null)",
    witness: {},
  });
});

describe('named groups', () => {
  test('of a constant pattern', async () => {
    const source = `const PORT = /^([a-z]+):(?<port>[0-9]+)$/;
/** @ensures target: implies(text === '', result === null) && (result === null || text.includes(result)) */
export function subject(text: string): string | null {
  const match = PORT.exec(text);
  return match === null ? null : match[1];
}
/** @ensures result === '' || text.includes(result) */
export function port(text: string): string {
  const match = PORT.exec(text);
  return match?.groups?.port ?? '';
}
`;
    await expectProofPair({
      source,
      property: "implies(text === '', result === null) && (result === null || text.includes(result))",
      replacement: 'result === null',
      witness: {},
    });
  });
  proves([
    [
      `${date} return m?.groups ? m.groups.year : '';`,
      'string',
      "result === '' || s.startsWith(result)",
      'result === s',
    ],
    [
      "const m = /^(?<year>\\d{4})-(?<month>\\d\\d)$/.exec(s); if (!m) return ''; const { month, year: y } = m.groups!; return month + y;",
      'string',
      "result === '' || result.length === 6",
      "result === ''",
    ],
    [`${date} return m?.groups?.rest ?? '-';`, 'string', "result === '-' || s.includes(result)", "result === '-'"],
    [
      "return s.replace(/^(?<a>x)(?<b>y)$/, '$<b>$<a>');",
      'string',
      "implies(s === 'xy', result === 'yx')",
      'result === s',
    ],
  ]);
  refuses([
    [`${date} return m ? m.groups!.rest.length : 0;`, maybe],
    [`${date} return m ? m.groups!.day : 0;`, 'group'],
    [`${date} return m!.groups!.year;`, 'There may be no match here'],
  ]);
});

describe('all matches of a pattern with the g flag', () => {
  proves([
    ['return (s.match(/a/g) ?? []).length;', 'number', "(result > 0) === s.includes('a')", 'result === 0'],
    ['return s.match(/a/g)?.length ?? 0;', 'number', "implies(s === 'aba', result === 2)", 'result <= 1'],
    ['return (s.match(/a/g) || []).length;', 'number', 'result <= s.length', 'result < s.length'],
    [
      "const m = s.match(/a|b/g); return m ? m[0] : '';",
      'string',
      "result === '' || (s.includes(result) && result.length === 1)",
      "result === ''",
    ],
    [
      "let last = 'a'; for (const x of s.match(/a|b/g) ?? []) last = x; return last;",
      'string',
      "result === 'a' || result === 'b'",
      "result === 'a'",
    ],
    ['return s;', 'string', '(s.match(/a/g) ?? []).length <= s.length', '(s.match(/a/g) ?? []).length === 0'],
  ]);
  refuses([
    ["const m = s.match(/a/g); if (!m) return 0; m.push('b'); return m.length;", 'push is supported only'],
    ["const m = s.match(/a/g); if (!m) return 0; m[0] = 'b'; return m[0];", 'Index assignment is supported only'],
    ['const m = s.match(/a/g); if (!m) return 0; m.reverse(); return m[0];', 'Unsupported array method reverse'],
    ['return s.match(/a/g)!.length;', ''],
    ['const m = s.match(/a/g); return m ? m[1] : 0;', 'Array index out of bounds'],
  ]);
});

describe('matchAll in a loop and a copy', () => {
  const visit = (pattern: string, set: string, name = 'm') =>
    `let r = ''; for (const ${name} of s.matchAll(${pattern})) { ${set} } return r;`;
  proves([
    [visit('/~+/g', 'r = m[0];'), 'string', "implies(s === '', result === '')", "result === ''"],
    [visit('/<(\\d)>/g', 'r = m[1];'), 'string', "result === '' || result.length === 1", "result === ''"],
    [visit('/<(\\d)>/g', 'r = d;', '[, d]'), 'string', "result === '' || result.length === 1", "result === ''"],
    [visit('/<(?<d>\\d)>/g', 'r = m.groups!.d;'), 'string', "result === '' || result.length === 1", "result === ''"],
    [
      visit('/a|bc/g', 'r = m[0]; if (r.length > 1) break;'),
      'string',
      'result.length <= 2',
      'result.length <= 1',
      '"bc"',
    ],
    ['return [...s.matchAll(/~+/g)].length;', 'number', "(result > 0) === s.includes('~')", 'result === 0'],
    [
      "const all = [...s.matchAll(/<(\\d)>/g)]; return all.length > 1 ? all[1][1] : '';",
      'string',
      "result === '' || result.length === 1",
      "result === ''",
    ],
    [
      "const all = Array.from(s.matchAll(/a/g)); let r = ''; for (const m of all) r = m[0]; return r;",
      'string',
      "result === '' || result === 'a'",
      "result === ''",
    ],
  ]);
  // Each loop has a match of its own.
  proves([
    [
      'const all = [...s.matchAll(/a|b/g)]; for (const m of all) for (const k of all) if (m[0] !== k[0]) return 1; return 0;',
      'number',
      'result >= 0',
      'result === 0',
    ],
  ]);
  refuses([
    [visit('/<(\\d)?>/g', 'r += m[1].length;'), maybe],
    [visit('/a/g', "m[0] = 'b'; r = m[0];"), 'Index assignment is supported only'],
    [visit('/a/', 'r = m[0];'), 'matchAll throws a TypeError without the g flag'],
    [visit('/a/g', 'r += m.index;'), 'Use the result of match only'],
    ['const all = [...s.matchAll(/a/g)]; return all;', 'Use the matches in all only'],
    ['const all = [...s.matchAll(/a/g)]; return all[0][0];', 'Array index out of bounds'],
  ]);
});

describe('exec with the g flag in a loop', () => {
  const run = (pattern: string, set: string, result = 'r', declare = 'let m;') =>
    `const p = ${pattern}; let r = 0; ${declare} while ((m = p.exec(s)) !== null) { ${set} } return ${result};`;
  proves([
    [run('/[a-z]+/g', 'r++;'), 'number', "result >= 0 && implies(s === '', result === 0)", 'result === 0'],
    [run('/<(\\d)>/g', 'if (m[1].length !== 1) return -1; r++;'), 'number', 'result >= 0', 'result > 0'],
    [
      "let m: RegExpExecArray | null = null; let r = ''; const p = /(?<k>a|b)=/g; while ((m = p.exec(s))) { r = m.groups!.k; } return r;",
      'string',
      'result.length <= 1',
      "result === ''",
    ],
  ]);
  test('sum word lengths with a global match and refute the zero result', async () => {
    // Finding a witness after proving the loop invariant can take more than ten seconds on CI.
    const property = 'result >= 0';
    await expectProofPair(
      {
        source: f(run('/\\b\\w+/g', 'r += m[0].length;'), 'number', property),
        property,
        replacement: 'result === 0',
        witness: {},
      },
      (files) => verify(files, { queryTimeoutMs: 60_000 }),
    );
  });
  const only = 'exec with one is supported only in while';
  const typed = 'let m: RegExpExecArray | null;';
  refuses([
    // The match that is empty does not move lastIndex, so the loop has no end.
    [run('/a*/g', 'r++;'), 'can match the empty string'],
    [run('/(?=a)/g', 'r++;'), 'can match the empty string'],
    [run('/a/g', "r++; s = s + 'a';"), only],
    [run('/a/g', 'r++; p.lastIndex = 0;'), only],
    [run('/a/g', 'r++; p.exec(s);'), only],
    ['const p = /a/g; let r = 0, m; while (r < 3) { r++; while ((m = p.exec(s)) !== null) break; } return r;', only],
    ['const p = /a/g; const m = p.exec(s); return m !== null;', only],
    [run('/a/g', 'r++;', 'm'), 'Use m only in the body of the loop'],
    [run('/a/g', 'r += [1].map(() => m![0].length)[0];', 'r', typed), 'Use m only in the body of the loop'],
    [run('/a/g', "m[0] = 'xx'; r = m[0].length;", 'r', typed), 'Index assignment is supported only'],
    [run('/a(b)?/g', 'r = m[1].length;', 'r', typed), maybe],
    [run('/a/gy', 'r++;'), 'the y flag'],
    ['let r = 0, m; while ((m = /a/g.exec(s)) !== null) r++; return r;', 'Unsupported binary operator ='],
  ]);
  test('in JavaScript', async () => {
    const code = (claim: string) => `/**
 * @param {string} text
 * @returns {int}
 * @ensures ${claim}
 */
export function count(text) {
  const pattern = /[a-z]+/g;
  let count = 0;
  let match;
  while ((match = pattern.exec(text)) !== null) count++;
  return count;
}`;
    expect(await check(code('result >= 0'), 'js')).toEqual({ verified: ['count'], messages: [] });
    const { verified, messages } = await check(code('result === 0'), 'js');
    expect(verified).toEqual([]);
    expect(messages).toEqual([expect.stringMatching(/^Postcondition failed/)]);
  });
});

// Of these matches, only some facts are known. A fact that does not hold would verify each false claim.
test('the facts about all matches hold for what Node.js finds', async () => {
  const patterns = [/<(\d)>/g, /\d(?=x)/g, /^a/g, /a$/g, /a*/g, /^/g, /a|ab/g, /(?!ab)a|b/g, /(a)?b/g];
  const inputs = ['', 'abaab', '<1><2>', '12x3x'];
  const lines = patterns.flatMap((pattern) =>
    inputs.flatMap((input) => {
      const texts = Array.from(input.matchAll(pattern), ([text]) => text);
      const given = `/** @requires s === ${JSON.stringify(input)}\n * @ensures `;
      return [
        `${given}result !== ${texts.length} */ export function NAME(s: string): number { return (s.match(${pattern}) ?? []).length; }`,
        ...texts.map(
          (text, k) =>
            `${given}result !== ${JSON.stringify(text)} */ export function NAME(s: string): string { const all = [...s.matchAll(${pattern})]; return all.length > ${k} ? all[${k}][0] : '!'; }`,
        ),
      ];
    }),
  );
  const { verified, messages } = await check(lines.map((line, i) => line.replace('NAME', 'f' + i)).join('\n'));
  expect(verified).toEqual([]);
  expect(messages.filter((message) => !/^(?:Postcondition failed|Inconclusive)/.test(message))).toEqual([]);
}, 240_000);

test.each([
  ["return s.replace(/a(?=(b))/, (m, b?: string) => b ?? '');", 'result.length <= 4', 'bb'],
  ["return s.replace(/(?<=(a))b/, (m, a?: string) => a ?? '');", 'result.length <= 4', 'aa'],
  ["for (const m of s.matchAll(/a(?=(b))/g)) { if (m[0] === 'a') return m[1]; } return '';", 'result.length >= 0', 'b'],
] as const)('a capture in an assertion can be outside the match: %s', async (body, property, actual) => {
  const source = `/** @requires s === 'ab'
 * @ensures target: ${property} */
export function subject(s: string): string { ${body} }`;
  await expectProofPair({
    source,
    property,
    replacement: `result !== '${actual}'`,
    witness: { s: '"ab"', $result: JSON.stringify(actual) },
  });
});

test('a method can use the required first character of an anchored capture', async () => {
  const source = String.raw`export class Reader {
  /** @ensures line.startsWith('#') || result === 0 */
  level(line: string): number { const m = line.match(/^(#{1,6})\s+/); return m ? (m[1] ?? '').length : 0; }
}`;
  const result = await check(source);
  expect(result.messages).toEqual([]);
  expect(result.verified).toContain('Reader.level');
});

test.each(['/^#?a/', '/^#|a/', '/^#/m', '/^a/i'])(
  'a match of %s does not require its first literal at the start',
  async (pattern) => {
    const initial = pattern.endsWith('i') ? 'a' : '#';
    const result = await check(f(`return ${pattern}.test(s);`, 'boolean', `!result || s.startsWith('${initial}')`));
    expect(result.messages.join()).toContain('Postcondition failed');
  },
);
