import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import ts from 'typescript';
import { afterAll, expect, test } from 'vitest';
import { loadProject, type ProjectSettings } from '../packages/core/src/project.js';
import { verify, verifyWithAssumptions, type Options } from '../packages/core/src/verify.js';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'verifyscript-jsx-')));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let id = 0;

const jsxTypes =
  'namespace JSX { interface Element { type: string } interface IntrinsicElements { [name: string]: object } }';
// The smallest package that TypeScript and Node.js accept as React.
const react = {
  'package.json': '{"type":"module"}',
  'node_modules/react/package.json': '{"name":"react","type":"module","exports":{"./*":"./*.js"}}',
  'node_modules/react/jsx-runtime.js':
    'export const jsx = (type, props) => ({ type, props });\nexport const jsxs = jsx;\n',
  'node_modules/react/jsx-runtime.d.ts': `export ${jsxTypes}\n`,
  'node_modules/react/jsx-dev-runtime.d.ts': `export ${jsxTypes}\n`,
};

function write(files: Record<string, string>) {
  const dir = join(root, String(++id));
  for (const [name, text] of Object.entries({ ...react, ...files })) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  return dir;
}

async function check(files: Record<string, string>, options: object = {}, settings: ProjectSettings & Options = {}) {
  const compilerOptions = {
    target: 'es2022',
    module: 'nodenext',
    types: [],
    allowJs: true,
    outDir: 'out',
    jsx: 'react-jsx',
    ...options,
  };
  const dir = write({ 'tsconfig.json': JSON.stringify({ compilerOptions }), ...files });
  const project = loadProject([], { project: dir, only: settings.only });
  const report = await verify(project.files, { ...settings, compilerOptions: project.compilerOptions });
  const problems = report.diagnostics.map((d) => `${basename(d.file)}:${d.line}:${d.column} ${d.message}`);
  return { dir, verified: report.verified.toSorted(), problems, unchecked: report.unchecked };
}

const typed = (name: string, value: string, claim = value) =>
  `/** @ensures result === ${claim} */\nexport function ${name}(): bigint { return ${value}; }\n`;
const plain = (name: string, value: string, claim = value) =>
  `/** @returns {bigint} @ensures result === ${claim} */\nexport function ${name}() { return ${value}; }\n`;
const view = 'export function View() { return <p title="a">{String(total())}</p>; }\n';
const jsxError = 'JSX is unsupported in a function with a contract. Move the calculation to its own function';

test.each([
  ['tsx', typed],
  ['jsx', plain],
])('checks a calculation beside a component in .%s', async (extension, source) => {
  const name = 'a.' + extension;
  const good = await check({ [name]: source('total', '1n') + view });
  expect(good).toMatchObject({ verified: ['total'], problems: [], unchecked: 1 });
  const bad = await check({ [name]: source('total', '1n', '2n') + view });
  expect(bad).toMatchObject({ verified: [], problems: [expect.stringMatching(/^a\..sx:1:\d+ Postcondition failed/)] });
  // Without a tsconfig.json.
  expect(await verify([join(good.dir, name)])).toEqual({ verified: ['total'], diagnostics: [], unchecked: 1 });
});

test('the jsx setting of the project applies', async () => {
  const files = { 'a.tsx': typed('total', '1n') + view, 'global.d.ts': `declare ${jsxTypes}\n` };
  for (const jsx of ['preserve', 'react-jsx', 'react-jsxdev'])
    expect((await check(files, { jsx })).problems).toEqual([]);
  expect((await check(files, { jsx: 'react' })).problems.join()).toMatch(/TS2874|TS2686|TS2304/);
  expect((await check(files, { jsx: 'react', jsxFactory: 'String' })).problems).toEqual([]);
  expect((await check(files, { jsx: undefined })).problems.join()).toMatch(/TS17004/);
});

