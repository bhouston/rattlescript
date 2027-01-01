import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, expect, test, vi } from 'vitest';
import { watch } from '../packages/cli/src/watch.js';
import { loadProject, verify, verifyWithAssumptions, type Options } from '../packages/core/src/index.js';

// Every form of import and export that names a function. A call must mean the function that runs.
const root = mkdtempSync(join(tmpdir(), 'verifyscript-forms-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let count = 0;
type Files = Record<string, string>;
function project(files: Files) {
  const dir = join(root, String(++count));
  const all = { 'package.json': '{"name":"app","type":"module"}', ...files };
  for (const [name, text] of Object.entries(all)) {
    const path = join(dir, name.replace(/^acme\//, 'node_modules/acme/'));
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }
  return dir;
}
async function check(files: Files, options: Options = {}, roots = [Object.keys(files)[0]!]) {
  const dir = project(files);
  const report = await verify(
    roots.map((name) => join(dir, name)),
    options,
  );
  return { dir, verified: report.verified.toSorted(), messages: report.diagnostics.map((d) => d.message) };
}

const fn = (name: string, value: number, modifiers = 'export ') =>
  `/** @returns {number} @ensures result === ${value} */\n${modifiers}function ${name}() { return ${value}; }\n`;
const f = (call: string, value: number | string) =>
  `/** @returns {number} @ensures result === ${value} */\nexport function f() { return ${call}; }\n`;
// `one` and `two` differ, so a call matched to the wrong one gives a false proof.
const lib = fn('one', 1) + fn('two', 2);

const forms: [string, string, string, Files][] = [
  ['a renamed import', "import { two as one } from './lib.js';", 'one()', {}],
  ['a constant bound to an imported function', "import * as m from './lib.js'; export const two = m.two;", 'two()', {}],
  ['a namespace import', "import * as m from './lib.js';", 'm.two()', {}],
  [
    'a default import of a named function',
    "import one from './a.js';",
    'one()',
    { 'a.js': fn('one', 1) + fn('two', 2, 'export default ') },
  ],
  [
    'export default f',
    "import one from './a.js';",
    'one()',
    { 'a.js': fn('one', 1) + 'export default two;\n' + fn('two', 2, '') },
  ],
  [
    'export default of an import',
    "import one from './a.js';",
    'one()',
    { 'a.js': "import { two } from './lib.js';\nexport default two;" },
  ],
  [
    'a default and a named import in one statement',
    "import g, { one } from './a.js';",
    'g() + 0 * one()',
    { 'a.js': fn('one', 1) + fn('two', 2, 'export default ') },
  ],
  [
    'a default and a namespace import in one statement',
    "import g, * as m from './a.js';",
    'g() + 0 * m.one()',
    { 'a.js': fn('one', 1) + fn('two', 2, 'export default ') },
  ],
  [
    'the default member of a namespace',
    "import * as m from './a.js';",
    'm.default()',
    { 'a.js': fn('one', 1) + fn('two', 2, 'export default ') },
  ],
  ['export { f } from', "import { two } from './a.js';", 'two()', { 'a.js': "export { two } from './lib.js';" }],
  [
    'export { a as b } from',
    "import { one } from './a.js';",
    'one()',
    { 'a.js': "export { two as one, one as two } from './lib.js';" },
  ],
  [
    'export { a as b }',
    "import { one } from './a.js';",
    'one()',
    { 'a.js': fn('one', 1, '') + fn('two', 2, '') + 'export { two as one, one as two };' },
  ],
  [
    'export { f as default }',
    "import g from './a.js';",
    'g()',
    { 'a.js': fn('one', 1) + fn('two', 2, '') + 'export { two as default };' },
  ],
  [
    'export { default as f } from',
    "import { g } from './a.js';",
    'g()',
    { 'a.js': "export { default as g } from './b.js';", 'b.js': fn('two', 2, 'export default ') },
  ],
  [
    'an exported import',
    "import { g } from './a.js';",
    'g()',
    { 'a.js': "import { two as h } from './lib.js';\nexport { h as g };" },
  ],
  ['export *', "import { two } from './a.js';", 'two()', { 'a.js': "export * from './lib.js';" }],
  [
    'a namespace import of export *',
    "import * as m from './a.js';",
    'm.two()',
    { 'a.js': "export * from './lib.js';" },
  ],
  ['export * as ns', "import { ns } from './a.js';", 'ns.two()', { 'a.js': "export * as ns from './lib.js';" }],
  [
    'a namespace in a namespace',
    "import * as m from './a.js';",
    'm.ns.two()',
    { 'a.js': "export * as ns from './lib.js';" },
  ],
  [
    'a namespace as the default export',
    "import m from './a.js';",
    'm.two()',
    { 'a.js': "import * as ns from './lib.js';\nexport default ns;" },
  ],
  [
    'a chain of re-exports',
    "import * as m from './a.js';",
    'm.one()',
    {
      'a.js': "export * from './b.js';",
      'b.js': "import { g } from './c.js';\nexport { g as one };",
      'c.js': "export * from './d.js';",
      'd.js': "export { two as g } from './lib.js';",
    },
  ],
  [
    'an arrow function',
    "import g, * as m from './a.js';",
    'g() + 0 * m.two()',
    {
      'a.js': '/** @returns {number} @ensures result === 2 */\nexport const two = () => 2;\nexport default two;',
    },
  ],
  [
    'modules that re-export each other',
    "import { two } from './a.js';",
    'two()',
    {
      'a.js': "export * from './b.js';\nexport * from './lib.js';",
      'b.js': "export * from './a.js';",
    },
  ],
  [
    'a local export that hides one of export *',
    "import { one } from './a.js';",
    'one()',
    { 'a.js': "export * from './lib.js';\n" + fn('one', 2) },
  ],
  [
    'an explicit re-export that hides one of export *',
    "import { one } from './a.js';",
    'one()',
    { 'a.js': "export * from './lib.js';\nexport { two as one } from './lib.js';" },
  ],
  [
    'one function through two export *',
    "import { two } from './a.js';",
    'two()',
    { 'a.js': "export * from './b.js';\nexport * from './lib.js';", 'b.js': "export * from './lib.js';" },
  ],
  ['a module that imports itself', "import * as self from './main.js';", 'self.two()', { 'main.js': fn('two', 2) }],
  // Names that the checker would otherwise read as its own or as built in.
  ...['Math', 'Number', 'Object', 'String', 'Array'].map((name): [string, string, string, Files] => [
    'a namespace called ' + name,
    `import * as ${name} from './a.js';`,
    `${name}.isNaN() === 1 && ${name}.is() === 1 && ${name}.slice() === 1 && ${name}.map() === 1 ? ${name}.max() : 3`,
    { 'a.js': fn('max', 2) + ['isNaN', 'is', 'slice', 'map'].map((n) => fn(n, 1)).join('') },
  ]),
];
test.each(forms)('%s', async (_, imports, call, files) => {
  const run = (value: number) => {
    const main = imports + '\n' + (files['main.js'] ?? '') + f(call, value);
    return check({ ...files, 'main.js': main, 'lib.js': lib }, {}, ['main.js']);
  };
  const right = await run(2);
  expect(right.messages).toEqual([]);
  expect(right.verified).toContain('f');
  expect((await import(pathToFileURL(join(right.dir, 'main.js')).href)).f()).toBe(2);
  const wrong = await run(1);
  expect(wrong.messages).toEqual(['Postcondition failed']);
  expect(wrong.verified).not.toContain('f');
});

test('a namespace alias uses the imported function contract and rejects a mutable replacement', async () => {
  const files = {
    'main.js': `import * as vec from './vec.js';
      export const dot = vec.dot;
      /** @param {number} a
       * @param {number} b
       * @returns {number}
       * @ensures Object.is(result, a * b) */
      export function product(a,b) { return dot(a,b); }`,
    'vec.js': `/** @param {number} a
       * @param {number} b
       * @returns {number}
       * @ensures Object.is(result, a * b) */
      export function dot(a,b) { return a * b; }`,
  };
  expect(await check(files)).toMatchObject({ verified: ['dot', 'product'], messages: [] });
  const bad = project({ ...files, 'main.js': files['main.js'].replace('a * b', '1') });
  expect((await verify([join(bad, 'main.js')])).diagnostics[0]).toMatchObject({
    message: 'Postcondition failed',
    line: 6,
    counterexample: expect.anything(),
  });
  const changed = await check({
    ...files,
    'main.js': files['main.js'].replace('const dot', 'let dot') + '\ndot = () => 0;',
  });
  expect(changed.verified).not.toContain('product');
  const reassigned = await check({ ...files, 'vec.js': files['vec.js'] + '\ndot = () => 0;' });
  expect(reassigned.verified).not.toContain('product');
});

test('a namespace call passes and returns records, arrays and strings, and proves preconditions', async () => {
  const files = (index: number, first = 2) => ({
    'main.ts': `import * as m from './a.js';
/** @requires xs.length > 0\n * @ensures Object.is(result, xs[0]) */
export function head(xs: number[]): number { return m.first(xs); }
/** @ensures result === ${first} */
export function f(): bigint { const xs = m.map(${index}n); const p = m.pair({ x: xs[0] }); return m.slice('b') === 'ab' ? p.x + 1n : 0n; }`,
    'a.ts': `/** @requires xs.length > 0\n * @ensures Object.is(result, xs[0]) */
export function first(xs: readonly number[]): number { return xs[0]; }
/** @requires n > 0n\n * @ensures result.length === 1 && result[0] === n */
export function map(n: bigint): readonly bigint[] { return [n]; }
/** @ensures result.x === p.x */
export function pair(p: { readonly x: bigint }): { readonly x: bigint } { return { x: p.x }; }
/** @ensures result === 'a' + s */
export function slice(s: string): string { return 'a' + s; }`,
  });
  const claims = (n: string) => ({ ...files(1), 'main.ts': files(1)['main.ts'].replace('result === 2', n) });
  const right = await check(claims('result === 2n'));
  expect(right.messages).toEqual([]);
  expect(right.verified).toEqual(['f', 'first', 'head', 'map', 'pair', 'slice']);
  expect((await check(claims('result === 3n'))).messages).toContain('Postcondition failed');
  const zero = { ...files(0), 'main.ts': files(0)['main.ts'].replace('result === 2', 'true') };
  expect((await check(zero)).messages).toContain('Precondition failed calling map');
});

// The package has two functions and hands them on in each way.
const declared = (name: string, value: number) =>
  `/** @ensures result === ${value} */\nexport declare function ${name}(): number;\n`;
const acme = {
  'acme/package.json':
    '{"name":"acme","version":"1.0.0","type":"module","exports":{".":{"types":"./index.d.ts"},"./more":{"types":"./more.d.ts"}}}',
  'acme/index.d.ts': declared('one', 1) + declared('two', 2) + 'export default two;',
  'acme/more.d.ts': "export * from './index.js';\nexport { two as first } from 'zeta';\nexport * as ns from 'zeta';",
  'node_modules/zeta/package.json': '{"name":"zeta","types":"./index.d.ts"}',
  'node_modules/zeta/index.d.ts': declared('one', 2) + declared('two', 1),
};
test.each<[string, string, string, string, Files]>([
  ['a renamed import', "import { two as one } from 'acme';", 'one()', 'acme.two', {}],
  ['a namespace', "import * as m from 'acme';", 'm.two()', 'acme.two', {}],
  ['a default import', "import one from 'acme';", 'one()', 'acme.default', {}],
  ['the default member of a namespace', "import * as m from 'acme';", 'm.default()', 'acme.default', {}],
  ['export * of the package', "import * as m from 'acme/more';", 'm.two()', 'acme/more.two', {}],
  ['a namespace of another package', "import { ns } from 'acme/more';", 'ns.one()', 'acme/more.one', {}],
  ['export * here', "import { two } from './a.js';", 'two()', 'acme.two', { 'a.ts': "export * from 'acme';" }],
  [
    'a renamed re-export here',
    "import * as m from './a.js';",
    'm.one()',
    'acme.two',
    { 'a.ts': "export { two as one } from 'acme';" },
  ],
  [
    'a namespace here',
    "import { acme } from './a.js';",
    'acme.two()',
    'acme.two',
    { 'a.ts': "export * as acme from 'acme';" },
  ],
  [
    'a default export here',
    "import g from './a.js';",
    'g()',
    'acme.two',
    { 'a.ts': "import { two } from 'acme';\nexport default two;" },
  ],
  [
    'the second of two export * here',
    "import { two } from './a.js';",
    'two()',
    'acme.two',
    {
      'a.ts': "export * from './b.js';\nexport * from 'none';\nexport * from 'acme';",
      'b.ts': typed('three', 3),
      'node_modules/none/index.d.ts': declared('four', 4),
    },
  ],
  [
    'files here that re-export each other',
    "import { two } from './a.js';",
    'two()',
    'acme.two',
    { 'a.ts': "export * from './b.js';\nexport * from 'acme';", 'b.ts': "export * from './a.js';" },
  ],
])('a package function through %s', async (_, imports, call, name, files) => {
  const run = async (value: number) => {
    const main = `${imports}\n/** @ensures result === ${value} */\nexport function f(): number { return ${call}; }`;
    const dir = project({ ...acme, ...files, 'main.ts': main });
    return verifyWithAssumptions([join(dir, 'main.ts')]);
  };
  const right = await run(2);
  expect(right.diagnostics).toEqual([]);
  expect(right.assumptions[0]!.trusted.map((t) => t.name)).toEqual([name]);
  expect((await run(1)).diagnostics.map((d) => d.message)).toEqual(['Postcondition failed']);
});

test('approval and errors name the package function behind a namespace or a re-export', async () => {
  const main = "import * as m from './a.js';\nexport function f(): number { return m.first(); }";
  const files = { 'main.ts': main, 'a.ts': "export * from 'acme/more';", ...acme };
  expect((await check(files, { approvedContracts: ['zeta'] })).verified).toEqual(['f']);
  expect((await check(files, { approvedContracts: ['acme'] })).messages).toEqual(
    ["Cannot use first from 'acme/more': the contracts of zeta are not approved"].map((message) =>
      expect.stringContaining(message),
    ),
  );
  const bare = { ...files, 'node_modules/zeta/index.d.ts': 'export declare function two(): number;' };
  expect((await check(bare)).messages[0]).toContain("Cannot use first from 'acme/more': it has no contract");
});

const react = {
  'node_modules/react/package.json': '{"name":"react","types":"./index.d.ts"}',
  'node_modules/react/index.d.ts': `export = React; export as namespace React;
declare namespace React {
  type ReactNode = string | readonly object[] | null;
  type Key = number;
  interface Box { readonly size: bigint }
  function useState<T>(value: T): [T, (value: T) => void];
}`,
  'node_modules/react/jsx-runtime.d.ts':
    'export namespace JSX { interface Element {} interface IntrinsicElements { [name: string]: object } }',
};
const component = (extra = '') => `import React from 'react';
import * as All from 'react';
import { useState, type ReactNode } from 'react';
import type { Box, Key } from 'react';
import { LIMIT, Shape } from './values.js';
/** @ensures result === n + 1n */
export function next(n: bigint): bigint { return n + 1n; }
export function View(props: { children: ReactNode }) {
  const [n, setN] = useState(0n);
  React.useState(LIMIT); All.useState(Shape);
  return <button onClick={() => setN(next(n))}>{props.children}</button>;
}
${extra}`;
test('imports that no checked function uses do not matter', async () => {
  const compilerOptions = { jsx: 4 };
  const values = 'export const LIMIT = 3;\nexport const Shape = 4;';
  const run = (extra?: string) =>
    check({ 'a.tsx': component(extra), 'values.ts': values, ...react }, { compilerOptions });
  expect(await run()).toMatchObject({ verified: ['next'], messages: [] });
  const uses: [string, string][] = [
    ['(): bigint { const [n] = useState(1n); return n; }', "Cannot use useState from 'react': generic"],
    ['(): bigint { const [n] = React.useState(1n); return n; }', "Cannot use useState from 'react': generic"],
    ['(): bigint { const [n] = All.useState(1n); return n; }', "Cannot use useState from 'react': generic"],
    ['(x: ReactNode): bigint { return 1n; }', 'Expected bigint, number'],
  ];
  for (const [code, message] of uses) {
    const report = await run('/** @ensures true */\nexport function g' + code);
    expect(report.verified, code).toEqual(['next']);
    expect(report.messages.join('\n'), code).toContain(message);
  }
  const limit = '/** @ensures result === 3 */\nexport function g(): number { return LIMIT; }';
  expect(await run(limit)).toMatchObject({ verified: ['g', 'next'], messages: [] });
  expect((await run(limit.replace('=== 3', '=== 4'))).messages).toEqual(['Postcondition failed']);
  const box = '/** @ensures result === b.size */\nexport function g(b: Box): bigint { return b.size; }';
  expect(await run(box)).toMatchObject({ verified: ['g', 'next'], messages: [] });
  expect((await run(box.replace('b.size', '1n'))).messages).toEqual(['Postcondition failed']);
  for (const type of ['Key', 'React.Key']) {
    const key = `/** @ensures Object.is(result, k) */\nexport function g(k: ${type}): number { return k; }`;
    expect(await run(key)).toMatchObject({ verified: ['g', 'next'], messages: [] });
    expect((await run(key.replace('result, k', 'result, 1'))).messages).toEqual(['Postcondition failed']);
  }
});

test('a component that writes a property does not replace a member of a namespace', async () => {
  const view = 'export function View(p: { two: number }) { p.two = 3; return <p />; }';
  const main = `import * as m from './lib.js';\n${view}\n/** @ensures result === 2 */\nexport function f(): number { return m.two(); }`;
  const files = {
    'a.tsx': main,
    'lib.ts': 'export function two(): 2 { return 2; }'.replace(': 2', ': number'),
    ...react,
  };
  files['lib.ts'] = '/** @ensures result === 2 */\n' + files['lib.ts'];
  expect(await check(files, { compilerOptions: { jsx: 4 } })).toMatchObject({
    verified: ['f', 'two'],
    messages: [],
  });
});

// `lie` returns 1 and nothing says 2, so a proof of `result === 2` is false.
test.each<[string, Files, RegExp]>([
  [
    'an ambiguous name of two export *',
    { 'a.ts': "export * from './b.js';\nexport * from './c.js';", 'b.ts': typed('one', 1), 'c.ts': typed('one', 2) },
    /TS2305|TS2308/,
  ],
  [
    'export * does not hand on the default',
    { 'a.ts': "export * from './b.js';", 'b.ts': typed('one', 2, 'export default ') },
    /TS2305|TS2724|TS2339/,
  ],
  [
    'a cycle without a declaration',
    { 'a.ts': "export { one } from './b.js';", 'b.ts': "export { one } from './a.js';" },
    /TS2303/,
  ],
  ['a constant', { 'a.ts': 'export const one = 2;' }, /TS2349/],
  [
    'a mutable arrow',
    { 'a.ts': 'export let one = (): number => 1;\nexport function set(): void { one = () => 3; }' },
    /let one is assigned again/,
  ],
  ['a generic arrow', { 'a.ts': 'export const one: <T>() => number = () => 1;' }, /has type parameters/],
  [
    'a file outside the check that is a declaration',
    { 'a.ts': "export * from './b.js';", 'b.d.ts': typed('one', 2, 'export declare ').replace(/ \{.*/, ';') },
    /Expected a TypeScript or JavaScript implementation file/,
  ],
  [
    'a re-export of a file with a false contract',
    { 'a.ts': "export * from './b.js';", 'b.ts': typed('one', 2).replace('return 2', 'return 1') },
    /Postcondition failed/,
  ],
])('a named import cannot reach %s', async (_, files, message) => {
  for (const [imports, call] of [
    ["import { one } from './a.js';", 'one()'],
    ["import * as m from './a.js';", 'm.one()'],
  ]) {
    const main = `${imports}\n/** @ensures result === 2 */\nexport function f(): number { return ${call}; }`;
    const report = await check({ 'main.ts': main, ...files });
    if (!message.source.startsWith('Post')) expect(report.verified).toEqual([]);
    expect(report.messages.join('\n')).toMatch(message);
  }
});
function typed(name: string, value: number, modifiers = 'export ') {
  return `/** @ensures result === ${value} */\n${modifiers}function ${name}(): number { return ${value}; }\n`;
}

test.each([
  ['a mutable binding', 'let one = 2;\nexport default one;', undefined],
  ['an expression', 'export default 1 + 1;', /Unsupported top-level statement/],
  ['an arrow', 'export default (): number => 2;', /Unsupported top-level statement/],
  ['a call', typed('one', 2) + 'export default one();', /Unsupported top-level statement/],
  ['a global', 'export default Math;', /Unsupported top-level statement/],
  ['a function without a name', 'export default function (): number { return 2; }', /Expected a named/],
])('a default export of %s', async (_, code, message) => {
  const main = (body: string) =>
    `import g from './a.js';\n/** @ensures result === 2 */\nexport function f(): number { return ${body}; }`;
  const called = await check({ 'main.ts': main('g()'), 'a.ts': code });
  expect(called.verified).not.toContain('f');
  expect(called.messages).not.toEqual([]);
  const { messages } = await check({ 'main.ts': main('2'), 'a.ts': code });
  if (message) expect(messages.join('\n')).toMatch(message);
  else expect(messages).toEqual([]);
});

test.each([
  ['passed as a value', 'g(m)', 'can only be used to name its exports'],
  ['aliased', '(() => 1)(); const n = m; return n.two()', 'can only be used to name its exports'],
  ['indexed', "m['two']()", 'can only be used to name its exports'],
  ['read without a call', 'm.two === m.two ? 2 : 1', ''],
  ['called through a type', 't.two()', 'Expected bigint, number', 't: typeof m'],
  ['written', '2; m.two = m.one', 'TS2540'],
  ['written through a cast', '2; (m as any).two = m.one', 'can only be used to name its exports'],
  ['hidden by a parameter', 'h({ two: () => 1 })', ''],
])('a namespace that is %s', async (_, code, message, parameter = '') => {
  const main = `import * as m from './lib.js';
function g(x: object): number { return 2; }
function h(m: { two(): number }): number { return m.two(); }
/** @ensures result === 2 */
export function f(${parameter}): number { return ${code}; }`;
  const report = await check({ 'main.ts': main, 'lib.ts': typed('one', 1) + typed('two', 2) });
  expect(report.verified).not.toContain('f');
  expect(report.verified).not.toContain('h');
  expect(report.messages.join('\n')).toContain(message);
});

test('a relative import runs its module, so the module is checked even if nothing uses it', async () => {
  const patch = 'export const x = 1;\nMath.min = () => 7;';
  const main = (statement: string) =>
    `${statement}\n${typed('f', 2)}/** @ensures result <= 2 */\nexport function low(): number { return Math.min(2, 3); }\n`;
  for (const statement of [
    "import { x } from './patch.js';",
    "import * as p from './patch.js';",
    "export { x } from './patch.js';",
    "export * from './patch.js';",
    "export * as p from './patch.js';",
    "export * from './a.js';",
  ]) {
    const report = await check({
      'main.ts': main(statement),
      'patch.ts': patch,
      'a.ts': "export * from './patch.js';",
    });
    expect(report, statement).toMatchObject({ verified: ['f'] });
    expect(report.messages.join('\n')).toContain('Unsupported top-level statement');
    expect(report.messages.join('\n')).toContain('Math may be replaced by code that is not checked, at patch.ts:2');
  }
  const run = (code: string) => check({ 'main.ts': main("import './patch.js';"), 'patch.ts': code });
  expect(await run('export const x = 1;')).toMatchObject({ verified: ['f', 'low'], messages: [] });
  const bare = await run(patch);
  expect(bare.verified).toEqual(['f']);
  expect(bare.messages.join('\n')).toContain('Math may be replaced by code that is not checked, at patch.ts:2');
});

test('a constant that depends on a replaced built-in is found in a shorthand property too', async () => {
  const main = (argument: string) => `export { y } from './patch.js';
const x = Math.max(1, 2) === 2;
/** @ensures result === p.x */
function same(p: { x: boolean }): boolean { return p.x; }
/** @ensures result */
export function f(): boolean { return same(${argument}); }`;
  const report = (argument: string, patch: string) =>
    check({ 'main.ts': main(argument), 'patch.ts': `export const y = 1;\n${patch}` });
  for (const argument of ['{ x }', '{ x: x }']) {
    const { verified, messages } = await report(argument, 'Math.max = () => 0;');
    expect(verified, argument).toEqual(['same']);
    expect(messages.join('\n')).toContain('x may be replaced by code that is not checked, at patch.ts:2');
    expect(await report(argument, '')).toMatchObject({ verified: ['f', 'same'], messages: [] });
  }
});

test('a re-export of a package obeys the rules for its declarations', async () => {
  const main = "import { one } from './a.js';\n" + typed('f', 2).replace('return 2', 'return one()');
  const files = { 'main.ts': main, 'a.ts': "export * from 'lib';", 'types/lib.d.ts': declared('one', 2) };
  const paths = { compilerOptions: { paths: { lib: [join(root, String(count + 1), 'types/lib.d.ts')] } } };
  expect((await check(files, paths)).messages.join()).toContain('paths and baseUrl cannot name a declaration file');
  const source = {
    'node_modules/lib/package.json': '{"types":"./index.ts"}',
    'node_modules/lib/index.ts': typed('one', 2),
  };
  expect((await check({ ...files, ...source })).messages.join()).toContain('it resolves to source code');
});

test('a value of a package that has the type of a module is no namespace', async () => {
  const main = "import { box } from 'acme';\n" + typed('f', 2).replace('return 2', 'return box.two()');
  const index = "export declare const box: typeof import('./more.js');";
  const report = await check({
    'main.ts': main,
    ...acme,
    'acme/index.d.ts': index,
    'acme/more.d.ts': declared('two', 2),
  });
  expect(report.verified).toEqual([]);
  expect(report.messages.join()).toContain('Cannot use box from');
});

test('a record cannot have a field whose type comes from unchecked source code', async () => {
  const main = `import type { R } from 'lib';
interface Q { readonly r: R }
/** @ensures result === q.r.a */
export function f(q: Q): bigint { return q.r.a; }`;
  const record = 'export interface R { readonly a: bigint }';
  const files = (types: string) => ({
    'main.ts': main,
    'node_modules/lib/package.json': JSON.stringify({ types }),
    ['node_modules/lib/' + types]: record,
  });
  expect(await check(files('index.d.ts'))).toMatchObject({ verified: ['f'], messages: [] });
  expect((await check(files('index.ts'))).messages.join()).toContain('it resolves to source code');
});

test('re-exports obey the path rules of imports', async () => {
  const main = (path: string) => ({ 'main.ts': `export * from '${path}';\n${typed('f', 2)}`, 'a.ts': typed('one', 1) });
  expect((await check(main('./a.js'))).messages).toEqual([]);
  expect((await check({ ...main('./a.js'), 'a.js': 'export const one = 1;' })).messages.join()).toContain(
    'Ambiguous relative import',
  );
  const aliased = { compilerOptions: { paths: { lib: [join(root, String(count + 1), 'a.ts')] } } };
  const rival = await check({ ...main('lib'), 'node_modules/lib/index.js': '' }, aliased);
  expect(rival.messages.join()).toContain('Ambiguous import');
});

test('names of @verifyscript/core cannot arrive through another file', async () => {
  const run = async (files: Files) => (await check(files)).messages.join('\n');
  const direct = "import type { int } from '@verifyscript/core';\nexport type { int };";
  // Read as a plain number, `int` would lose its obligation.
  const half = (from: string) => `import type { int } from '${from}';\nexport function f(): int { return 0.5; }`;
  expect(await run({ 'main.ts': half('./a.js'), 'a.ts': direct })).toContain('Use a numeric annotation directly');
  const self = "import type { int as own } from './main.js';\n" + direct + '\nexport function f(): own { return 0.5; }';
  expect(await run({ 'main.ts': self })).toContain('Use a numeric annotation directly');
  const marker =
    "import { requires } from './a.js';\nexport function f(x: number): number { requires(x > 0); return x; }";
  const helper = "import { requires } from '@verifyscript/core';\nexport { requires };";
  expect(await run({ 'main.ts': marker, 'a.ts': helper })).toContain('Import the names of @verifyscript/core directly');
  for (const code of [
    "export * from '@verifyscript/core';",
    "export { ensures } from '@verifyscript/core';",
    "import core from '@verifyscript/core';",
  ])
    expect(await run({ 'main.ts': code + '\n' + typed('f', 2) })).toMatch(/Only named value imports|TS1192/);
  const types = {
    'node_modules/units/package.json': '{"name":"units","types":"./index.d.ts"}',
    'node_modules/units/index.d.ts': "export type { int } from '@verifyscript/core';",
  };
  const js = (type: string) =>
    `import * as t from 'units';\n/** @returns {${type}} */\nexport function f() { return 0.5; }`;
  for (const type of ['t.int', "import('units').int"])
    expect(await run({ 'main.js': js(type), ...types })).toContain('Use a numeric annotation directly');
  expect(await run({ 'main.js': js('number'), ...types })).toBe('');
});

test.each([
  ['a default import', (name: string) => `import ${name} from './a.js';`],
  ['a namespace', (name: string) => `import * as ${name} from './a.js';`],
])('%s cannot have a name that contracts read as their own', async (_, statement) => {
  const helper = 'export default function f() { return 5; }\nexport const MAX_VALUE = 5;';
  const run = async (name: string, contract: string, options: Options = {}) => {
    const code = `${statement(name)}\n/** @param {number} x\n * @returns {number}\n${contract} */\nexport function g(x) { return x; }`;
    const { verified, messages } = await check({ 'main.js': code, 'a.js': helper }, options);
    expect(verified).not.toContain('g');
    return messages.join('\n');
  };
  const limit = ' * @requires x <= Int32.MAX_VALUE\n * @ensures result <= 2147483647';
  const implies = ' * @requires implies(true, x === 1)\n * @ensures result === 1';
  for (const isolated of [false, true]) {
    expect(await run('Int32', limit, { isolated })).toContain('would be confused with');
    expect(await run('implies', implies, { isolated })).toContain('Contracts cannot call implies');
  }
  const range = ' * @requires uintRange(x, 1000)\n * @ensures result <= 1000';
  expect(await run('uintRange', range, { isolated: true })).toContain('Contracts cannot call uintRange');
});

test('.vts files import by name', async () => {
  const main = (statement: string) => `${statement}\nfunction f(): bigint { return 1n; }`;
  for (const statement of ["import * as m from 'acme';", "import m from 'acme';"])
    expect((await check({ 'main.vts': main(statement), ...acme })).messages.join()).toContain(
      'Only named value imports',
    );
  for (const statement of ["export * from 'acme';", 'export { f };', 'export default f;'])
    expect((await check({ 'main.vts': main(statement), ...acme })).messages.join()).toMatch(/Unsupported|Expected/);
});

test('.vts files import only proof functions from each other', async () => {
  const main = "import { g } from './g.vts';\nfunction f(): bigint { return 1n; }";
  const run = async (g: string) => (await check({ 'main.vts': main, 'g.vts': g })).messages.join();
  expect(await run('export spec function g(): bigint { return 1n; }')).toBe('');
  expect(await run('export function g(): bigint { return 1n; }')).toContain('Native imports require');
});

test('watch follows re-exports, default and namespace imports', async () => {
  const dir = project({
    'main.ts': `import * as m from './a.js';\nimport g from './sub/b';\n/** @ensures result === 4 */\nexport function f(): number { return m.two() + g(); }`,
    'a.ts': "export * from './lib.js';",
    'sub/b.ts': "export { two as default } from '.';",
    'sub/index.ts': "export { two } from '../lib';",
    'lib.ts': typed('two', 2),
  });
  const exitCode = process.exitCode;
  const stop = new AbortController();
  using log = vi.spyOn(console, 'log').mockImplementation(() => {});
  using _error = vi.spyOn(console, 'error').mockImplementation(() => {});
  const printed = (line: string) =>
    vi.waitFor(() => expect(log.mock.calls.map(([text]) => text)).toContain(line), 20000);
  const done = expect(watch(() => loadProject([join(dir, 'main.ts')]), {}, [], stop.signal)).rejects.toThrow('aborted');
  try {
    await printed('2 verified, 0 diagnostics');
    writeFileSync(join(dir, 'lib.ts'), typed('two', 3));
    await printed('1 verified, 1 diagnostics');
    writeFileSync(join(dir, 'lib.ts'), typed('two', 3) + typed('three', 2));
    writeFileSync(join(dir, 'a.ts'), "export { three as two } from './lib.js';");
    writeFileSync(join(dir, 'sub/index.ts'), "export { three as two } from '../lib';");
    await printed('3 verified, 0 diagnostics');
    writeFileSync(join(dir, 'sub/index.ts'), "export { two } from '../lib';");
    await printed('2 verified, 1 diagnostics');
  } finally {
    stop.abort();
    await done;
    process.exitCode = exitCode;
  }
}, 60000);
