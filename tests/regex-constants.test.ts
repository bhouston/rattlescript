// Regular expressions and texts that a top-level constant holds.
import { describe, expect, test } from 'vitest';
import { checker } from './adversarial-helpers.js';
import { expectProofPair } from './proof-pair.js';

const check = checker('verifyscript-regex-constants-');
const witness = { text: expect.any(String) as string };

test.each<[string, string, string, string, string]>([
  [
    'exec with a constant',
    'const PORT = /^([a-z]{2}):([0-9]+)$/;',
    'text: string): string | null { const m = PORT.exec(text); return m === null ? null : m[1]!;',
    "implies(text === 'ab:1', result === 'ab')",
    'result === null',
  ],
  [
    'exec from an unknown lastIndex',
    'const WORD = /([a-z])x/g;',
    "text: string): string { const m = WORD.exec(text); return m === null ? '' : m[0];",
    "text.includes(result) && implies(text === 'b', result === '')",
    "implies(text === 'ax', result === 'ax')",
  ],
  [
    'exec from the start',
    'const WORD = /([a-z])x/y;',
    'text: string): boolean { WORD.lastIndex = 0; const m = WORD.exec(text); return m !== null;',
    'result === /^[a-z]x/.test(text)',
    'result === /[a-z]x/.test(text)',
  ],
  [
    'test from a given lastIndex',
    'const WORD = /[a-z]/y;',
    'text: string, at: number): boolean { WORD.lastIndex = at; return WORD.test(text);',
    "implies(text === '', result === false)",
    "implies(text === 'a', result)",
  ],
  [
    'test from the start',
    'const WORD = /a|b/y;',
    'text: string): boolean { WORD.lastIndex = 0; return WORD.test(text);',
    'result === /^(?:a|b)/.test(text)',
    'result === /a|b/.test(text)',
  ],
  [
    'a second test',
    'const WORD = /a|b/g;',
    'text: string): boolean { WORD.lastIndex = 0; return WORD.test(text) && WORD.test(text);',
    "implies(text === 'c', !result)",
    "implies(text === 'a', result)",
  ],
  [
    'a raw pattern assembled from earlier raw fragments',
    'const DIGIT = String.raw`\\d`;\nconst MONEY = String.raw`^${DIGIT}+\\.\\d{2}$`;\nconst RE = new RegExp(MONEY);',
    'text: string): boolean { return RE.test(text);',
    'result === /^\\d+\\.\\d{2}$/.test(text)',
    "implies(text === '1.23', !result)",
  ],
  [
    'a constructed pattern',
    "const N = 3;\nconst WORDS = ['ab', 'cd'];\nconst WORD = `(?:${WORDS.join('|')})`;\nconst RE = new RegExp(`^${WORD}{${N}}$`);",
    'text: string): boolean { return RE.test(text);',
    'result === /^(?:ab|cd){3}$/.test(text)',
    'result === /^(?:ab|cd){2}$/.test(text)',
  ],
  [
    'a pattern made of others',
    "const A = /^a$/;\nconst RE = new RegExp(A.source + '|' + /x/.source, 'i');",
    'text: string): boolean { return RE.test(text);',
    'result === /^a$|x/i.test(text)',
    'result === /^a$|x/.test(text)',
  ],
  [
    'a template with other constants',
    "export const FOLDER = '.tool';\nexport const SHOWN = `~/${FOLDER}${1}`;",
    "text: string): string { return text === '' ? SHOWN : text;",
    "implies(text === '', result === '~/.tool1')",
    "implies(text === '', result === '~/.tool')",
  ],
])('%s', async (_, constants, body, property, replacement) => {
  await expectProofPair({
    source: `${constants}\n/** @ensures target: ${property} */\nexport function subject(${body} }\n`,
    property,
    replacement,
    witness: expect.objectContaining(body.startsWith('text: string)') ? witness : {}) as Record<string, string>,
  });
});

describe('the search starts at 0 only right after the assignment', () => {
  const claim = "implies(text === 'a', result)";
  test.each([
    ['another value', 'Y.lastIndex = 1; return Y.test(text);'],
    ['another pattern', 'Z.lastIndex = 0; return Y.test(text);'],
    ['a statement between them', 'Y.lastIndex = 0; other(text); return Y.test(text);'],
    ['work before the test', 'Y.lastIndex = 0; return other(text) && Y.test(text);'],
    ['work in the argument', 'Y.lastIndex = 0; return Y.test(other(text) ? text : text);'],
    ['a branch', 'if (text !== "a") Y.lastIndex = 0; return Y.test(text);'],
  ])('%s', async (_, body) => {
    const code = (claimed: string) => `const Y = /a/y;
const Z = /b/y;
/** @ensures true */
export function other(text: string): boolean { const found = Y.test(text); return found || true; }
/** @ensures ${claimed} */
export function f(text: string): boolean { ${body} }`;
    const good = await check(code("implies(text === 'b', !result)"), {}, 'ts');
    expect(good.diagnostics).toEqual([]);
    const report = await check(code(claim), {}, 'ts');
    expect(report.verified).toEqual(['other']);
    expect(report.diagnostics).toMatchObject([{ message: 'Postcondition failed' }]);
  });
});