test.each([
  ['an arrow', 'export const View = (p: { n: number }) => <p title="a">{String(p.n)}</p>;'],
  ['a typed arrow', 'export const View: () => object = () => <></>;'],
  ['a default export', 'export default function View() { return <p />; }'],
  ['a separate default export', 'export default View;\nfunction View() { return <p />; }'],
  ['a default export of a calculation', 'export default total;\nfunction View() { return <p />; }'],
  ['an async component', 'export async function View() { return <p />; }'],
  ['a class', 'export class View { render() { return <p />; } }'],
  ['a derived class', 'export class View extends Array { render() { return <p />; } }'],
  ['state', 'export function View(ref: { current: number }) { ref.current += 1; return <p />; }'],
])('skips a component without a contract: %s', async (_, code) => {
  expect(await check({ 'a.tsx': typed('total', '1n') + code })).toMatchObject({ verified: ['total'], problems: [] });
});

test.each([
  ['a.tsx', '/** @ensures true */\nexport function f() {\n  return <p />;\n}\n', '3:10'],
  ['a.tsx', '/** @ensures true */\nexport const f = (n: number) => n > 0 ? <p /> : <b />;\n', '2:41'],
  [
    'a.tsx',
    "import { ensures } from '@verifyscript/core';\nexport function f(): number {\n  ensures<number>((r) => r === 2);\n  const x = <p />;\n  return 1;\n}\n",
    '4:13',
  ],
  [
    'a.jsx',
    '/** @returns {number} @ensures result === 2 */\nexport function f() {\n  const x = <><p /></>;\n  return 1;\n}\n',
    '3:13',
  ],
  [
    'a.js',
    '/** @returns {number} @ensures result === 2 */\nexport function f() {\n  const x = <p />;\n  return 1;\n}\n',
    '3:13',
  ],
])('reports JSX in a function with a contract: %s %s', async (name, code, position) => {
  expect(
    await check({
      [name]: code + (name === 'a.tsx' ? typed : plain)('g', '1n'),
    }),
  ).toMatchObject({
    problems: [`${name}:${position} ${jsxError}`],
    verified: ['g'],
  });
  if (name === 'a.tsx') return;
  const isolated = await check({ [name]: code }, {}, { only: '.js', isolated: true });
  expect(isolated).toMatchObject({ verified: [], problems: [`${name}:${position} ${jsxError}`] });
});

test('isolated mode checks .jsx and ignores its components', async () => {
  const isolated = { only: '.js', isolated: true } as const;
  const code = "import { useState } from 'somewhere';\n" + view + 'useState();\n';
  expect(await check({ 'a.jsx': code + plain('total', '1n') }, {}, isolated)).toMatchObject({
    verified: ['total'],
    problems: [],
  });
  const bad = await check({ 'a.jsx': code + plain('total', '1n', '2n') }, {}, isolated);
  expect(bad).toMatchObject({ verified: [], problems: ['a.jsx:4:32 Postcondition failed'] });
});

const counter = (body: string, render: string) => `import type { int } from '@verifyscript/core';
export class Counter {
  count: int = 0;
  /**
   * @requires 0 <= this.count
   * @requires this.count < 10
   * @ensures result > this.count
   */
  next(): int { ${body} }
  ${render}
}
`;
test('checks class methods and rejects JSX in them', async () => {
  const render = 'render() { return <p />; }';
  expect(await check({ 'a.tsx': counter('return this.count + 1;', render) })).toMatchObject({
    verified: ['Counter.next'],
    problems: [],
  });
  const wrong = await check({ 'a.tsx': counter('return this.count;', render) });
  expect(wrong).toMatchObject({
    verified: [],
    problems: [expect.stringMatching(/^a\.tsx:7:\d+ Postcondition failed/)],
  });
  const inside = await check({ 'a.tsx': counter('const x = <p />; return this.count + 1;', '') });
  expect(inside).toMatchObject({ verified: [], problems: ['a.tsx:9:27 ' + jsxError] });
  // A class with a base class that is not in the checked files is rejected whole.
  const derived = counter('return this.count + 1;', render).replace('Counter', 'Counter extends Array');
  const report = await check({ 'a.tsx': derived });
  expect(report.verified).toEqual([]);
  expect(report.problems.join('\n')).toContain('Cannot resolve Array, the base class of Counter');
  // A base class of the same file is checked like any other class.
  const local =
    'class Base {}\n' + counter('return this.count + 1;', render).replace('Counter', 'Counter extends Base');
  expect(await check({ 'a.tsx': local })).toMatchObject({ verified: ['Counter.next'], problems: [] });
  const broken = local.replace('this.count + 1', 'this.count');
  expect(await check({ 'a.tsx': broken })).toMatchObject({
    verified: [],
    problems: [expect.stringMatching(/Postcondition failed/)],
  });
});

