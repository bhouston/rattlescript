import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/index.js';
import { expectProofPair } from './proof-pair.js';

// Splits that only their array describes: with a limit, with a separator that is a variable or a pattern whose match is
// not told exactly, and without a name.
const root = mkdtempSync(join(tmpdir(), 'verifyscript-split-forms-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let count = 0;
async function check(source: string, extension = 'ts', options: { isolated?: boolean } = {}) {
  const path = join(root, `m${++count}.${extension}`);
  writeFileSync(path, source);
  const report = await verify([path], options);
  return { verified: report.verified, messages: report.diagnostics.map((d) => d.message) };
}

type Case = [params: string, result: string, ensures: string, body: string];
const print = ([params, result, ensures, body]: Case, k: number) =>
  `/** @ensures ${ensures} */\nexport function f${k}(${params}): ${result} { ${body} }\n`;
const texts = ['', ',', 'a', 'a,b', ',a,,b', 'aaa', 'a\r\nb\rc\n', 'x and y or z', 'a=b=c', '\n\r', 'a, b,c'];
const samples: Record<string, unknown[]> = {
  s: texts,
  t: ['', ',', 'a', 'aa', '$&', '\n'],
  n: [0, 1, 2, 3, -1, 2 ** 32, 2 ** 32 + 1, 0.5, 1.5, -0.5, 2 ** 53, NaN, Infinity, -Infinity],
};

/** The claims hold in Node for the samples, and the verifier proves them. */
async function prove(cases: Case[]) {
  const source = cases.map(print).join('');
  const code = await import(
    /* @vite-ignore */ 'data:text/javascript,' +
      encodeURIComponent(ts.transpile(source, { target: ts.ScriptTarget.ESNext }))
  );
  for (const [k, [params, , ensures]] of cases.entries()) {
    const names = params.split(', ').map((param) => param.split(':')[0]!);
    const holds = new Function(...names, 'result', `return ${ensures}`);
    const inputs = names.reduce<unknown[][]>(
      (all, name) => all.flatMap((a) => samples[name]!.map((x) => [...a, x])),
      [[]],
    );
    for (const input of inputs) expect(holds(...input, code[`f${k}`](...input)), print(cases[k]!, k)).toBe(true);
  }
  expect(await check(source)).toEqual({ verified: cases.map((_, k) => `f${k}`), messages: [] });
}

const st = 's: string, t: string';
test(
  'a separator that is a variable can be empty',
  () =>
    prove([
      [st, 'number', "t === '' ? result === s.length : result >= 1", 'return s.split(t).length;'],
      [st, 'number', "t === '' || (result === 1) === !s.includes(t)", 'const p = s.split(t); return p.length;'],
      [st, 'string', "t === '' || (s.startsWith(result) && !result.includes(t))", "return s.split(t)[0] ?? '';"],
      [st, 'string', "t === '' || (s.endsWith(result) && !result.includes(t))", "return s.split(t).at(-1) ?? '';"],
      [st, 'readonly string[]', "t === '' || result.every((x) => !x.includes(t))", 'return s.split(t);'],
      [st, 'readonly string[]', "t !== '' || result.every((x) => x.length === 1)", 'return s.split(t);'],
      [st, 'string', 'result === s', 'return s.split(t).join(t);'],
      [st, 'string', "t === '' || s.includes(t) || result === '-'", "const [, v = '-'] = s.split(t); return v;"],
    ]),
  240_000,
);

test(
  'a limit keeps the first parts, modulo 2^32',
  () =>
    prove([
      [
        's: string, n: number',
        'number',
        '!(n >= 0) || result <= n',
        "return Number.isSafeInteger(n) ? s.split(',', n).length : 0;",
      ],
      ['s: string', 'readonly string[]', 'result.length >= 1 && result.length <= 2', "return s.split(',', 2);"],
      ['s: string', 'string', "!result.includes('=') && s.startsWith(result)", "return s.split('=', 1)[0];"],
      ['s: string', 'string | undefined', "(result === undefined) === !s.includes('=')", "return s.split('=', 2)[1];"],
      ['s: string', 'string | undefined', 'result === undefined', "const p = s.split('=', 2); return p[2];"],
      ['s: string', 'number', 'result === 0', "return s.split(',', 0).length;"],
      ['s: string', 'number', "result === s.split(',').length", "return s.split(',', -1).length;"],
      ['s: string', 'number', 'result === 1', "return s.split(',', 4294967297).length;"],
      ['s: string', 'boolean', "result === (s === '')", "return s.split('', 3).length === 0;"],
      ['s: string', 'string', "s.includes('=') || result === '-'", "const [, v = '-'] = s.split('=', 2); return v;"],
      ['s: string', 'number', 'result <= 1', "const p = s.split('/', 2); p.shift(); return p.length;"],
    ]),
  240_000,
);

const lines = String.raw`/\r\n|\n|\r/`;
const noBreak = "!result.includes('\\n') && !result.includes('\\r')";
test(
  'a pattern with alternatives separates the parts',
  () =>
    prove([
      ['s: string', 'number', 'result >= 1 && result <= s.length + 1', `return s.split(${lines}).length;`],
      ['s: string', 'string', `${noBreak} && s.startsWith(result)`, `return s.split(${lines})[0];`],
      ['s: string', 'string', `${noBreak} && s.endsWith(result)`, `return s.split(${lines}).pop()!;`],
      ['s: string', 'string', "s !== 'a\\r\\nb' || result === 'b'", `return s.split(${lines})[1] ?? '-';`],
      ['s: string', 'readonly string[]', "result.every((x) => !x.includes('\\n'))", `return s.split(${lines});`],
      ['s: string', 'readonly string[]', "result.every((x) => !x.includes('and'))", 'return s.split(/and|or/);'],
      ['s: string', 'number', "s.includes('b') || result === 1", 'return s.split(/(?:ab|cb)+?/).length;'],
    ]),
  240_000,
);

test(
  'the last part of any separator ends the string',
  () =>
    prove([
      ['s: string', 'string', 's.endsWith(result)', String.raw`return s.split(/\r?\n/).at(-1) ?? '';`],
      [
        's: string',
        'string',
        "s.endsWith(result) && !result.includes(',')",
        String.raw`return s.split(/,\s*/).pop()!;`,
      ],
      ['s: string', 'string', "s.endsWith(result) && !result.includes('aa')", "return s.split('aa').pop()!;"],
    ]),
  120_000,
);

test('searches an array without a name, also in a contract and in a method', async () => {
  await prove([
    [
      's: string',
      'string',
      "s !== '' || result === ''",
      "return s.split('\\n').find((x) => !x.startsWith('*')) ?? '';",
    ],
    ['s: string', 'boolean', "s !== '' || !result", "return s.split('\\n').includes('VIEW');"],
    [
      's: string',
      'boolean',
      "result === s.split('.').includes('x')",
      "const p = s.split('.'); return p.includes('x');",
    ],
    ['s: string', 'number', "result < s.split(',').length", "return s.split(',').indexOf('a');"],
    ['s: string', 'boolean', "!result || s.includes('ab')", "return s.split(',').some((x) => x === 'ab');"],
  ]);
  const code = `export class C {
  /** @ensures !result || s !== '' */
  f(s: string): boolean { return s.split(',').includes('a'); }
}`;
  expect(await check(code)).toEqual({ verified: ['C.f'], messages: [] });
}, 240_000);

test(
  'join with another separator replaces each one',
  () =>
    prove([
      ['s: string', 'string', "!result.includes('/')", "return s.split('/').join('-');"],
      ['s: string', 'string', "result === s.replaceAll('aa', '-')", "return s.split('aa').join('-');"],
      // No $ in the text stands for a match.
      ['s: string', 'string', "s !== ',' || result === '$&'", "return s.split(',').join('$&');"],
      [st, 'string', "s.includes(',') || result === s", "return s.split(',').join(t);"],
    ]),
  120_000,
);

const subject = (params: string, result: string, property: string, body: string, requires = 'true') =>
  `/** @requires ${requires}\n * @ensures target: ${property} */\nexport function subject(${params}): ${result} { ${body} }\n`;
test.each<[string, string, string, string, string, Record<string, string>, string?]>([
  [
    st,
    'number',
    'result >= 1',
    'result >= 2',
    'return s.split(t).length;',
    { s: '"a"', t: '","' },
    "s === 'a' && t === ','",
  ],
  // An empty separator gives the code units.
  [
    st,
    'number',
    'result === 0',
    'result >= 1',
    'return s.split(t).length;',
    { s: '""', t: '""' },
    "s === '' && t === ''",
  ],
  [
    's: string',
    'number',
    'result === 2',
    'result === 3',
    "return s.split(',', 2).length;",
    { s: '"a,b,c"' },
    "s === 'a,b,c'",
  ],
  ['s: string', 'number', 'result === 0', 'result >= 1', "return s.split(',', 0).length;", { s: '"a"' }, "s === 'a'"],
  [
    's: string',
    'string',
    "result === 'b'",
    "result === ''",
    String.raw`return s.split(/\r?\n/).at(-1)!;`,
    { s: '"a\\u000ab"' },
    "s === 'a\\nb'",
  ],
  ['s: string', 'boolean', 'result', '!result', "return s.split('.').includes('x');", { s: '"a.x"' }, "s === 'a.x'"],
  // The last code unit of the replacement forms a new separator with the following text.
  [
    's: string',
    'string',
    "result === '😀ab'",
    "!result.includes('ab')",
    "return s.split('ab').join('😀a');",
    { s: '"abb"' },
    "s === 'abb'",
  ],
  [
    's: string',
    'string',
    "result === 'a-b'",
    "result.includes('/')",
    "return s.split('/').join('-');",
    { s: '"a/b"' },
    "s === 'a/b'",
  ],
])(
  '%s, %s: %s holds, and %s does not',
  async (params, result, property, replacement, body, witness, requires) => {
    await expectProofPair({
      source: subject(params, result, property, body, requires),
      property,
      replacement,
      witness: expect.objectContaining(witness) as unknown as Record<string, string>,
    });
  },
  120_000,
);

test('a trimmed part is a part of the string', async () => {
  const first = (found: string) =>
    `for (const raw of s.split('\\n')) { const line = raw.trim(); ${found} } return undefined;`;
  await prove([
    ['s: string', 'string | undefined', 'result === undefined || s.includes(result)', first('if (line) return line;')],
    [
      's: string',
      'string | undefined',
      'result === undefined || s.includes(result)',
      first("if (line.startsWith('a')) return line.slice(1).trimStart();"),
    ],
    ['s: string', 'string', 's.includes(result)', "return s.split(',')[0].trimEnd();"],
  ]);
  const wrong = `/** @ensures s.includes(result) */\nexport function f(s: string): string { return s.trim() + 'a'; }`;
  expect(await check(wrong)).toEqual({ verified: [], messages: ['Postcondition failed'] });
}, 120_000);

test('some parts joined again are not longer than the string', async () => {
  const joined = "s.split('/').filter((part) => part !== '.')";
  await prove([
    ['s: string', 'string', 'result.length <= s.length', `const p = ${joined}; return p.join('/');`],
    ['s: string', 'string', 'result.length <= s.length', `const p = ${joined}; return p.join('');`],
    ['s: string', 'string', 'result.length <= s.length', "const p = s.split(/\\s+/); return p.join(' ');"],
    [
      's: string',
      'string | undefined',
      "s !== '' || result === undefined",
      `const named = ${joined}; const rest = named.join('/').replace(/\\/+$/, ''); if (rest === '') return undefined;
      const parts = rest.split('/'); return parts.some((part) => part === '' || part === '..') ? undefined : rest;`,
    ],
  ]);
  const wrong = (separator: string) => `/** @ensures result.length <= s.length */
export function f(s: string): string { const p = ${joined}; return p.join('${separator}'); }`;
  expect((await check(wrong('--'))).verified).toEqual([]);
}, 240_000);

test('a wrong contract on a part between alternatives fails', async () => {
  const source = (wrong: string) => `/** @ensures result !== '${wrong}' */
export function f(s: string): string { return s.split(${lines})[1] ?? '-'; }`;
  expect(await check(source('\\r'))).toEqual({ verified: ['f'], messages: [] });
  expect(await check(source('q'))).toEqual({ verified: [], messages: ['Postcondition failed'] });
}, 60_000);

test('a wrong contract with a search in a split fails', async () => {
  const report = await check(`/** @ensures result === path.split('.').includes('y') */
export function hasX(path: string): boolean { const parts = path.split('.'); return parts.includes('x'); }`);
  expect(report).toEqual({ verified: [], messages: ['Postcondition failed'] });
});

test.each([
  ["return s.split(',', 2)[1];", "s.split(',', 2)[1] can be undefined"],
  ['return s.split(t)[0];', 's.split(t)[0] can be undefined'],
  ['const p = s.split(t); return p[1];', 'p[1] can be undefined'],
  ['const p = s.split(t); return p[n];', 'Array index out of bounds'],
  ["return s.split(',')[n];", 'Array index out of bounds'],
  ['return s.split(/(,)|;/)[0];', 'a capturing group in split'],
  ['return s.split(/^a|b/)[0];', 'the anchors ^ and $ in split'],
  ['return s.split(/a*|b/)[0];', 'a pattern that can match an empty string'],
  ["return s.split(',', n > 1 ? n : undefined)[0];", 'Expected number, got number|undefined'],
  ["return a.every((x) => x.split(',').includes('a')) ? 'a' : '';", 'Inside a callback or a quantifier'],
  ["return s.split(',').at(-2) ?? '';", 'or -1'],
])('refuses %s', async (body, message) => {
  const report = await check(
    `import type { int } from '@verifyscript/core';
/** @ensures true */
export function f(s: string, t: string, n: int, a: readonly string[]): string { ${body} }`,
  );
  expect(report.verified).toEqual([]);
  expect(report.messages.join('\n')).toContain(message);
});

test('no part has a character that a replacement removed', async () => {
  const lines = (text: string) => `const p = s.replace(/\\r\\n?/g, '${text}').split(/\\n|;/); return p;`;
  const claim = "result.every((line) => !line.includes('\\r') && !line.includes('\\n'))";
  await prove([['s: string', 'readonly string[]', claim, lines('\\n')]]);
  const wrong = `/** @ensures ${claim} */\nexport function f(s: string): readonly string[] { ${lines('$&')} }`;
  expect((await check(wrong)).verified).toEqual([]);
}, 60_000);

test('any number can be a limit', async () => {
  const [params, split] = ['s: string, n: number', "return s.split(',', n);"];
  await prove([
    [params, 'readonly string[]', '!(n >= 0) || result.length <= n', split],
    [params, 'readonly string[]', "result.length <= s.split(',').length", split],
    [params, 'readonly string[]', '!(Number.isNaN(n) || (n > -1 && n < 1)) || result.length === 0', split],
    [params, 'readonly string[]', 'result.length === 0 || s.startsWith(result[0])', split],
    ['s: string', 'number', 'result <= 1', "return s.split(',', 1.5).length;"],
    ['s: string', 'number', 'result === 0', "return s.split(',', NaN).length + s.split(',', Infinity).length;"],
    ['s: string', 'number', 'result === 0', "return s.split(',', -0.5).length + s.split(',', 2 ** 32).length;"],
  ]);
  const f = (requires: string, ensures: string) => `/** @requires ${requires}
 * @ensures ${ensures} */
export function f(s: string, n: number): readonly string[] { ${split} }`;
  expect((await check(f('Number.isInteger(n) && n >= 0', 'result.length <= n'))).messages).toEqual([]);
  for (const [requires, ensures] of [
    ['true', 'result.length <= n'],
    ['true', "result.length === s.split(',').length"],
    ['n >= 1', 'result.length >= 1'],
  ] as const)
    expect((await check(f(requires, ensures))).messages, ensures).toEqual(['Postcondition failed']);
}, 240_000);

test('works on JavaScript, with the built-in functions only', async () => {
  const code = (own: string) => `${own}
/** @param {string} s
 * @returns {boolean}
 * @ensures !result || s !== '' */
export function f(s) { return s.split(',').includes('a'); }
`;
  expect(await check(code(''), 'js', { isolated: true })).toEqual({ verified: ['f'], messages: [] });
  for (const own of ['String.prototype.split = () => [];', 'Array.prototype.includes = () => true;'])
    expect((await check(code(own), 'js', { isolated: true })).verified, own).toEqual([]);
}, 60_000);
