import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, describe, expect, test } from 'vitest';
import { verify, verifyWithAssumptions } from '../packages/core/src/index.js';

const root = mkdtempSync(join(tmpdir(), 'verifyscript-constants-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
writeFileSync(join(root, 'package.json'), '{"type":"module"}');
let count = 0;
type Files = Record<string, string>;
/** The files share a folder, so each check gives them names of their own. */
async function check(files: Files, options = {}) {
  const run = 'r' + ++count + '-';
  for (const [name, text] of Object.entries(files))
    writeFileSync(join(root, run + name), text.replaceAll("'./", "'./" + run));
  const path = join(root, run + Object.keys(files)[0]!);
  const report = await verify([path], options);
  return { path, verified: report.verified.toSorted(), messages: report.diagnostics.map((d) => d.message) };
}

const example = `import { minutesInHour } from './b.js';

/** @ensures Number.isNaN(hours) || result === hours * 60 */
export function toMinutes(hours: number): number {
  return hours * minutesInHour;
}`;
test('the example of issue 386', async () => {
  const files = { 'a.ts': example, 'b.ts': 'export const minutesInHour = 60;' };
  expect(await check(files)).toMatchObject({ verified: ['toMinutes'], messages: [] });
  const wrong = await check({ ...files, 'b.ts': 'export const minutesInHour = 61;' });
  expect(wrong).toMatchObject({ verified: [], messages: ['Postcondition failed'] });
});

// Each expression has the value 2 in Node.js. `one` differs, so a name matched to the wrong constant is a false proof.
const lib = 'export const one = 1;\nexport const two = 2;\n';
test.each<[string, string, string, Files]>([
  ['a renamed import', "import { two as one } from './lib.js';", 'one', {}],
  ['a namespace', "import * as m from './lib.js';", 'm.two', {}],
  ['a namespace called Math', "import * as Math from './a.js';", 'Math.PI', { 'a.js': 'export const PI = 2;' }],
  [
    'a namespace called Number',
    "import * as Number from './a.js';",
    'Number.MAX_SAFE_INTEGER',
    { 'a.js': 'export const MAX_SAFE_INTEGER = 2;' },
  ],
  ['a constant called NaN', "import { NaN } from './a.js';", 'NaN', { 'a.js': 'export const NaN = 2;' }],
  ['a default export', "import g from './a.js';", 'g', { 'a.js': lib + 'export default two;' }],
  ['a renamed export', "import { one } from './a.js';", 'one', { 'a.js': 'const x = 2;\nexport { x as one };' }],
  [
    'swapped re-exports',
    "import { one } from './a.js';",
    'one',
    { 'a.js': "export { two as one, one as two } from './lib.js';" },
  ],
  ['export *', "import { two } from './a.js';", 'two', { 'a.js': "export * from './lib.js';" }],
  [
    'a local export that hides one of export *',
    "import { one } from './a.js';",
    'one',
    { 'a.js': "export * from './lib.js';\nexport const one = 2;" },
  ],
  [
    'a namespace in a namespace',
    "import * as m from './a.js';",
    'm.ns.two',
    { 'a.js': "export * as ns from './lib.js';" },
  ],
  [
    'a constant of constants',
    "import { x } from './a.js';",
    'x',
    { 'a.js': 'const y = 0.5;\nexport const x = y * 4;' },
  ],
  [
    'a power',
    "import { x } from './a.js';",
    'x === 100000000 ? 2 : 1',
    { 'a.js': 'export const x = Math.pow(10, 8);' },
  ],
  ['a string', "import { s } from './a.js';", 's.length', { 'a.js': "export const s = 'ab';" }],
  ['a string of a namespace', "import * as m from './a.js';", 'm.s.length', { 'a.js': "export const s = 'ab';" }],
  ['a boolean', "import { on } from './a.js';", 'on ? 2 : 1', { 'a.js': 'export const on = !false;' }],
  ['a bigint', "import { b } from './a.js';", 'b === 3n ? 2 : 1', { 'a.js': 'export const b = 3n;' }],
  [
    'rounding',
    "import { x } from './a.js';",
    'x === 0.30000000000000004 ? 2 : 1',
    { 'a.js': 'export const x = 0.1 + 0.2;' },
  ],
  ['negative zero', "import { z } from './a.js';", 'Object.is(z, 0) ? 1 : 2', { 'a.js': 'export const z = -0;' }],
  // The modules import each other, but no function runs before both are ready.
  [
    'modules that import each other',
    "import { x } from './a.js';",
    'x',
    { 'a.js': "import { f } from './main.js';\nexport const x = 2;\nexport const g = () => f();" },
  ],
])('%s has the value of the constant', async (_, imports, value, files) => {
  const run = (result: number) =>
    check({
      'main.js': `${imports}\n/** @returns {number} @ensures result === ${result} */\nexport function f() { return ${value}; }`,
      'lib.js': lib,
      ...files,
    });
  const right = await run(2);
  expect(right.messages).toEqual([]);
  expect(right.verified).toContain('f');
  expect((await import(pathToFileURL(right.path).href)).f()).toBe(2);
  const wrong = await run(1);
  expect(wrong.messages).toContain('Postcondition failed');
  expect(wrong.verified).not.toContain('f');
});

test('contracts, defaults and records can use an imported constant', async () => {
  const main = `import { LIMIT } from './b.js';
import * as m from './b.js';
/** @requires 0 <= x && x <= LIMIT\n * @ensures result <= m.LIMIT + 1 */
export function next(x: number): number { return x + 1; }
/** @ensures Object.is(result, x) */
export function pick(x: number = LIMIT): number { return x; }
/** @ensures result === 10 */
export function call(): number { return pick(m.LIMIT); }
/** @ensures result.LIMIT === 10 */
export function box(): { readonly LIMIT: number } { return { LIMIT }; }
export function member(x: number = m.LIMIT): number { return x; }`;
  const b = { 'b.ts': 'export const LIMIT = 10;' };
  const right = await check({ 'a.ts': main, ...b });
  expect(right).toMatchObject({ verified: ['box', 'call', 'member', 'next', 'pick'], messages: [] });
  const wrong = main.replace('result <= m.LIMIT + 1', 'result <= m.LIMIT').replace('LIMIT === 10', 'LIMIT === 9');
  expect((await check({ 'a.ts': wrong, ...b })).verified).toEqual(['call', 'member', 'pick']);
});

test('a parameter or local hides an imported constant', async () => {
  const main = (ensures: string) => `import { LIMIT } from './b.js';
/** @ensures ${ensures} */
export function f(LIMIT: number): boolean { return LIMIT === 10; }
/** @ensures result === 3 */
export function g(): number { const LIMIT = 3; return LIMIT; }
export const use = (): number => LIMIT;`;
  const b = { 'b.ts': 'export const LIMIT = 10;' };
  expect(await check({ 'a.ts': main('true'), ...b })).toMatchObject({ verified: ['f', 'g', 'use'], messages: [] });
  expect(await check({ 'a.ts': main('result'), ...b })).toMatchObject({
    verified: ['g', 'use'],
    messages: ['Postcondition failed'],
  });
});

test('safe-integer mode checks the value of a constant', async () => {
  const main = "import { x } from './b.js';\nexport function f(): number { return x; }";
  const run = async (value: string) =>
    (await check({ 'a.ts': main, 'b.ts': `export const x = ${value};` }, { numericMode: 'safe-integer' })).verified;
  expect(await run('60')).toEqual(['f']);
  expect(await run('0.5')).toEqual([]);
});

const unknown = 'x is an imported constant whose value is unknown here. Initialize it with literals';
test.each([
  ['a let', 'export let x = 2;', 'x is an imported variable that can change. Declare it with const'],
  [
    'a let that changes',
    'export let x = 2;\nexport function set(): void { x = 3; }',
    'x is an imported variable that can change',
  ],
  ['a default export of a let', 'let x = 2;\nexport default x;\nexport { x };', 'x is an imported variable that can'],
  ['a call', 'export const x = Date.now();', unknown],
  ['a random number', 'export const x = Math.random();', unknown],
  [
    'a power that is no integer',
    'export const x = Math.pow(10, -8);',
    'value is unknown here. Math.pow(10, -8) is unsup',
  ],
  ['a destructured value', 'export const [x] = [2];', unknown],
  ['a conversion', "export const x = parseInt('2');", unknown],
  ['an enum', 'export enum x { A = 2 }', 'x is an enum, which is unsupported in checked code'],
])('%s is rejected', async (_, declaration, message) => {
  const main = (value: string) =>
    `import { x } from './b.js';\nimport * as m from './b.js';\nexport function f(): number { return Number(${value}); }`;
  for (const value of ['x', 'm.x']) {
    const report = await check({ 'a.ts': main(value), 'b.ts': declaration });
    expect(report.verified).not.toContain('f');
    expect(report.messages.join('\n')).toContain(message.replace(/^x/, value));
  }
});

test('a mask can combine imported numeric literals', async () => {
  const main = `import { SPACE, TAB } from './kinds.js';
    const BREAKS = 1 << SPACE | 1 << TAB;
    /** @requires kind === 1 || kind === 5
     * @ensures result */
    export function breaksAfter(kind: number): boolean { return (1 << kind & BREAKS) !== 0; }`;
  const run = (text: string) => check({ 'a.ts': text, 'kinds.ts': 'export const SPACE = 1; export const TAB = 5;' });
  const right = await run(main);
  expect(right).toMatchObject({ verified: ['breaksAfter'], messages: [] });
  const bad = await run(main.replace('@ensures result', '@ensures !result'));
  expect((await verify([bad.path])).diagnostics[0]).toMatchObject({
    message: 'Postcondition failed',
    line: 4,
    counterexample: expect.anything(),
  });
});

// With a cycle, `late` would be read before it is ready.
test('a constant cannot be initialized through an import cycle', async () => {
  const main = "import { late } from './b.js';\nexport const early = 1;\nexport function f(): number { return late; }";
  for (const value of ['early', 'm.early', '-early', 'Math.pow(early, 2)']) {
    const b = `import { early } from './a.js';\nimport * as m from './a.js';\nexport const late = ${value};`;
    const report = await check({ 'a.ts': main, 'b.ts': b });
    expect(report.verified).toEqual([]);
    expect(report.messages.join('\n')).toMatch(/earlier constants of its file|A power works only/);
  }
});

test('a value with the type of a module is not the module', async () => {
  const main = `import * as m from './b.js';
/** @ensures result === 2 */
export function f(x: typeof m): number { return x.two; }`;
  expect((await check({ 'a.ts': main, 'b.ts': 'export const two = 2;' })).verified).toEqual([]);
});

const powers: [expression: string, value: number][] = [
  ['Math.pow(10, 8)', 1e8],
  ['-Math.pow(10, 8)', -1e8],
  ['Math.pow(ten, 8) * 24 * 60 * 60 * 1000', 8.64e15],
  ['ten ** (4 + 4 - 1)', 1e7],
  ['(-2) ** 3', -8],
  ['(-1) ** 9007199254740991', -1],
  ['Math.pow(0, 0)', 1],
  ['0 ** 3', 0],
  ['5 ** -0', 1],
  ['2 ** 52', 4503599627370496],
  ['-((2 ** 3) ** 2)', -64],
  ['2 ** 3 ** 2', 512],
  ['Math.max(3, Math.pow(2, 2))', 4],
];
test.each(['mixed', 'float64', 'safe-integer'] as const)(
  'a power of constants matches Node in %s mode',
  async (mode) => {
    const source = (add: number) =>
      powers
        .map(([text, value], i) => {
          // oxlint-disable-next-line no-new-func -- the test compares with the engine
          expect(new Function('ten', `return ${text};`)(10), text).toBe(value);
          return `const c${i} = ${text};
/** @ensures result === ${value + add} */
export function constant${i}(): number { return c${i}; }
/** @ensures result === ${value + add} */
export function body${i}(): number { return ${text}; }`;
        })
        .join('\n');
    const right = await check({ 'a.ts': 'const ten = 10;\n' + source(0) }, { numericMode: mode });
    expect(right.messages).toEqual([]);
    expect(right.verified).toHaveLength(2 * powers.length);
    const wrong = await check({ 'a.ts': 'const ten = 10;\n' + source(1) }, { numericMode: mode });
    expect(wrong.verified).toEqual([]);
  },
);

test.each([
  'Math.pow(10, 16)',
  'Math.pow(2, 53)',
  'Math.pow(10, -2)',
  'Math.pow(-0, 3)',
  'Math.pow(2, 0.5)',
  'Math.pow(2, 1e15)',
  'Math.pow(9007199254740993, 1)',
])('the constant %s is rejected', async (text) => {
  const main = `const x = ${text};\nexport function f(): number { return x; }`;
  const report = await check({ 'a.ts': main });
  expect(report.verified).toEqual([]);
  expect(report.messages.join('\n')).toContain(`${text} is unsupported. A power works only`);
});

test.each(['x ** 3', 'Number(3n ** 3n)', 'imported ** x'])('%s is rejected in a function', async (text) => {
  const main = `import { imported } from './b.js';\nexport function f(x: number): number { return ${text}; }`;
  const report = await check({ 'a.ts': main, 'b.ts': 'export const imported = 3;' });
  expect(report.verified).toEqual([]);
  expect(report.messages.join('\n')).toContain('A power works only on integer constants');
});

test('a negative power of 2 is exact in a function', async () => {
  const main = (value: number) =>
    `/** @ensures result === ${value} */\nexport function f(): number { return 2 ** -1; }`;
  expect(await check({ 'a.ts': main(0.5) })).toMatchObject({ verified: ['f'], messages: [] });
  expect(await check({ 'a.ts': main(0.25) })).toMatchObject({ verified: [], messages: ['Postcondition failed'] });
});

test('a parameter hides a constant in a power, and Math can be another name', async () => {
  const main = `const n = 3;
/** @ensures result === 8 */
export function f(n: number): number { return Math.pow(2, n); }
const lib = 1;
/** @ensures result === 8 */
export function g(Math: { readonly pow: number }): number { return Math.pow; }`;
  expect((await check({ 'a.ts': main })).verified).toEqual([]);
});

describe('a frozen regular expression', () => {
  const frozen = 'export const pattern = Object.freeze(/^ok$/);\n';
  const user = (name = '{ pattern }', use = 'pattern.test(s)', claim = "s !== 'ok' || result", from = './b.ts') =>
    `import ${name} from '${from}';\n/** @ensures ${claim} */\nexport function check(s: string): boolean { return ${use}; }`;
  /** Checks a.ts. No import leads to other.ts, which the project runs too. */
  const run = async (files: Files, other = '', closedRegexImports = false) => {
    const folder = mkdtempSync(join(root, 'frozen-'));
    const all: Files = { 'a.ts': user(), 'b.ts': frozen, 'other.ts': other + '\nexport {};', ...files };
    for (const [name, text] of Object.entries(all)) writeFileSync(join(folder, name), text);
    const { verified, diagnostics } = await verify([join(folder, 'a.ts')], {
      closedRegexImports,
      otherFiles: [join(folder, 'other.ts')],
      compilerOptions: { target: 9, module: 99, moduleResolution: 100, allowImportingTsExtensions: true, noEmit: true },
    });
    return { verified, messages: diagnostics.map((d) => d.message) };
  };

  test.each<[string, Files]>([
    ['its own name', {}],
    ['a renamed import', { 'a.ts': user('{ pattern as p }', 'p.test(s)') }],
    ['a namespace', { 'a.ts': user('* as m', 'm.pattern.test(s)') }],
    [
      'a renamed re-export',
      {
        'a.ts': user('{ q }', 'q.test(s)', undefined, './c.ts'),
        'c.ts': "export { pattern as q } from './b.ts';",
      },
    ],
    ['new RegExp', { 'b.ts': "export const pattern = Object.freeze(new RegExp('^ok$'));" }],
    ['a string method', { 'a.ts': user(undefined, 's.search(pattern) === 0') }],
  ])('is known in another file through %s', async (_, files) => {
    expect(await run(files)).toEqual({ verified: ['check'], messages: [] });
    const wrong = Object.fromEntries(
      Object.entries({ 'a.ts': user(), ...files }).map(([name, text]) => [
        name,
        text.replace("s !== 'ok'", "s !== 'no'"),
      ]),
    );
    expect(await run(wrong)).toEqual({ verified: [], messages: ['Postcondition failed'] });
  });

  const plain = 'export const pattern = /^ok$/;';
  test('closed consumers can use a named import, including a renamed one', async () => {
    for (const source of [user(), user('{pattern as p}', 'p.test(s)')]) {
      const files = { 'a.ts': source, 'b.ts': plain };
      expect((await run(files)).verified).toEqual([]);
      expect(await run(files, '', true)).toEqual({ verified: ['check'], messages: [] });
      expect((await run({ ...files, 'a.ts': source.replace("s !== 'ok'", "s !== 'no'") }, '', true)).messages).toEqual([
        'Postcondition failed',
      ]);
    }
    const { path } = await check({ 'a.ts': user(undefined, undefined, undefined, './b.js'), 'b.ts': plain });
    expect((await verifyWithAssumptions([path], { closedRegexImports: true })).assumptions).toMatchObject([
      { name: 'check', closedRegexImports: true },
    ]);
  });

  test.each([
    'p.lastIndex = 1;',
    'p.test = () => false;',
    'p.exec = () => null;',
    'const copy = p;',
    'declare function leak(r:RegExp): void; leak(p);',
    '/** @ensures true */\nexport function search(s:string) { return s.search(p); }',
    'export {p};',
    'export default p;',
    "export * from './b.ts';",
    "import('./b.ts').then(m=>m.pattern.compile('no'))",
  ])('closed consumers still reject %s', async (code) => {
    const other = "import {pattern as p} from './b.ts';\n" + code;
    expect((await run({ 'b.ts': plain }, other, true)).verified).toEqual([]);
  });
  test.each(['export let pattern = /^ok$/;', 'export const pattern = /^ok$/g;', 'export const pattern = /^ok$/y;'])(
    'closed consumers reject %s',
    async (text) => {
      expect((await run({ 'b.ts': text }, '', true)).verified).toEqual([]);
    },
  );

  const named = "import { pattern } from './b.ts';\n";
  test.each([
    ['compile', named + "pattern.compile('no');"],
    ['compile as an element', named + "pattern['compile']('no');"],
    ['compile under a calculated key', named + "const k = 'com' + 'pile';\n(pattern as any)[k]('no');"],
    ['compile of a renamed import', "import { pattern as p } from './b.ts';\np.compile('no');"],
    ['an alias', named + "const p: any = pattern;\np.compile('no');"],
    ['an argument', named + "((p: any) => p.compile('no'))(pattern);"],
    ['a property', named + "const o: any = { pattern };\no.pattern.compile('no');"],
    ['Reflect', named + "Reflect.apply(RegExp.prototype.compile, pattern, ['no']);"],
    ['a namespace', "import * as m from './b.ts';\nm.pattern.compile('no');"],
    [
      'a namespace that is passed on',
      "import * as m from './b.ts';\nObject.values(m).forEach((p) => p.compile('no'));",
    ],
    ['a namespace that is taken apart', "import * as m from './b.ts';\nconst { pattern: p } = m;\np.compile('no');"],
    [
      'a string type that hides an object',
      "const s: string = { search: (r: any) => r.compile('no') } as any;\n" + named + 's.search(pattern);',
    ],
    ['a dynamic import', "import('./b.ts').then((m) => m.pattern.compile('no'));"],
    [
      'a dynamic import of type any',
      "const path: string = './b.ts';\nconst { pattern } = await import(path);\npattern.compile('no');",
    ],
    ['eval', named + "pattern.test('');\neval(\"pattern.compile('no')\");"],
  ])('is unknown if a file that no import leads to has %s', async (_, other) => {
    expect(await run({}, other)).toEqual({
      verified: [],
      messages: [
        expect.stringMatching(/^pattern is a regular expression that other code could change\. See .* of other\.ts/),
      ],
    });
  });

  test('allows reads and unrelated code in other files', async () => {
    const other = `${named}
const engine: any = { compile: (s: string) => s };
export const compiled = engine.compile('x');
export const found = pattern.test('x') ? pattern.source : typeof pattern;
export function local(pattern: RegExp) { return pattern.exec('x'); }`;
    expect(await run({}, other)).toEqual({ verified: ['check'], messages: [] });
  });

  test.each([
    ['no freeze', 'export const pattern = /^ok$/;', 'other code could change'],
    ['let', 'export let pattern = Object.freeze(/^ok$/);', 'other code could change'],
    ['the g flag', 'export const pattern = Object.freeze(/^ok$/g);', 'throws a TypeError'],
    ['the y flag', "export const pattern = Object.freeze(new RegExp('ok', 'iy'));", 'throws a TypeError'],
    ['another Object', "import { Object } from './c.ts';\n" + frozen, 'unknown here'],
  ])('is unknown with %s', async (_, text, message) => {
    const c = 'export const Object = { freeze: (_: RegExp) => /^no$/ };';
    const { verified, messages } = await run({ 'b.ts': text, 'c.ts': c });
    expect(verified).toEqual([]);
    expect(messages.join()).toContain(message);
  });
});