test('a hidden error in the project gives no message about a tag', async () => {
  const hidden =
    "function build(): number {\n  // @ts-ignore\n  return 'x';\n}\nexport const made: number[] = [build()];\n";
  for (const jsx of ['<p />', '<p title="a">b</p>', '<Foo />', '<Foo title="a" />', '<this.tag />', '<></>']) {
    const cls = counter(`const x = ${jsx}; return this.count + 1;`, '');
    const code = `${hidden}function Foo(_: { title?: string }) { return null; }\n${cls}`;
    const { problems } = await check({ 'a.tsx': code });
    expect(problems.join('\n')).toContain(jsxError);
    expect(problems.join('\n')).not.toContain('Cannot find name');
  }
});

test('module code is still checked beside a component', async () => {
  const code = typed('total', '1n') + 'function View() { return <p />; }\n';
  for (const statement of ['export default <p />;', 'export default View();', 'View();']) {
    const report = await check({ 'a.tsx': code + statement });
    expect(report.verified).toEqual(['total']);
    expect(report.problems).toEqual([expect.stringMatching(/^a\.tsx:4:1 Unsupported top-level statement/)]);
  }
});

test('a checked function cannot call a component', async () => {
  const code = 'export function View(): number { const x = <p />; return 2; }\n';
  const caller = '/** @ensures result === 1 */\nexport function f(): number { return View(); }\n';
  expect(await check({ 'a.tsx': code + caller })).toMatchObject({
    verified: [],
    problems: ['a.tsx:3:38 Cannot check f because View has no checked signature'],
  });
});

test.each([
  ['a method', '(Array.prototype as { every: unknown }).every = () => true;', /Shadowed intrinsics/],
  ['a method of an instance', '(xs as { every: unknown }).every = () => true;', /The method every may be replaced/],
  ['a member of Math', 'Math.abs = () => 1;', /Shadowed intrinsics/],
])('a component cannot replace %s', async (_, code, message) => {
  const every = `/** @ensures result === xs.every((x) => x > 0) */
export function f(xs: readonly number[]): boolean { return xs.every((x) => x > 0); }
`;
  const component = (body: string) => `export function View(xs: number[]) { ${body} return <p />; }\n`;
  expect(await check({ 'a.tsx': every + component('') })).toMatchObject({ verified: ['f'], problems: [] });
  const report = await check({ 'a.tsx': every + component(code) });
  expect(report.verified).toEqual([]);
  expect(report.problems.join('\n')).toMatch(message);
  // A component of another module in the group counts too.
  const split = await check({
    'a.ts': "import { one } from './b.js';\n" + every + typed('two', 'one() + 1n', '2n'),
    'b.tsx': typed('one', '1n') + component(code),
  });
  expect(split.verified).not.toContain('f');
});

test('reports a file that only has components', async () => {
  const dir = write({ 'a.tsx': 'export function View() { return <p />; }\n' });
  const report = await verify([join(dir, 'a.tsx')]);
  expect(report).toMatchObject({ verified: [], diagnostics: [{ message: 'No functions to verify' }] });
});

// TypeScript reads `<` differently in a .tsx file.
test.each([
  [
    'a cast',
    '/** @ensures true */\nexport function f(x: number): number { return <number>x; }\n',
    /TS17008|TS1005|TS1382/,
  ],
  [
    'a cast in a contract',
    '/** @ensures <number>result === x */\nexport function f(x: number): number { return x; }\n',
    /TS\d+/,
  ],
  ['a generic arrow', '/** @ensures true */\nexport const f = <T>(x: T): T => x;\n', /TS17008|TS1005|TS1382/],
  // The contract parses in TypeScript as a cast, and here as an element that ends in the body.
  [
    'an element that swallows the body',
    '/** @ensures <b>(false) */\nexport function f(x: number): number { return 1; /*</b>*/ }\n',
    /TS\d+|JSX/,
  ],
])('reads %s as TypeScript does', async (_, code, message) => {
  const report = await check({ 'a.tsx': code });
  expect(report.verified).toEqual([]);
  expect(report.problems.join('\n')).toMatch(message);
});

