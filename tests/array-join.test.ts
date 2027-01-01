import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import ts from 'typescript';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-array-join-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

let count = 0;
function write(source: string, extension = 'ts') {
  const file = join(dir, `joins${count++}.${extension}`);
  writeFileSync(file, source);
  return file;
}
const run = (source: string) =>
  import(
    /* @vite-ignore */ 'data:text/javascript,' +
      encodeURIComponent(ts.transpile(source, { target: ts.ScriptTarget.ESNext }))
  );

type Case = [name: string, params: string, body: string, claim: string, args: unknown[]];
const print = ([name, params, body, claim]: Case) =>
  `/** @ensures ${claim} */\nexport function ${name}(${params}): string { ${body} }\n`;

/** Each claim whose name starts with `wrong` is false in Node for its arguments, and the others are true. */
async function check(cases: Case[]) {
  const source = cases.map(print).join('');
  const code = await run(source);
  for (const [name, params, , claim, args] of cases) {
    const names = params.split(', ').map((param) => param.split(':')[0]!);
    const holds = new Function(...names, 'result', `return ${claim}`)(...args, code[name](...args));
    expect(holds, name).toBe(!name.startsWith('wrong'));
  }
  const report = await verify([write(source)]);
  expect(report.verified).toEqual(cases.map(([name]) => name).filter((name) => !name.startsWith('wrong')));
}

test('the parts of a split with their own separator are a part of the string', async () => {
  const folder = "return path.split('/').slice(0, -1).join('/');";
  const from = "s.includes('=') ? result === s.slice(s.indexOf('=') + 1) : result === ''";
  await check([
    ['dirname', 'path: string', folder, "!path.includes('/') || path.startsWith(result + '/')", ['a/b/c']],
    ['wrongDirname', 'path: string', folder, "path.startsWith(result + '/')", ['a']],
    [
      'exact',
      'path: string',
      folder,
      "path.includes('/') ? result === path.slice(0, path.lastIndexOf('/')) : result === ''",
      ['/a//b'],
    ],
    ['rest', 's: string', "return s.split('=').slice(1).join('=');", from, ['a=b=c']],
    ['wrongRest', 's: string', "return s.split('=').slice(2).join('=');", from, ['a=b=c']],
    ['same', 's: string', "return s.split(', ').join(', ');", 'result === s', ['a, b, ']],
    ['units', 's: string', "return s.split('').join('');", 'result === s', ['ab']],
    [
      'start',
      's: string',
      "const p = s.split('.'); return p.slice(0, 2).join('.');",
      's.startsWith(result)',
      ['a.b.c'],
    ],
    ['middle', 's: string', "return s.split('/').slice(1, -1).join('/');", 's.includes(result)', ['a/b/c']],
    ['wrongParts', 's: string, t: string', "return t.split(',').join(',');", 'result === s', ['a', 'b']],
  ]);
}, 120_000);

test('a few strings and the strings of an array', async () => {
  const xs = 'xs: readonly string[], t: string';
  await check([
    ['pair', 'a: string, b: string', "return [a, b].join('-');", "result === a + '-' + b", ['x', 'y']],
    ['wrongPair', 'a: string, b: string', "return [a, b].join('-');", 'result === a + b', ['x', 'y']],
    ['comma', 'a: string, b: string', 'return [a, b].join();', "result === a + ',' + b", ['x', 'y']],
    ['none', xs, 'return xs.join(t);', "xs.length > 0 || result === ''", [[], '-']],
    ['one', xs, 'return xs.join(t);', 'xs.length !== 1 || result === xs[0]', [['a'], '-']],
    ['wrongOne', xs, 'return xs.join(t);', 'xs.length === 0 || result === xs[0]', [['a', 'b'], '-']],
    ['each', xs, 'return xs.join(t);', 'xs.every((x) => result.includes(x))', [['a', 'b', 'c', 'd'], '-']],
    [
      'wrongFour',
      xs,
      'return xs.join(t);',
      'xs.length < 4 || result === xs[0] + t + xs[1] + t + xs[2]',
      [['a', 'b', 'c', 'd'], '-'],
    ],
    ['same', xs, 'return xs.join(t);', 'result === xs.join(t)', [['a', 'b', 'c', 'd'], '-']],
    ['wrongText', xs, "return xs.join('-');", 'result === xs.join(t)', [['a', 'b'], '+']],
    ['mapped', xs, "return xs.map((x) => x + '!').join(t);", "xs.length !== 1 || result === xs[0] + '!'", [['a'], '']],
    ['spread', xs, "return [...xs, 'end'].join(t);", "result.includes('end')", [['a'], ' ']],
  ]);
}, 120_000);

