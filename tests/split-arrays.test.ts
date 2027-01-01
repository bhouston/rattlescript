import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/index.js';

// The whole array of `s.split(t)`, in a loop, a callback, a call, a result or a pattern.
const root = mkdtempSync(join(tmpdir(), 'verifyscript-split-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let count = 0;
async function check(text: string, { extension = 'ts', ...options }: { extension?: string; isolated?: boolean } = {}) {
  const path = join(root, `m${++count}.${extension}`);
  writeFileSync(path, text);
  const report = await verify([path], options);
  return { verified: report.verified, messages: report.diagnostics.map((d) => d.message) };
}

/** The result type, postcondition and body of a function of a string and an index. */
type Case = [result: string, ensures: string, body: string];
const head = `import type { int } from '@verifyscript/core';
/** @ensures result === xs.length */
function size(xs: readonly string[]): number { return xs.length; }
`;
const print = ([result, ensures, body]: Case, k: number) =>
  `/** @ensures ${ensures} */\nexport function f${k}(s: string, i: int): ${result} { ${body} }\n`;

const loops: Case[] = [
  [
    'number',
    'result >= 0',
    "let max = 0; for (const word of s.split(' ')) max = Math.max(max, word.length); return max;",
  ],
  ['number', "result === s.split(',').length", "const p = s.split(','); return size(p);"],
  [
    'number',
    'result <= s.length',
    "const p = s.split(','); for (let k = 0; k < p.length; k++) if (p[k] === 'x') return k; return 0;",
  ],
  [
    'string',
    "!result.includes(',')",
    "const p = s.split(','); for (const x of p) { if (x !== '') return x; } return '';",
  ],
  [
    'int',
    'result === s.length',
    "let n: int = 0;\n/** @invariant n === k */\nfor (const [k, c] of s.split('').entries()) n++;\nreturn n;",
  ],
];
const reads: Case[] = [
  [
    'string',
    "!result.includes(',') && s.includes(result)",
    "const p = s.split(','); return i >= 0 && i < p.length ? p[i] : '';",
  ],
  ['string', "!result.includes('/') && s.endsWith(result)", "const p = s.split('/'); return p[p.length - 1];"],
  ['string', "result === s.split('/').pop()", "const p = s.split('/'); return p[p.length - 1];"],
  ['string', "!result.includes(' ')", 'const p = s.split(/\\s+/); return i >= 0 && i < p.length ? p[i] : "";'],
  ['string', "!result.includes('aa')", "const p = s.split('aa'); return p[p.length - 1];"],
  // The reads with a literal index and those with a variable one agree.
  [
    'string',
    "result === (s.split(',')[1] ?? '-')",
    "const p = s.split(','); const k: int = 1; return k < p.length ? p[k] : '-';",
  ],
  ['string', "result === s.split(',')[0]", "const p = s.split(','); const q = p; return q[0];"],
];
const arrays: Case[] = [
  ['readonly string[]', "result.length >= 1 && result.every((x) => !x.includes(','))", "return s.split(',');"],
  [
    'readonly string[]',
    "result.length === s.split(',').length && result[0] === s.split(',')[0]",
    "const p = s.split(','); return p;",
  ],
  ['readonly string[]', "result.every((x) => x !== '')", "const p = s.split('/'); return p.filter((x) => x !== '');"],
  ['readonly string[]', 'result.length >= 0', "const p = s.split('/'); return p.slice(1);"],
  ['readonly string[]', "result.every((x) => !x.includes(','))", "return s.split(',').slice(1);"],
  [
    'string',
    "result !== '' && !result.includes(',')",
    "const p = s.split(',').filter((x) => x !== ''); return p.length > 0 ? p[0] : '-';",
  ],
  ['readonly string[]', 'result.length === s.length && result.every((c) => c.length === 1)', "return s.split('');"],
  ['readonly string[]', "result.length >= 2 && result[0] === 'a'", "return ['a', ...s.split(',')];"],
  [
    'readonly number[]',
    "result.length === s.split(',').length",
    "const p = s.split(','); return p.map((x) => x.length);",
  ],
  ['boolean', "!result || !s.startsWith(',')", "const p = s.split(','); return p.every((x) => x !== '');"],
];
const patterns: Case[] = [
  [
    'string',
    "s.includes('=') || result === ''",
    "const [name, value] = s.split('='); return value === undefined ? '' : name;",
  ],
  ['string', "s.includes('=') || result === '-'", "const [, value = '-'] = s.split('='); return value;"],
  ['string', "!result.includes('=')", "const p = s.split('='); const [name] = p; return name;"],
  [
    'string | undefined',
    "(result === undefined) === !s.includes('=')",
    "const [, value] = s.split('='); return value;",
  ],
  ['string', 'result.length <= 1', "const [c] = s.split(''); return c ?? '';"],
  [
    'string',
    "!result.includes(':')",
    "for (const line of s.split('\\n')) { const [key, value] = line.split(':'); if (key === 'a' && value) return value; } return '';",
  ],
];
for (const [name, cases] of Object.entries({ loops, reads, arrays, patterns }))
  test(`proves ${name} of the parts of a split`, async () => {
    expect(await check(head + cases.map(print).join(''))).toEqual({
      verified: ['size', ...cases.map((_, k) => `f${k}`)],
      messages: [],
    });
  }, 120_000);

const outside = 'Array index out of bounds';
const wrong = 'Postcondition failed';
test.each<[...Case, message: string | RegExp]>([
  ['readonly string[]', 'result.length >= 1', "return s.split('');", wrong],
  ['readonly string[]', 'result.length >= 2', "return s.split(',');", wrong],
  ['readonly string[]', 'result.length >= 1', "return s.split(',').filter((x) => x !== '');", wrong],
  ['readonly string[]', "result.every((x) => x !== '')", "return s.split(',');", wrong],
  // 'aaa'.split('aa') is ['', 'a'].
  ['readonly string[]', "result.every((x) => !x.includes('a'))", "return s.split('aa');", wrong],
  ['readonly string[]', 'result.length === s.length', 'return s.split(/\\s/);', wrong],
  [
    'string',
    "result === s.split(',')[0]",
    "const p = s.split(','); return p[p.length - 1];",
    /^(?:Postcondition failed|Inconclusive solver result for unproved postcondition)/,
  ],
  ['string', 'result === s', "const [a] = s.split(','); return a;", wrong],
  ['string', "result !== '-' || !s.includes('=')", "const [, v = '-'] = s.split('='); return v;", wrong],
  ['string | undefined', 'result !== undefined', "const [, v] = s.split(','); return v;", wrong],
  ['string', 'true', "const p = s.split(','); return i >= 0 ? p[i] : '';", outside],
  ['string', 'true', "const p = s.split(''); return p[p.length - 1];", outside],
  ['string', 'true', "const [, v] = s.split(','); return v;", 'can be undefined'],
  ['number', 'true', "const [, v] = s.split(','); return v.length;", 'can be undefined'],
  ['string', 'true', "const [c] = s.split(''); return c;", 'can be undefined'],
  // The local keeps the string that was split.
  ['string', "result !== 'a'", "const p = s.split(','); s = 'b'; const q = p; return q[0];", wrong],
])('rejects %s, %s: %s', async (result, ensures, body, message) => {
  const report = await check(head + print([result, ensures, body], 0));
  expect(report.verified).toEqual(['size']);
  expect(report.messages.join('\n')).toMatch(message);
});

const shifts: Case[] = [
  ['number', "result === s.split('/').length - 1", "const p = s.split('/'); p.shift(); return p.length;"],
  ['number', 'result === 1', "const p = s.split('/'); const n = p.length; p.shift(); return n - p.length;"],
  [
    'boolean',
    'result',
    "const p = s.split('/'); const q = p.slice(1); p.shift(); return p.length === q.length && p.every((x, k) => x === q[k]);",
  ],
  ['string', "result === s.split('/')[0]", "const p = s.split('/'); const first = p.shift(); return first ?? '-';"],
  ['string', "result === s.split('/')[0]", "const p = s.split('/'); return p.shift()!;"],
  // An empty separator gives an empty array for an empty string, and shift leaves it empty.
  ['boolean', "result === (s === '')", "const p = s.split(''); return p.shift() === undefined;"],
  ['number', 'result === Math.max(s.length - 1, 0)', "const p = s.split(''); p.shift(); return p.length;"],
  ['number', 'result === 0', "const p = 'abc'.split('zz'); p.shift(); p.shift(); return p.length;"],
  [
    'readonly string[]',
    "result.length === 0 || result[0] !== ''",
    `const p = s.split('/');
/** @invariant p.length >= 0
 * @decreases p.length */
while (p.length > 0 && p[0] === '') p.shift();
return p;`,
  ],
  // A closure reads the array as it is at the call, and a copy keeps its elements.
  [
    'number',
    "result === s.split('/').length - 1",
    "const p = s.split('/'); const f = (): number => p.length; p.shift(); return f();",
  ],
  ['number', "result === s.split('/').length", "const p = s.split('/'); const q = [...p]; p.shift(); return q.length;"],
  [
    'number',
    "result === s.split('/').length - 1",
    "const p = s.split('/'); try { p.shift(); if (i > 3) throw new Error('i'); } finally { i = 0; } return p.length;",
  ],
];
const splitPath = (body: string) => `
/** @ensures implies(path === '', result.length === 0)
 * @ensures implies(!path.includes('/') && path !== '', result.length === 1 && result[0] === path) */
export const splitPath = (path: string): string[] => {
  const paths = path.split('/');
  if (paths[0] === '') {
    ${body}
  }
  return paths;
};
`;
test('proves shift on the array of a split', async () => {
  const paths = { '': [], a: ['a'], '/': [''], '/a//b/': ['a', '', 'b', ''], '//a': ['', 'a'] };
  const concrete = Object.entries(paths).map(([path, parts]): Case => {
    const expected = parts.map((part, k) => ` && result[${k}] === '${part}'`).join('');
    const body = `const p = '${path}'.split('/'); if (p[0] === '') p.shift(); return p;`;
    return ['readonly string[]', `result.length === ${parts.length}${expected}`, body];
  });
  const cases = [...shifts, ...concrete];
  expect(await check(head + cases.map(print).join('') + splitPath('paths.shift();'))).toEqual({
    verified: ['size', ...cases.map((_, k) => `f${k}`), 'splitPath'],
    messages: [],
  });
  expect((await check(splitPath(''))).messages).toContain(wrong);
}, 120_000);

const value = 'Call shift as a statement, or where the statement always evaluates it first';
test.each<[...Case, message: string]>([
  // '/a' has 'a' at index 0 after the shift.
  ['string', "result === ''", "const p = '/a'.split('/'); p.shift(); return p[0]!;", wrong],
  ['number', "result === s.split('/').length", "const p = s.split('/'); p.shift(); return p.length;", wrong],
  ['number', 'result === s.length - 1', "const p = s.split(''); p.shift(); return p.length;", wrong],
  ['string', "result !== '-'", "const p = s.split('/'); p.shift(); return p.shift() ?? '-';", wrong],
  [
    'number',
    "result === s.split('/').length",
    "const p = s.split('/'); const f = (): number => p.length; p.shift(); return f();",
    wrong,
  ],
  ['string', 'true', "const p = s.split('/'); p.shift(); return p[0];", outside],
  ['string', 'true', "const p = s.split('/'); p.shift(); return p.shift()!;", 'undefined'],
  ['number', 'true', "const p = s.split(''); return p.shift()!.length;", 'undefined'],
  // Another name would see the change.
  ['number', 'true', "const p = s.split('/'); const q = p; p.shift(); return q.length;", ''],
  ['number', 'true', "const p = s.split('/'); const o = { p }; p.shift(); return o.p.length;", ''],
  ['number', 'true', "const p = s.split('/'); const f = () => p.shift(); f(); return p.length;", ''],
  // JavaScript reads the length before the shift, or does not always shift.
  ['number', 'true', "const p = s.split('/'); return p.length + p.shift()!.length;", value],
  ['number', 'true', "const p = s.split('/'); const x = i > 0 && p.shift() === ''; return p.length;", value],
  ['number', 'true', "const p = s.split('/', 2); p.shift(); return p.length;", 'without a limit'],
  ['number', 'true', "const p = s.split('/'); p.shift(); p.push('a'); return p.length;", ''],
  ['number', 'true', "const p = ['a', s]; p.shift(); return p.length;", 'Unsupported array method shift'],
])('rejects shift in %s, %s: %s', async (result, ensures, body, message) => {
  const report = await check(head + print([result, ensures, body], 0));
  expect(report.verified).not.toContain('f0');
  expect(report.messages.join('\n')).not.toBe('');
  expect(report.messages.join('\n')).toContain(message);
});

test('a shorthand field takes the parts of a split', async () => {
  const code = (least: number) => `interface Line { readonly parts: readonly string[] }
/** @ensures result.parts.length >= ${least} */
export function line(s: string): Line { const parts = s.split(','); return { parts }; }`;
  expect(await check(code(1))).toEqual({ verified: ['line'], messages: [] });
  expect(await check(code(2))).toEqual({ verified: [], messages: [wrong] });
});

const separator = 'split needs a string literal or a regular expression as the separator, without a limit';
test.each([
  ["const p = s.split(',', 2); return p[i];", separator],
  ['const p = s.split(s); return p[i];', separator],
  ["for (const x of s.split(',', 2)) return x; return '';", separator],
  ["const [a] = s.split(',', 1); return a;", separator],
  ['const p = s.split(/a*/); return p[i];', 'a pattern that can match an empty string'],
  ["const p = s.split(',').filter((x) => x !== ''); return p[0];", outside],
  ["return s.split(',').some((x) => x === 'a') ? 'a' : '';", 'give it a name, as in const parts'],
  ["const p = s.split(','); return p.at(i) ?? '';", 'test the length and use parts[index]'],
  ["const p = s.split(','); p.shift(); return p[i];", outside],
  ["const p = s.split(','); const q = p; q.push('a'); return p[i];", 'array literal'],
  ["const [a, ...rest] = s.split(','); return a;", 'const rest = parts.slice(1)'],
  ["const [[a]] = s.split(','); return a;", 'const rest = parts.slice(1)'],
])('refuses %s', async (body, message) => {
  const report = await check(head + print(['string', 'true', body], 0));
  expect(report.verified).not.toContain('f0');
  expect(report.messages.join('\n')).toContain(message);
});

test('works in a method and on JavaScript, with the built-in functions only', async () => {
  const method = (body: string) =>
    `export class C {\n  /** @ensures result.length >= 0 */\n  f(s: string): string { ${body} }\n}`;
  for (const body of [
    "const p = s.split(','); return p.every((x) => x !== '') ? p[0] : p.at(-1)!;",
    "if (!s.includes('=')) return ''; const [, value] = s.split('='); return value;",
    "for (const x of s.split(',')) if (x !== '') return x; return '';",
  ])
    expect(await check(method(body)), body).toEqual({ verified: ['C.f'], messages: [] });
  expect(await check(method("const [, value] = s.split('='); return value;"))).toEqual({
    verified: [],
    messages: ['value can be undefined'],
  });
  const code = (own: string) => `${own}
/** @param {string} s
 * @returns {number}
 * @ensures result >= 0 */
export function f(s) { let max = 0; for (const x of s.split(',')) max = Math.max(max, x.length); return max; }
/** @param {string} s
 * @returns {string}
 * @ensures !result.includes('=') */
export function g(s) { const [name] = s.split('='); return name; }
`;
  expect(await check(code(''), { extension: 'js', isolated: true })).toEqual({ verified: ['f', 'g'], messages: [] });
  for (const own of ['String.prototype.split = () => [];', 'Array.prototype[Symbol.iterator] = function* () {};'])
    expect((await check(code(own), { extension: 'js', isolated: true })).verified, own).toEqual([]);
}, 60_000);

test('links a length guard to the requested part and counts single-delimiter matches exactly', async () => {
  expect(
    await check(String.raw`
/** @ensures true */
export function fourth(s: string): string {
  const p = s.split(',');
  if (p.length > 3) return p[3];
  return '';
}
/** @requires s.split(/\r?\n/).length === 2
 * @ensures true */
export function second(s: string): string { return s.split(/\r?\n/)[1]; }
/** @ensures result === 4 */
export function count(): number { return 'a,b,c,d'.split(/[,]+/).length; }
/** @ensures result === 3 */
export function runs(): number { return ',,,a,,'.split(/,+/).length; }`),
  ).toEqual({
    verified: ['fourth', 'second', 'count', 'runs'],
    messages: [],
  });
});

test('counts runs greedily and does not accept a too-weak length guard', async () => {
  expect(
    await check(`
/** @ensures result === 4 */
export function wrong(): number { return ',,,a,,'.split(/,+/).length; }
/** @ensures true */
export function short(s: string): string {
  const p = s.split(',');
  if (p.length >= 3) return p[3];
  return '';
}`),
  ).toMatchObject({ verified: [], messages: ['Postcondition failed', expect.stringContaining('undefined')] });
});

test('a call takes one part of a split', async () => {
  const program = (body: string, ensures = 'result >= 0') => `
/** @ensures result === s.length */
function size(s: string): number { return s.length; }
/** @ensures ${ensures} */
export function f(s: string): number { const p = s.split('='); ${body} }`;
  expect(await check(program('return p.length === 2 ? size(p[1]) : 0;'))).toEqual({
    verified: ['size', 'f'],
    messages: [],
  });
  expect(await check(program('return size(p[1]);'))).toMatchObject({
    verified: ['size'],
    messages: [expect.stringContaining('undefined')],
  });
  expect(await check(program('return size(p[0]);', 'result === 0'))).toEqual({ verified: ['size'], messages: [wrong] });
});

test('a let binding copied from split keeps its reassigned value', async () => {
  const body = "let [a] = s.split(','); a = 'x'; return a;";
  expect((await check(head + print(['string', "result === 'x'", body], 0))).verified).toContain('f0');
  expect((await check(head + print(['string', "result === 'y'", body], 0))).messages.join('\n')).toContain(
    'Postcondition failed',
  );
});