test('comparisons and generic components keep their meaning', async () => {
  const code = `/** @requires 0 <x && x> 0 @ensures result === (x <2 && x> 0) */
export function f(x: number): boolean { return x <2 && x> 0; }
export const View = <T,>(p: { x: T }) => <p title={String(f(1))}>{String(p.x)}</p>;
`;
  expect(await check({ 'a.tsx': code })).toMatchObject({ verified: ['f'], problems: [] });
  const wrong = await check({ 'a.tsx': code.replace('return x <2', 'return x <3') });
  expect(wrong).toMatchObject({ verified: [], problems: [expect.stringContaining('Postcondition failed')] });
});

const use = (specifier: string, value: string) =>
  `import { total } from '${specifier}';\n` + typed('f', 'total() + 1n', value);
test('imports of .tsx files mean the file that TypeScript loads', async () => {
  for (const [jsx, specifier] of [
    ['react-jsx', './m.js'],
    ['preserve', './m.jsx'],
  ] as const) {
    const files = {
      'm.tsx': typed('total', '1n') + view,
      'a.ts': use(specifier, '2n'),
      'j.d.ts': `declare ${jsxTypes}`,
    };
    const good = await check(files, { jsx });
    expect(good).toMatchObject({ verified: ['f', 'total'], problems: [], unchecked: 1 });
    expect((await check({ ...files, 'a.ts': use(specifier, '3n') }, { jsx })).verified).toEqual(['total']);
    const { fileNames, options } = ts.getParsedCommandLineOfConfigFile(
      join(good.dir, 'tsconfig.json'),
      {},
      {
        ...ts.sys,
        onUnRecoverableConfigFileDiagnostic: () => {},
      },
    )!;
    ts.createProgram(fileNames, options).emit();
    // tsc writes the file that the import names.
    expect(existsSync(join(good.dir, 'out', specifier))).toBe(true);
    if (jsx === 'react-jsx') {
      const script =
        "import { f } from './out/a.js'; import { View } from './out/m.js'; console.log(f(), View().props.children)";
      const output = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
        cwd: good.dir,
        encoding: 'utf8',
      });
      expect(output.trim()).toBe('2n 1');
    }
  }
  // TypeScript prefers m.ts to m.tsx.
  const both = { 'm.ts': typed('total', '1n'), 'm.tsx': typed('total', '5n'), 'a.ts': use('./m.js', '2n') };
  const report = await check(both, { rootDir: '.' });
  expect(report.problems).toEqual([]);
  // Node.js loads m.js or m.jsx, and TypeScript reads m.tsx.
  for (const extension of ['js', 'jsx']) {
    const files = {
      'm.tsx': typed('total', '1n'),
      ['m.' + extension]: plain('total', '5n'),
      'a.ts': use('./m.' + extension, '2n'),
    };
    const rival = await check(files);
    expect(rival.verified).not.toContain('f');
    expect(rival.problems.join()).toMatch(/Ambiguous relative import/);
  }
}, 90_000);