test('works in a method, in JavaScript and with isolated', async () => {
  const js = `/**
 * @param {string} path
 * @returns {string}
 * @ensures path.startsWith(result) */
export function folder(path) { return path.split('/').slice(0, -1).join('/'); }
`;
  for (const isolated of [false, true])
    expect((await verify([write(js, 'js')], { isolated })).verified).toEqual(['folder']);
  const report = await verify([
    write(`export class Path {
  root: string = 'x';
  constructor() {}
  /** @ensures result === this.root + '/' + name */
  child(name: string): string { return [this.root, name].join('/'); }
  /** @ensures result === this.root + name */
  wrong(name: string): string { return [this.root, name].join('/'); }
}
`),
  ]);
  expect(report.verified).toContain('Path.child');
  expect(report.verified).not.toContain('Path.wrong');
}, 60_000);

test('joining numbers gives empty text for no elements', async () => {
  await check([
    ['format', 'xs: number[]', "return xs.join(',');", "xs.length !== 0 || result === ''", [[]]],
    ['wrongFormat', 'xs: number[]', "return xs.join(',');", "result === ''", [[1, 2]]],
  ]);
});

test.each([
  ['xs: readonly (string | null)[]', "return xs.join(',');", 'join needs an array of strings'],
  ['xs: readonly string[], t?: string', 'return xs.join(t);', 'Expected string, got string|undefined'],
])('refuses %s with %s', async (params, body, message) => {
  const report = await verify([write(print(['f', params, body, 'result.length >= 0', []]))]);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.map((d) => d.message).join('\n')).toContain(message);
});

test('the text of an array in a template or String', async () => {
  const xs = 'xs: readonly number[]';
  await check([
    ['shape', xs, 'return `shape (${xs})`;', 'result.length > 0', [[2, 3]]],
    ['start', xs, "return 'at ' + String(xs);", "result.startsWith('at ')", [[NaN]]],
    ['none', 'xs: readonly boolean[]', "return xs.length > 0 ? '' : `${xs}`;", "result === ''", [[]]],
    [
      'two',
      'xs: readonly string[]',
      "return xs.length === 2 ? `${xs}` : '';",
      "xs.length !== 2 || result === xs[0] + ',' + xs[1]",
      [['a', 'b']],
    ],
    ['same', xs, 'return `a ${xs}`;', 'result === `a ${xs}`', [[1.5, -0]]],
    ['big', 'xs: bigint[]', 'return `${xs}!`;', "result !== ''", [[1n]]],
    ['wrongEmpty', xs, 'return `${xs}`;', 'result.length > 0', [[]]],
    ['wrongText', xs, 'return `${xs}`;', "result === ''", [[1]]],
    [
      'wrongTwo',
      'xs: readonly string[]',
      'return `${xs}`;',
      'xs.length !== 2 || result === xs[0] + xs[1]',
      [['a', 'b']],
    ],
  ]);
  const changed = `/** @requires xs.length > 0
 * @ensures result */
export function f(xs: number[]): boolean { const ys = [...xs]; const text = \`\${ys}\`; ys[0] = 7; return text === \`\${ys}\`; }
/** @requires xs.length === ys.length
 * @ensures result */
export function g(xs: readonly number[], ys: readonly number[]): boolean { return \`\${xs}\` === \`\${ys}\`; }`;
  expect((await verify([write(changed)])).verified).toEqual([]);
});