test.each([
  ['a value that is no number', 'export function g(at: any) { RE.lastIndex = at; }'],
  ['an escape', 'export function g(use: (r: RegExp) => void) { use(RE); }'],
  ['a new exec', 'export function g() { RE.exec = () => null; }'],
])('refuses a stateful constant with %s', async (_, other) => {
  const report = await check(
    `const RE = /a/g;\n/** @ensures true */\nexport function f(text: string): boolean { return RE.test(text); }\n${other}`,
    {},
    'ts',
  );
  expect(report.verified).not.toContain('f');
  expect(report.diagnostics[0]!.message).toMatch(/^RE is a regular expression that other code could change/);
});

test.each([
  ['a later constant', "const RE = new RegExp(`${LATER}`);\nconst LATER = 'a';"],
  ['a list that changes', "const LIST = ['a'];\nLIST.push('b');\nconst RE = new RegExp(LIST.join('|'));"],
  ['a call', "const RE = new RegExp('a'.toUpperCase());"],
  ['a bad pattern', "const RE = new RegExp('(' + 'a');"],
])('does not know a pattern from %s', async (_, constants) => {
  const report = await check(
    `${constants}\n/** @ensures true */\nexport function f(text: string): boolean { return RE.test(text); }`,
    {},
    'ts',
  );
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.map((d) => d.message).join()).toMatch(
    /RE is a module constant whose value is unknown here|used before/,
  );
});

test('code that replaces join stops a constant that uses it', async () => {
  const code = (extra: string) => `const TEXT = ['a', 'b'].join('-');
/** @ensures result === 'a-b' */
export function f(): string { return TEXT; }
${extra}`;
  expect((await check(code(''), {}, 'ts')).verified).toEqual(['f']);
  expect((await check(code("Array.prototype.join = () => 'c';"), {}, 'ts')).verified).toEqual([]);
});

test('a contract cannot use a stateful constant', async () => {
  const report = await check(
    'const RE = /a/g;\n/** @ensures result === RE.test(text) */\nexport function f(text: string) { return RE.test(text); }',
    {},
    'ts',
  );
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]!.message).toContain('the g flag makes test() stateful');
});

test('the lastIndex of a pattern without the g or y flag has no effect', async () => {
  const code = (result: string) => `const RE = /a/;
export function g() { RE.lastIndex = 5; }
/** @ensures implies(text === 'a', ${result}) */
export function f(text: string): boolean { return RE.test(text); }`;
  expect((await check(code('result'), {}, 'ts')).verified).toEqual(['f']);
  const wrong = await check(code('!result'), {}, 'ts');
  expect(wrong.verified).toEqual([]);
  expect(wrong.diagnostics.map(({ message }) => message)).toContain('Postcondition failed');
});

describe('isolated functions', () => {
  const clean = (claim: string, rest = '') => `const controls = /[\\t\\n\\r]/g;
const NAME = 'a';
const HELLO = \`hello \${NAME}\`;
/**
 * @param {string} text
 * @returns {string}
 * @ensures ${claim}
 */
export function f(text) { return text === HELLO ? '' : text.replace(controls, ''); }
${rest}`;
  test('a constant in replace and a template', async () => {
    const good = await check(clean("!result.includes('\\n') && implies(text === 'hello a', result === '')"), {
      isolated: true,
    });
    expect(good.diagnostics).toEqual([]);
    expect(good.verified).toEqual(['f']);
    const wrong = await check(clean('result === text'), { isolated: true });
    expect(wrong.verified).toEqual([]);
    expect(wrong.diagnostics).toMatchObject([{ message: 'Postcondition failed' }]);
  });
  test('other uses of the constant', async () => {
    const run = async (rest: string) => (await check(clean('true', rest), { isolated: true })).verified;
    expect(await run('export const g = (t) => t.split(controls).length + controls.source;')).toEqual(['f']);
    expect(await run('export const g = (use) => use(controls);')).toEqual([]);
    expect(await run('controls.compile("a");')).toEqual([]);
    expect(await run('export const g = (t) => t.search(controls); export const k = Symbol.search;')).toEqual([]);
  });
});

test('a shadowed or overwritten raw tag cannot supply the text of a constant', async () => {
  const program = (prefix: string) => `${prefix}
    const RE = new RegExp(String.raw\`^abc$\`);
    /** @ensures result === true */
    export function f() { return RE.test("abc"); }`;
  for (const prefix of ['const String = { raw: () => "xyz" };', 'String.raw = () => "xyz";'])
    expect((await check(program(prefix), {}, 'ts')).verified).not.toContain('f');
});