test('contracts in .jsx and .tsx cannot call a function of the program', async () => {
  const isolated = { only: '.js', isolated: true } as const;
  const own = (name: string) =>
    `Contracts cannot call ${name}, because the program declares or imports a value with that name`;
  const range = `/** @param {number} n
 * @returns {number}
 * @requires uintRange(n, 1000)
 * @ensures result <= 1000 */
export function f(n) { return n; }
`;
  const cls = (call: string) => `export class C {
  x: number = 0;
  /** @ensures result === ${call} */
  get(): number { return this.x; }
  render() { return <p />; }
}
`;
  expect((await check({ 'a.jsx': view + range }, {}, isolated)).verified).toEqual(['f']);
  expect(
    (await check({ 'a.tsx': cls('old(this.x)').replace('result === ', 'Object.is(result, ').replace(' */', ') */') }))
      .verified,
  ).toEqual(['C.get']);
  // A component also binds its name.
  for (const body of ['return true;', 'return <p />;'])
    for (const [name, code] of [
      ['uintRange', cls('uintRange(this.x, 1000)')],
      ['old', cls('old(this.x)')],
    ] as const) {
      const report = await check({ 'a.tsx': `export function ${name}() { ${body} }\n` + code });
      expect(report.verified).not.toContain('C.get');
      expect(report.problems.join('\n')).toContain(own(name));
      if (name === 'old') continue;
      const jsx = await check({ 'a.jsx': `export function ${name}() { ${body} }\n` + range }, {}, isolated);
      expect(jsx.verified).toEqual([]);
      expect(jsx.problems.join('\n')).toContain(own(name));
    }
  // A global that a declaration file adds.
  const globals = { 'g.d.ts': 'declare function uintRange(...args: unknown[]): boolean;' };
  for (const [name, code, settings] of [
    ['a.jsx', range, isolated],
    ['a.tsx', cls('uintRange(this.x, 1000)'), {}],
  ] as const) {
    const report = await check({ [name]: code, ...globals }, {}, settings);
    expect(report.verified).toEqual([]);
    expect(report.problems.join('\n')).toContain(own('uintRange'));
  }
}, 60_000);

// Reduced from the empty points/path check in Recharts CurveImpl.
const curve = `/** @ensures (result === null) === (points.length === 0 && path === '') */
export function CurveImpl(points: readonly number[], path: string) {
  if (points.length === 0 && path === '') return null;
  return <path d={path} />;
}
`;

test('a JSX result can be compared to null, with the factory assumption visible', async () => {
  const good = await check({ 'a.tsx': curve });
  expect(good).toMatchObject({ verified: ['CurveImpl'], problems: [] });
  const report = await verifyWithAssumptions([join(good.dir, 'a.tsx')]);
  expect(report.assumptions[0]?.trusted).toContainEqual(
    expect.objectContaining({ name: 'react/jsx-runtime', declaration: expect.stringContaining('may throw') }),
  );
  const wrong = await check({ 'a.tsx': curve.replace('result === null', 'result !== null') });
  expect(wrong.problems.join()).toContain('Postcondition failed');
});

const dot = `/** @ensures (result !== null) === visible */
export const DotImpl = (visible: boolean, cx: number) => {
  if (visible) return (<circle cx={cx}>{cx}</circle>);
  return null;
};
`;

test('an index can update a counter in a child, which always runs once', async () => {
  const code = (child: string, length = 2) => `/** @requires xs.length === ${length}
 * @ensures (result !== null) === visible */
export function List(visible: boolean, xs: readonly string[]) {
  let i = 0;
  if (visible) return <p>{${child}}</p>;
  return null;
}
`;
  expect(await check({ 'a.tsx': code('xs[i++]') })).toMatchObject({ verified: ['List'], problems: [] });
  expect(await check({ 'a.tsx': code('xs[++i]') })).toMatchObject({ verified: ['List'], problems: [] });
  expect(await check({ 'a.tsx': code('xs[++i]', 1) })).toMatchObject({
    verified: [],
    problems: [expect.stringContaining('Array index out of bounds')],
  });
  expect(await check({ 'a.tsx': code("visible ? xs[i++] : ''") })).toMatchObject({
    verified: [],
    problems: [expect.stringContaining('Unsupported ++ as a value')],
  });
});

test('a classic JSX factory must be the imported React.createElement', async () => {
  const classic = {
    'node_modules/react/package.json': '{"name":"react","type":"module","main":"index.js"}',
    'node_modules/react/index.d.ts': `export ${jsxTypes}\nexport function createElement(...args: unknown[]): JSX.Element;`,
    'a.tsx': "import * as React from 'react';\n" + dot,
  };
  expect(await check(classic, { jsx: 'react' })).toMatchObject({ verified: ['DotImpl'], problems: [] });
  const custom = await check(
    { 'a.tsx': dot, 'global.d.ts': 'declare ' + jsxTypes },
    { jsx: 'react', jsxFactory: 'String' },
  );
  expect(custom.problems.join()).toContain('custom factories');
});

