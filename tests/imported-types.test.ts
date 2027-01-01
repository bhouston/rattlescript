import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/index.js';
import { expectProofPair } from './proof-pair.js';

const root = mkdtempSync(join(tmpdir(), 'verifyscript-types-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let count = 0;
type Files = Record<string, string>;
async function check(files: Files) {
  const dir = join(root, String(++count));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  const report = await verify([join(dir, Object.keys(files)[0]!)]);
  return { verified: report.verified.toSorted(), messages: report.diagnostics.map((d) => d.message) };
}

const factory = `import type { Model as Item } from './model.js';
export class Factory {
  /** @ensures target: result.name === name */
  make(name: string): Item { return { name }; }
}`;

test('a method returns a fresh object with an imported type alias (#2437)', async () => {
  await expectProofPair({
    name: 'Factory.make',
    files: { 'model.ts': 'export type Model = { name: string };' },
    source: factory,
    property: 'result.name === name',
    replacement: "result.name !== 'Ada'",
    witness: { '$result.name': '"Ada"' },
  });
});

test('a method returns a fresh object with a local type alias', async () => {
  await expectProofPair({
    name: 'Factory.make',
    source: `type Item = { name: string };
export class Factory {
  /** @ensures target: result.name === name */
  make(name: string): Item { return { name }; }
}`,
    property: 'result.name === name',
    replacement: "result.name !== 'Ada'",
    witness: { '$result.name': '"Ada"' },
  });
});

test('a method returning its argument keeps the identity of the imported object', async () => {
  const source = `import type { Model } from './model.js';
export class Factory {
  /** @ensures result === input */
  keep(input: Model): Model { return input; }
}`;
  expect(await check({ 'a.ts': source, 'model.ts': 'export type Model = { name: string };' })).toEqual({
    verified: ['Factory.keep'],
    messages: [],
  });
});

test('an optional field does not become required in an imported result', async () => {
  expect(await check({ 'a.ts': factory, 'model.ts': 'export type Model = { name?: string };' })).toEqual({
    verified: [],
    messages: ['Unsupported expression: ObjectLiteralExpression'],
  });
});

const example = `import type { Kind } from './b.js';

/** @ensures implies(kind === 'a', result) */
export function isA(kind: Kind): boolean {
  return kind === 'a';
}`;
const kind = "export type Kind = 'a' | 'b';";
test('the example of issue 385', async () => {
  expect(await check({ 'a.ts': example, 'b.ts': kind })).toEqual({ verified: ['isA'], messages: [] });
  const wrong = example.replace('result', '!result');
  expect(await check({ 'a.ts': wrong, 'b.ts': kind })).toEqual({ verified: [], messages: ['Postcondition failed'] });
});

test.each<[string, string, string, Files]>([
  ['an inline type import', "import { type Kind } from './b.js';", 'Kind', {}],
  ['a renamed import', "import type { Kind as K } from './b.js';", 'K', {}],
  ['a namespace', "import type * as m from './b.js';", 'm.Kind', {}],
  ['a default import', "import type K from './c.js';", 'K', { 'c.ts': `${kind}\nexport default Kind;` }],
  ['a re-export', "import type { Kind } from './c.js';", 'Kind', { 'c.ts': "export * from './b.js';" }],
  [
    'a renamed re-export',
    "import type { K } from './c.js';",
    'K',
    { 'c.ts': "export type { Kind as K } from './b.js';" },
  ],
  [
    'an alias of an imported alias',
    "import type { K } from './c.js';",
    'K',
    { 'c.ts': "import type { Kind } from './b.js';\nexport type K = Kind;" },
  ],
  [
    'a package',
    "import type { K } from 'acme';",
    'K',
    { 'node_modules/acme/index.d.ts': "export type K = 'a' | 'b';" },
  ],
  [
    'an alias with the name of a constant',
    "import type { A } from './c.js';",
    'A',
    { 'c.ts': "export const A = 'a';\nexport type A = typeof A | 'b';" },
  ],
])('an alias through %s', async (_, statement, type, files) => {
  const main = `${statement}
/** @ensures result === k */
export function f(k: ${type}): ${type} { const x: ${type} = k; return x; }`;
  expect(await check({ 'a.ts': main, 'b.ts': kind, ...files })).toEqual({ verified: ['f'], messages: [] });
  const wrong = main.replace('result === k', "result === 'a'");
  expect((await check({ 'a.ts': wrong, 'b.ts': kind, ...files })).messages).toEqual(['Postcondition failed']);
});

test.each([
  ['number', 'x + 0.5', 'result > 0.25', 'result > 1'],
  ['1 | 2 | 3', 'x', 'result === x', 'result === 1'],
  ['bigint', 'x + 1n', 'result === x + 1n', 'result === x'],
  ['boolean', '!x', 'result !== x', 'result'],
  [
    'string | number',
    "typeof x === 'number'",
    "result === (typeof x !== 'string')",
    "result === (typeof x === 'string')",
  ],
  ['string', "x + 'a'", 'result.length === x.length + 1', "result === 'a'"],
])('an alias of %s keeps the meaning of the type', async (type, body, right, wrong) => {
  const base = /\d/.test(type) ? 'number' : type.includes('|') ? 'boolean' : type;
  const main = (ensures: string) =>
    `import type { T } from './b.js';\n/** ${base === 'number' ? '@requires x >= 0\n * ' : ''}@ensures ${ensures} */\nexport function f(x: T): ${base} { return ${body}; }`;
  const b = { 'b.ts': `export type T = ${type};` };
  expect(await check({ 'a.ts': main(right), ...b })).toEqual({ verified: ['f'], messages: [] });
  expect(await check({ 'a.ts': main(wrong), ...b })).toEqual({ verified: [], messages: ['Postcondition failed'] });
});

// Each name has a meaning of its own to the checker. The alias must not get it.
test.each([
  ['int', 'number', '0.5'],
  ['uint8', 'number', '300'],
  ['NonNegativeInteger', 'number', '-1'],
  ['Uint8Array', 'number', '-1'],
  ['Date', 'number', '-1'],
  ['Set', 'number', '-1'],
])('an alias called %s is a plain %s', async (name, type, value) => {
  const b = `export type ${name} = ${type};`;
  const main = (ensures: string) => `import type { ${name} } from './b.js';
/** @ensures ${ensures} */
export function f(x: ${name}): boolean { return x === ${value}; }
export function g(): ${name} { return ${value}; }`;
  // The parameter can have the value, so a proof that it cannot is false.
  expect(await check({ 'a.ts': main('true'), 'b.ts': b })).toEqual({ verified: ['f', 'g'], messages: [] });
  expect(await check({ 'a.ts': main('!result'), 'b.ts': b })).toEqual({
    verified: ['g'],
    messages: ['Postcondition failed'],
  });
});

test.each<[string, string, Files]>([
  ['an alias', "import type { Count } from './b.js';", { 'b.ts': 'export type Count = int;' }],
  ['a union', "import type { Count } from './b.js';", { 'b.ts': 'export type Count = int | 0.25;' }],
  [
    'two aliases',
    "import type { Count } from './c.js';",
    { 'c.ts': "import type { N } from './b.js';\nexport type Count = N;", 'b.ts': 'export type N = int;' },
  ],
  [
    'an alias with the name of a constant',
    "import type { Count } from './b.js';",
    { 'b.ts': 'export const Count = 1;\nexport type Count = int;' },
  ],
  [
    'a member of another type',
    "import type { Pixel } from './b.js';\ntype Count = Pixel['n'];",
    { 'b.ts': 'export interface Pixel { readonly n: int }' },
  ],
])('%s cannot hide the obligation of a numeric type', async (_, statement, givenFiles) => {
  let files = givenFiles;
  files = { ...files, 'b.ts': "import type { int } from '@verifyscript/core';\n" + files['b.ts'] };
  for (const code of ['f(): Count { return 0.5; }', 'f(): number { const x: Count = 0.5; return x; }']) {
    const report = await check({ 'a.ts': `${statement}\nexport function ${code}`, ...files });
    expect(report.verified).toEqual([]);
    expect(report.messages).toContain('Use a numeric annotation directly, without aliases or unions');
  }
});

test('an imported alias can name an object type beside undefined', async () => {
  const main = `import { ensures } from '@verifyscript/core';
import type { Item, Match } from './b.js';
export function f(xs: readonly Item[]): Match { ensures((r: Match) => r === undefined || r.n > 1); return xs.find((x) => x.n > 1); }
export function g(x: Match): number { ensures((r: number) => r > 1); return x === undefined ? 2 : x.n; }`;
  const b = 'export interface Item { readonly n: number }\nexport type Match = Item | undefined;';
  expect(await check({ 'a.ts': main, 'b.ts': b })).toEqual({ verified: ['f'], messages: ['Postcondition failed'] });
});

test('an imported union with an Error permits a type test but keeps the error opaque', async () => {
  const run = (post: string, body: string) =>
    check({
      'a.ts': `import type { T } from './b.js';
 /** @ensures ${post} */
 export function f(x:T): boolean { return ${body}; }`,
      'b.ts': 'export type T = string | Error;',
    });
  const testString = "typeof x === 'string'";
  expect(await run("result === (typeof x === 'string')", testString)).toEqual({ verified: ['f'], messages: [] });
  expect(await run('result', testString)).toEqual({ verified: [], messages: ['Postcondition failed'] });
  // TypeScript also accepts a plain object with a name and a message.
  expect((await run('result', "typeof x === 'string' || x instanceof Error")).verified).toEqual([]);
  expect((await run('true', "typeof x === 'string' || x.message === ''")).verified).toEqual([]);
});

test.each([
  ['a tuple with an optional element', 'export type T = readonly [number, number?];', 'an optional or a rest element'],
  [
    'a class with an unknown base class',
    'const X: any = Object;\nexport class T extends X { x = 1; }',
    'The base class of T cannot be told',
  ],
  ['an enum', 'export enum T { A }', 'Numeric enums are unsupported'],
])('%s is rejected', async (_, declaration, message) => {
  const main = "import type { T } from './b.js';\nexport function f(x: T): number { return 1; }";
  const report = await check({ 'a.ts': main, 'b.ts': declaration });
  expect(report.verified).toEqual([]);
  expect(report.messages.join('\n')).toContain(message);
});

const resultOf = (type: string) => `
/** @ensures result === 500.5 */
export function f(): ${type} { return 500.5; }`;
const pixel = `import type { uint8, int, float32 } from '@verifyscript/core';
const pixel: { r: uint8, g: number } = { r: 5, g: 6 };`;

test.each([
  ['field', 'const red = pixel.r;'],
  ['shorthand', 'const r: int = 5; const other = { r }; const red = other.r;'],
  ['indexed field', "const red = pixel['r'];"],
  ['reference', 'const channel: int = 5; const red = channel;'],
  ['conditional', 'const red = pixel.g ? pixel.r : 0;'],
  ['call', 'function channel(): float32 { return 5; } const red = channel();'],
  ['binding', 'const { r: red } = pixel;'],
  ['array binding', 'const xs: uint8[] = [5]; const [red] = xs;'],
  ['inferred return', 'const channel = () => pixel.r; const red = channel();'],
  ['function body', 'function channel() { return pixel.r; } const red = channel();'],
])('typeof cannot hide a numeric annotation inferred from %s', async (_, value) => {
  const report = await check({ 'a.ts': pixel + value + resultOf('typeof red') });
  expect(report.verified).not.toContain('f');
  expect(report.messages).toContain('Use a numeric annotation directly, without aliases or unions');
});

test.each([
  ["import type { red } from './b.js';", 'typeof red'],
  ['', "typeof import('./b.js').red"],
])('typeof follows the inferred type of an imported constant in %s %s', async (statement, type) => {
  const b = pixel + 'export const red = pixel.r;';
  const report = await check({ 'a.ts': statement + resultOf(type), 'b.ts': b });
  expect(report.verified).toEqual([]);
  expect(report.messages).toContain('Use a numeric annotation directly, without aliases or unions');
});

test.each(['pixel.g', 'pixel.r + 1', 'pixel.r ? pixel.g : 0', 'Math.abs(pixel.r)'])(
  'typeof keeps a plain number from %s',
  async (value) => {
    expect(await check({ 'a.ts': pixel + `const green = ${value};` + resultOf('typeof green') })).toEqual({
      verified: ['f'],
      messages: [],
    });
  },
);