test.each([
  ['p.other = () => 1;', undefined],
  ['p.join = () => 1;', 'may be replaced: code that is not checked writes to join or toString'],
  ['p.toString = () => 1;', 'may be replaced: code that is not checked writes to join or toString'],
  ['Array.prototype.join = () => "x";', 'may be replaced by code that is not checked, at'],
  ['Array.prototype.toString = () => "x";', 'may be replaced by code that is not checked, at'],
  ["Object.defineProperty(Array.prototype, 'join', { value: () => 'x' });", 'may be replaced by code that'],
  ["Object.assign(Array.prototype, { toString: () => 'x' });", 'may be replaced by code that'],
])('the text of an array and code with %s', async (patch, message) => {
  const f = (name: string, body: string) => `/** @requires xs.length === 0
 * @ensures result === '' */
export function ${name}(xs: readonly string[]): string { return ${body}; }\n`;
  const install = `export const install = (p: any) => { ${patch} };\n`;
  const own = write(install + f('f', '`${xs}`') + f('g', 'String(xs)'));
  const other = write(install);
  const imports = write(`export * from './${basename(other, '.ts')}.js';\n` + f('f', '`${xs}`') + f('g', 'String(xs)'));
  for (const file of [own, imports]) {
    const { verified, diagnostics } = await verify([file]);
    expect(verified).toEqual(message ? [] : ['f', 'g']);
    expect(diagnostics.map((d) => d.message).join('\n')).toContain(message ?? '');
  }
});

const constants = `type Format = 'rgba8unorm' | 'rgba16float';
const FORMATS: readonly Format[] = ['rgba8unorm', 'rgba16float'];
const LAST = 'c';
const NAMES = ['a', 'b', LAST] as const;
const FROZEN = Object.freeze(['p', 'q']);
const PARTS = 'a,b'.split(',');
const NUMBERS = [1, 2];
let changing = ['a'];
`;
test('the elements of a constant array are known', async () => {
  const cases: [claim: string, body: string][] = [
    ["result === 'rgba8unorm, rgba16float'", "FORMATS.join(', ')"],
    ["result === 'a,b,c'", 'NAMES.join()'],
    ["result === 'p-q'", "FROZEN.join('-')"],
    ["result === 'a+b'", "PARTS.join('+')"],
    ["result === 'a' + s + 'b' + s + 'c'", 'NAMES.join(s)'],
  ];
  const source =
    constants +
    cases
      .map(([claim, body], k) => `/** @ensures ${claim} */\nexport function f${k}(s: string) { return ${body}; }\n`)
      .join('');
  const code = await run(source);
  for (const [k, [claim]] of cases.entries())
    expect(new Function('s', 'result', `return ${claim}`)('; ', code['f' + k]('; ')), claim).toBe(true);
  const report = await verify([write(source)]);
  expect(report).toMatchObject({ verified: cases.map((_, k) => 'f' + k), diagnostics: [] });
}, 60_000);

test.each([
  ["result === 'a,b'", 'NAMES.join()', 'Postcondition failed'],
  ['true', 'NUMBERS.join()', 'join needs an array of strings'],
  ['true', 'changing.join()', 'changing is a module variable that can change'],
])('rejects %s for %s of a constant', async (claim, body, message) => {
  const report = await verify([write(`${constants}/** @ensures ${claim} */\nexport function f() { return ${body}; }`)]);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]!.message).toContain(message);
});

test('the text of an array in a method and code that writes to join or toString', async () => {
  const source = (name: string) => `export const install = (p: any) => { p.${name} = () => 'x'; };
export class C {
  n: number = 0;
  constructor() {}
  /** @requires xs.length === 0
   * @ensures result === '' */
  text(xs: readonly string[]): string { return \`\${xs}\`; }
}\n`;
  for (const name of ['other', 'join', 'toString'])
    expect((await verify([write(source(name))])).verified).toEqual(name === 'other' ? ['C.text'] : []);
  const js = (name: string) => `export function install(p) { p.${name} = () => 'x'; }
/** @param {readonly string[]} xs
 * @returns {string}
 * @requires xs.length === 0
 * @ensures result === '' */
export function f(xs) { return \`\${xs}\`; }\n`;
  for (const name of ['other', 'join', 'toString'])
    expect((await verify([write(js(name), 'js')], { isolated: true })).verified).toEqual(name === 'other' ? ['f'] : []);
});

test.each(['readonly { a: number }[]', 'readonly (number | null)[]', 'any[]'])(
  'the text of %s is unsupported',
  async (type) => {
    const report = await verify([write(`export function f(xs: ${type}): string { return \`\${xs}\`; }`)]);
    expect(report.verified).toEqual([]);
    expect(report.diagnostics[0]!.message).toMatch(/^The text of an array needs/);
  },
);