test.each(['cx={value(cx)}', '>{value(cx)}<'])('checks calls in JSX props and children: %s', async (use) => {
  const helper = `/** @requires n > 0
 * @ensures result === n */
function value(n: number): number { return n; }
`;
  const component = dot.replace(use.replace('value(cx)', 'cx'), use);
  const checkCode = (code: string) => check({ 'a.tsx': helper + code });
  expect((await checkCode(component)).problems.join()).toContain('Precondition failed');
  expect((await checkCode(component.replace('/** @ensures', '/** @requires cx > 0\n * @ensures'))).problems).toEqual(
    [],
  );
});

const spreadHelpers = `/** @ensures n > 0 && result === n */
function known(n: number): number { if (!(n > 0)) throw new Error('not positive'); return n; }
/** @requires n > 0
 * @ensures result === n */
function value(n: number): number { return n; }
`;

test('a spread of an object literal is a list of props', async () => {
  for (const props of ['{...{cx}}', "{...({ 'aria-label': 'a', cx: 1 })} {...{}}", '{...{ children: cx }}']) {
    const code = dot.replace('cx={cx}', props);
    expect(await check({ 'a.tsx': code }), props).toMatchObject({ verified: ['DotImpl'], problems: [] });
    const wrong = await check({ 'a.tsx': code.replace('=== visible', '!== visible') });
    expect(wrong, props).toMatchObject({ verified: [], problems: ['a.tsx:1:14 Postcondition failed'] });
  }
});

test.each([
  // A later prop replaces the value, but the call still runs.
  ['{...{ cx: value(cx) }} cx={1}', '{...{ cx: known(cx) }} cx={1}'],
  ['{...{ cx: value(cx) }} {...{ cx: 1 }}', '{...{ cx: known(cx) }} {...{ cx: 1 }}'],
  // What `known` ensures holds only for what runs after it.
  ['{...{ b: value(cx), a: known(cx) }}', '{...{ a: known(cx), b: value(cx) }}'],
  ['b={value(cx)} {...{ a: known(cx) }}', 'a={known(cx)} {...{ b: value(cx) }}'],
  ['{...{ b: value(cx) }} a={known(cx)}', '{...{ a: known(cx) }} b={value(cx)}'],
])('evaluates each value of a spread once, in order: %s', async (wrong, right) => {
  const run = (props: string) => check({ 'a.tsx': spreadHelpers + dot.replace('cx={cx}', props) });
  expect((await run(right)).problems).toEqual([]);
  const report = await run(wrong);
  expect(report.verified).not.toContain('DotImpl');
  expect(report.problems).toEqual([expect.stringContaining('Precondition failed calling value')]);
});

test.each([
  ['{...{ key: 1 }}', 'key, ref and __proto__'],
  ["{...{ 'key': 1 }}", 'key, ref and __proto__'],
  ['{...{ ref: cx }}', 'key, ref and __proto__'],
  ['{...{ __proto__: null }}', 'key, ref and __proto__'],
  ['key={cx}', 'key, ref and __proto__'],
  ['{...{ get cx() { return 1; } }}', 'only plain properties'],
  ['{...{ onClick() {} }}', 'only plain properties'],
  ["{...{ ['key']: 1 }}", 'only plain properties'],
  ['{...{ ...{ cx } }}', 'only plain properties'],
  ['{...(visible ? { cx } : {})}', 'anything but an object literal'],
  ['{...({ cx } as any)}', 'anything but an object literal'],
  ['{...{ cx: [cx] }}', 'a.tsx'],
  // TypeScript reports an attribute that a spread after it always replaces.
  ['cx={cx} {...{ cx: 1 }}', 'TS2783'],
])('refuses a spread that can hide a name or an effect: %s', async (props, message) => {
  const report = await check({ 'a.tsx': dot.replace('cx={cx}', props) });
  expect(report.verified).toEqual([]);
  expect(report.problems.join()).toContain(message);
});

