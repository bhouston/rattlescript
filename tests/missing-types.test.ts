import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify, type Options } from '../packages/core/src/verify.js';

const root = mkdtempSync(join(tmpdir(), 'verifyscript-missing-types-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

let count = 0;
/** Check the first file. */
async function check(files: Record<string, string>, options: Options = {}) {
  const dir = join(root, String(count++));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  const { verified, diagnostics } = await verify([join(dir, Object.keys(files)[0]!)], options);
  return { verified, problems: diagnostics.map((d) => `${d.file.slice(dir.length + 1)}:${d.line} ${d.message}`) };
}

// `N` is `string | number` if Clock has the field zone. If nothing finds Clock, TypeScript takes it for `number`.
const decide = 'extends { zone: string } ? string | number : number;';
const zoned = (from: string) =>
  `import type { Clock } from '${from}';\ninterface Zoned extends Clock {}\nexport type N = Zoned ${decide}\n`;
const other = `/** @ensures Object.is(result, x) */
export function other(x: number): number { return x; }
`;
const use = (from: string) => `import type { N } from '${from}';
${other}/** @ensures typeof result === 'number' */
export function f(x: N): N { return x; }
`;
// `N` is `string | number` if o.d.ts exports zone.
const exported = (o: string, p: string) => ({
  't.d.ts':
    "import type * as o from './o.js';\nexport type N = 'zone' extends keyof typeof o ? string | number : number;",
  'o.d.ts': o,
  'p.d.ts': p,
});
const lib = (name: string, text: string) => ({
  [`node_modules/${name}/package.json`]: `{ "name": "${name}", "version": "1.0.0", "types": "index.d.ts" }`,
  [`node_modules/${name}/index.d.ts`]: text,
});

test.each<[string, Record<string, string>]>([
  ['a module', { 'a.ts': use('./t.js'), 't.d.ts': zoned('none') }],
  ['a module, from a TypeScript file', { 'a.ts': use('./t.js'), 't.ts': zoned('none') }],
  ['a re-export', { 'a.ts': use('./t.js'), 't.d.ts': zoned('./r.js'), 'r.d.ts': "export { Clock } from 'none';" }],
  ['export *', { 'a.ts': use('./t.js'), 't.d.ts': zoned('./r.js'), 'r.d.ts': "export * from 'none';" }],
  ['an export', { 'a.ts': use('./t.js'), 't.d.ts': zoned('./r.js'), 'r.d.ts': 'export interface Other {}' }],
  [
    'a global name',
    { 'a.ts': use('./t.js'), 't.d.ts': `interface Zoned extends Clock {}\nexport type N = Zoned ${decide}` },
  ],
  [
    'a namespace',
    {
      'a.ts': use('./t.js'),
      't.d.ts': `import type * as m from 'none';\ninterface Zoned extends m.Clock {}\nexport type N = Zoned ${decide}`,
    },
  ],
  [
    'an import type',
    {
      'a.ts': use('./t.js'),
      't.d.ts': `type Clock = import('none').Clock;\ninterface Zoned extends Clock {}\nexport type N = Zoned ${decide}`,
    },
  ],
  [
    'a key',
    {
      'a.ts': use('./t.js'),
      't.d.ts': `import { key } from 'none';\ninterface Zoned { [key]: 1 }\nexport type N = 'zone' extends keyof Zoned ? string | number : number;`,
    },
  ],
  [
    'a module, through export * and typeof',
    { 'a.ts': use('./t.js'), ...exported("export * from './p.js';", "export * from 'none';") },
  ],
  [
    'a module, through export { } and typeof',
    { 'a.ts': use('./t.js'), ...exported("export * from './p.js';", "export { b as c } from 'none';") },
  ],
  [
    'a module, through export * as and typeof',
    { 'a.ts': use('./t.js'), ...exported("export * as p from './p.js';", "export * from 'none';") },
  ],
  ['a module, in a package', { 'a.ts': use('lib'), ...lib('lib', zoned('none')) }],
  [
    'a module, in a package behind a package',
    {
      'a.ts': use('lib'),
      ...lib('lib', `import type { Zoned } from 'lib2';\nexport type N = Zoned ${decide}`),
      ...lib('lib2', "import type { Clock } from 'none';\nexport interface Zoned extends Clock {}"),
    },
  ],
  [
    'a module, behind the result of a function',
    {
      'a.ts': `import { make } from 'lib';\ntype N = ReturnType<typeof make>;\n${use('').replace(/^.*\n/, '')}`,
      ...lib('lib', `${zoned('none')}export declare function make(): N;`),
    },
  ],
  [
    'a module, in an ambient module',
    {
      'a.ts': `/// <reference path="./m.d.ts" />\n${use('m')}`,
      'm.d.ts': `declare module 'm' {\n${zoned('none')}}`,
    },
  ],
])('a type is not known if it depends on %s that is not found', async (_, files) => {
  const { verified, problems } = await check(files);
  expect(verified).toEqual(['other']);
  // Another check that names the reason comes first.
  expect(problems).toEqual([
    expect.stringMatching(
      /cannot be found|Cannot find|from 'none': it has no type|make from 'lib': it has no contract/,
    ),
  ]);
});

test('an unknown type in declare global', async () => {
  const files = (body: string) => ({
    'a.ts': `import type { N } from './t.js';\ndeclare global { ${body} }\n${other}`,
    't.d.ts': zoned('none'),
  });
  // Every array has the members of the interface. The variable matters only to code that names it.
  expect(await check(files('interface Array<T> { zone: N }'))).toEqual({
    verified: [],
    problems: [expect.stringMatching(/Clock cannot be found/)],
  });
  expect(await check(files('var app: N;'))).toEqual({ verified: ['other'], problems: [] });
  const named = files('var app: N;');
  const f = `/** @ensures typeof result === 'number' */\nexport function f(x: typeof app): typeof app { return x; }`;
  expect(await check({ ...named, 'a.ts': named['a.ts'] + f })).toEqual({
    verified: ['other'],
    problems: [expect.stringMatching(/Clock cannot be found/)],
  });
});

test('a numeric type without an import is known', async () => {
  const f = `/** @ensures result >= 0 && result <= 255 */\nexport function f(x: R): number { return x.n; }`;
  const files = { 'a.ts': `import type { R } from 'lib';\n${f}`, ...lib('lib', 'export interface R { n: uint8 }') };
  expect(await check(files)).toEqual({ verified: ['f'], problems: [] });
});

test('a declaration file with a syntax error', async () => {
  // TypeScript reads Zoned as empty, and reports the error at the next statement.
  const broken = `interface Clock { zone: string }\ninterface Zoned exends Clock { }\nexport type N = Zoned ${decide}`;
  const { verified, problems } = await check({ 'a.ts': use('./t.js'), 't.d.ts': broken });
  expect(verified).toEqual(['other']);
  expect(problems).toEqual([expect.stringMatching(/^a\.ts:\d+ The types that f uses are not known: .*TS1005/)]);
  const fixed = await check({ 'a.ts': use('./t.js'), 't.d.ts': broken.replace('exends', 'extends') });
  expect(fixed).toEqual({ verified: ['other'], problems: [expect.stringContaining('Postcondition failed')] });
});

test('JavaScript files, also in isolated mode', async () => {
  const js = `/** @typedef {import('./t.js').N} N */
/** @param {N} x
 * @returns {N}
 * @ensures typeof result === 'number' */
export function f(x) { return x; }
/** @param {number} x
 * @returns {number}
 * @ensures Object.is(result, x) */
export function other(x) { return x; }
`;
  for (const isolated of [false, true]) {
    expect(await check({ 'a.js': js, 't.d.ts': zoned('none') }, { isolated })).toEqual({
      verified: ['other'],
      problems: ['a.js:5 The types that f uses are not known: Clock cannot be found'],
    });
    const clock = 'export interface Clock { a: number }';
    expect(await check({ 'a.js': js, 't.d.ts': zoned('./c.js'), 'c.d.ts': clock }, { isolated })).toEqual({
      verified: ['f', 'other'],
      problems: [],
    });
  }
});

test('a missing type that a function does not use, and a type with two declarations, stop nothing', async () => {
  const unused = `${zoned('none').replace('type N', 'type M')}export type N = number;`;
  const shader = (name: string) => `declare module '*.frag' { const ${name}: string; export default ${name}; }\n`;
  const twice = `import shader from './x.frag';\nexport type N = typeof shader extends string ? number : string;`;
  const cases: Record<string, string>[] = [
    { 'a.ts': use('./t.js'), 't.d.ts': unused },
    { 'a.ts': use('lib'), ...lib('lib', unused) },
    { 'a.ts': use('./t.js'), ...exported("export * from './p.js';", 'export declare const other: number;') },
    // Nothing asks for all exports of a module, so the missing one does not count.
    {
      'a.ts': use('./t.js'),
      't.d.ts': "export type { N } from './o.js';",
      'o.d.ts': "export * from './p.js';\nexport * from 'none';",
      'p.d.ts': 'export type N = number;',
    },
    { 'a.ts': use('lib'), ...lib('lib', zoned('none')), ...lib('none', 'export interface Clock { a: number }') },
    {
      'a.ts': `/// <reference path="./s1.d.ts" />\n/// <reference path="./s2.d.ts" />\n${use('./t.js')}`,
      't.d.ts': twice,
      's1.d.ts': shader('one'),
      's2.d.ts': shader('two'),
    },
  ];
  for (const files of cases) expect(await check(files)).toEqual({ verified: ['other', 'f'], problems: [] });
  // With the real type, the contract is false.
  const real = { ...lib('lib', zoned('none')), ...lib('none', 'export interface Clock { zone: string }') };
  expect(await check({ 'a.ts': use('lib'), ...real })).toEqual({
    verified: ['other'],
    problems: [expect.stringContaining('Postcondition failed')],
  });
});

test('two declarations of the project that differ', async () => {
  const f = (type: string, value: string, name: string) => `import type { ${name} } from './t.js';
/** @ensures typeof result === 'number' */
export function f(x: ${type}): number { return ${value}; }
`;
  for (const [files, declarations] of [
    [f('V', 'x', 'V'), 'export type V = number;\nexport type V = string;'],
    [f('typeof v', 'x', 'v'), 'export declare const v: number;\nexport declare const v: string;'],
    [f('typeof v', 'x', 'v'), 'export declare var v: number;\nexport declare var v: string;'],
    [f('P', 'x.a', 'P'), 'export interface P { readonly a: number }\nexport interface P { readonly a: string }'],
  ] as const) {
    const { verified, problems } = await check({ 'a.ts': files, 't.d.ts': declarations });
    expect(verified, declarations).toEqual([]);
    expect(problems, declarations).toEqual([
      expect.stringMatching(/^a\.ts:3 (?:The types that f uses are not known: .* TS2|a has several declarations)/),
    ]);
    // Each of them is fine alone.
    const [first] = declarations.split('\n');
    expect(await check({ 'a.ts': files, 't.d.ts': first! })).toEqual({ verified: ['f'], problems: [] });
  }
  const shader = (type: string) => `declare module '*.frag' { const value: ${type}; export default value; }\n`;
  const pattern = (second: string) =>
    check({
      'a.ts': `/// <reference path="./s1.d.ts" />\n/// <reference path="./s2.d.ts" />\n${f('N', 'x', 'N')}`,
      't.d.ts': "import shader from './x.frag';\nexport type N = typeof shader;",
      's1.d.ts': shader('number'),
      's2.d.ts': shader(second),
    });
  expect((await pattern('number')).verified).toEqual(['f']);
  expect((await pattern('string')).verified).toEqual([]);
});

test.each(['FormData', 'Headers', 'URLSearchParams'])(
  'avoid duplicate %s declarations in the DOM pack',
  async (name) => {
    const files = {
      'a.ts': `import type { N } from 'react';
        import type {} from 'native';
        /** @ensures Object.is(result, x) */
        export function f(x: N): N { return x; }`,
      ...lib(
        'react',
        `declare global { interface ${name} {} }
        export type N = ${name} extends object ? number : never;`,
      ),
      ...lib('native', `export {}; declare global { class ${name} {} }`),
    };
    expect(await check(files, { compilerOptions: { lib: ['lib.es2022.d.ts', 'lib.dom.d.ts'] } })).toEqual({
      verified: ['f'],
      problems: [],
    });
  },
);