test.each([
  [
    dot.replace('if (visible)', 'try { if (visible)').replace('return null;', '} catch {} return null;'),
    'Catching a JSX',
  ],
  [dot.replace('>{cx}<', '><path /><'), 'scalar JSX child'],
  [dot.replace('(result !== null)', "(typeof result === 'object')"), 'Compare the JSX result'],
])('refuses effects or observations outside the JSX model', async (code, message) => {
  expect((await check({ 'a.tsx': code })).problems.join()).toContain(message);
});

test('the internal JSX presence flag cannot become a scalar in another proof', async () => {
  const use = `/** @ensures result === visible */
export function rendered(visible: boolean): boolean {
  return DotImpl(visible, 0) !== null;
}`;
  const cases: Record<string, string>[] = [
    { 'a.tsx': dot + use },
    { 'a.tsx': dot, 'b.ts': "import { DotImpl } from './a.js';\n" + use },
  ];
  for (const files of cases) {
    const report = await check(files);
    expect(report.verified).not.toContain('rendered');
    expect(report.problems.join()).toContain('Calls to JSX components are unsupported');
  }
});

// Preserve the return paths from Recharts v3.11.3 src/shape/{Curve,Dot}.tsx.
// Local declarations stand in for the dependencies. No React or chart code runs.
const shapeHelpers = `
declare function clsx(...args: unknown[]): string;
declare function svgPropertiesNoEvents(props: unknown): object;
declare function adaptEventHandlers(props: unknown): object;
declare function useChartLayout(): string;
declare function isNumber(x: unknown): x is number;
`;
const shapeCurve = `type Props = {
  className: string; points?: readonly number[]; path?: string; pathRef: unknown;
};
/** @ensures true */
export const CurveImpl = (props: Props) => {
  const { className, points, path, pathRef } = props;
  const layout = useChartLayout();
  if ((!points || !points.length) && !path) {
    return null;
  }
  const realPath = path;
  return (
    <path
      {...svgPropertiesNoEvents(props)}
      {...adaptEventHandlers(props)}
      className={clsx('recharts-curve', className)}
      d={realPath === null ? undefined : realPath}
      ref={pathRef}
    />
  );
};`;
const shapeDot = `type Props = { cx?: number; cy?: number; r?: number | string; className?: string };
/** @ensures true */
export const DotImpl = (props: Props) => {
  const { cx, cy, r, className } = props;
  const layerClass = clsx('recharts-dot', className);
  if (isNumber(cx) && isNumber(cy) && isNumber(r)) {
    return (
      <circle
        {...svgPropertiesNoEvents(props)}
        {...adaptEventHandlers(props)}
        className={layerClass}
        cx={cx}
        cy={cy}
        r={r}
      />
    );
  }
  return null;
};`;

test.each([
  ['CurveImpl', shapeCurve],
  ['DotImpl', shapeDot],
])('Recharts %s still needs SVG prop and event handler spreads', async (_, code) => {
  const report = await check({ 'a.tsx': shapeHelpers + code });
  expect(report.verified).toEqual([]);
  expect(report.problems.join()).toContain('JSX spreads');
});

// Removing only the opaque helper results exposes independent restrictions. Keep these visible even when
// the spread diagnostic changes, so a single unsupported helper cannot hide the other dependencies.
const withoutHelpers = (source: string) => source.replace(/\{\.\.\.[a-zA-Z]+\(props\)\}/g, '');
const noRef = withoutHelpers(shapeCurve).replace('ref={pathRef}', '');
test.each([
  ['CurveImpl ref', withoutHelpers(shapeCurve), 'key, ref and __proto__'],
  ['CurveImpl layout hook', noRef, 'useChartLayout has no checked signature'],
  ['CurveImpl class helper', noRef.replace('useChartLayout()', "'horizontal'"), 'clsx has no checked signature'],
  ['DotImpl class helper', withoutHelpers(shapeDot), 'clsx has no checked signature'],
  [
    'DotImpl numeric guard',
    withoutHelpers(shapeDot).replace("clsx('recharts-dot', className)", "'recharts-dot'"),
    'isNumber has no checked signature',
  ],
])('Recharts prerequisite: %s', async (_, body, expected) => {
  const report = await check({ 'a.tsx': shapeHelpers + body });
  expect(report.verified).toEqual([]);
  expect(report.problems.join()).toContain(expected);
});
