import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { loadProject } from '../packages/core/src/project.js';
import { verify } from '../packages/core/src/verify.js';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'verifyscript-overloads-')));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let id = 0;

// The three declarations in Recharts, and one that returns something else.
const recharts = `interface Array<T> {
  filter(predicate: BooleanConstructor): NonNullable<T>[];
}
interface ReadonlyArray<T> {
  filter(predicate: BooleanConstructor): NonNullable<T>[];
}
interface ArrayConstructor {
  isArray(arg: ReadonlyArray<any> | any): arg is ReadonlyArray<any>;
}
`;
const arrayTest = (signature: string) => `interface ArrayConstructor { ${signature}; }`;

async function check(globals: string, code: string, more: Record<string, string> = {}) {
  const dir = join(root, String(++id));
  mkdirSync(dir);
  const files = {
    'package.json': '{"type":"module"}',
    'tsconfig.json': JSON.stringify({ compilerOptions: { target: 'es2022', module: 'nodenext', types: [] } }),
    'globals.d.ts': globals,
    'a.ts': code,
    ...more,
  };
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  const { files: inputs, compilerOptions } = loadProject([], { project: dir });
  const report = await verify(inputs, { compilerOptions });
  return {
    verified: report.verified.toSorted(),
    messages: report.diagnostics.map((d) => `${d.file.slice(dir.length + 1)}:${d.line} ${d.message}`),
  };
}

const positive = '/** @ensures result >= 0 */\nexport function positive(x: number): number { return x > 0 ? x : 0; }\n';
const replaced = /cannot replace a member of the standard library or @verifyscript\/core/;

test('a project can add overloads to Array, and only their uses are rejected', async () => {
  expect(await check(recharts, positive)).toEqual({ verified: ['positive'], messages: [] });
  const first = await check(recharts.split('\ninterface R')[0]!, positive);
  expect(first).toEqual({ verified: ['positive'], messages: [] });
  for (const body of [
    'const ys = xs.filter(Boolean); return ys.length;',
    'const { filter } = xs; return 1;',
    "const f = xs['filter']; return 1;",
    'const f = xs.filter; return 1;',
  ]) {
    const report = await check(recharts, `${positive}export function f(xs: readonly number[]): number { ${body} }\n`);
    expect(report.verified, body).toEqual(['positive']);
    expect(report.messages, body).toHaveLength(1);
    expect(report.messages[0], body).toMatch(/^a\.ts:3 f depends on the overload of filter in /);
    expect(report.messages[0], body).toMatch(replaced);
  }
});

// Recharts getSliced
const sliced = (ensures: string) => `/**
 * @ensures result.length <= arr.length
 * @ensures target: ${ensures}
 */
export function subject<T>(arr: ReadonlyArray<T>, startIndex: number, endIndex: number): ReadonlyArray<T> {
  if (!Array.isArray(arr)) return arr;
  return arr.slice(startIndex, endIndex + 1);
}
`;
const full = 'implies(startIndex === 0 && endIndex === arr.length - 1, result.length === arr.length)';

test.each([
  ['no overload', ''],
  ['the overload of Recharts', arrayTest('isArray(arg: ReadonlyArray<any> | any): arg is ReadonlyArray<unknown>')],
  ['elements of type any', recharts],
])(
  'Array.isArray keeps its meaning with %s',
  async (_, globals) => {
    expect(await check(globals, sliced(full))).toEqual({ verified: ['subject'], messages: [] });
    // A partial range is shorter than the array.
    const { verified, messages } = await check(globals, sliced('result.length === arr.length'));
    expect(verified).toEqual([]);
    expect(messages).toEqual([expect.stringMatching(/^a\.ts:3 Postcondition failed/)]);
  },
  60_000,
);

test.each([
  'isArray(arg: unknown): arg is string[]',
  'isArray(arg: any): arg is ReadonlyArray<string>',
  'isArray(arg: any): arg is [unknown]',
  'isArray(arg: any): false',
  'isArray<T>(arg: T): arg is T & unknown[]',
  'isArray(arg?: any): arg is unknown[]',
])('an overload that says more is rejected where it is used: %s', async (signature) => {
  const use = `export function f(x: unknown): boolean { return Array.isArray(x); }\n`;
  const { verified, messages } = await check(arrayTest(signature), positive + use);
  expect(verified).toEqual(['positive']);
  expect(messages).toEqual([expect.stringMatching(/^a\.ts:3 f depends on the overload of isArray in /)]);
});

test('another Array is not the built-in one', async () => {
  const code = `const Array = { isArray: (x: unknown): x is unknown[] => false };
/** @ensures result === 1 */
export function f(xs: readonly number[]): number { return Array.isArray(xs) ? 1 : 0; }\n`;
  const { verified, messages } = await check('', code);
  expect(verified).toEqual([]);
  expect(messages).not.toEqual([]);
});

test('a call that resolves to the built-in declaration keeps its meaning', async () => {
  const evens = (bound: string) =>
    `/** @ensures result.every((x) => x > ${bound}) */\nexport function f(xs: readonly number[]): readonly number[] { return xs.filter((x) => x > 0); }\n`;
  expect(await check(recharts, evens('0'))).toEqual({ verified: ['f'], messages: [] });
  const wrong = await check(recharts, evens('1'));
  expect(wrong.verified).toEqual([]);
  expect(wrong.messages[0]).toMatch(/Postcondition failed/);
});

test('an overload cannot change the type of a result or of a callback parameter', async () => {
  const get = 'interface ReadonlyMap<K, V> { get(key: K): V; }';
  // The first function is undefined for an empty map, and the second depends on its type.
  const code = `/** @ensures result === 1 */
export function g(m: ReadonlyMap<string, 1>): number { return m.get('a'); }
type Value = ReturnType<ReadonlyMap<string, 1>['get']>;
export function f(x: Value): number { return x; }
export const h = (m: ReadonlyMap<string, 1>) => m.get('a');
export function k(m: ReadonlyMap<string, 1>): number { return h(m); }
${positive}`;
  const { verified, messages } = await check(get, code);
  expect(verified).toEqual(['positive']);
  for (const name of ['g depends on', 'f uses code that depends on', 'h depends on', 'k uses code that depends on'])
    expect(messages.join('\n')).toContain(name + ' the overload of get');
  // TypeScript tries the added overload first, which makes `x` an `any`.
  const callback = 'interface ReadonlyArray<T> { some(predicate: (x: any) => 1): true; }';
  const some = `export function s(xs: readonly number[]): boolean { return xs.some((x) => x > 0); }\n`;
  const kept = await check(callback, some + positive);
  expect(kept.verified).toEqual(['positive']);
  expect(kept.messages.join()).toContain('s depends on the overload of some');
  // The same method through an interface that every array matches.
  const structural = `interface Box { get(key: string): 1 }\nexport function b(x: Box): number { return 1; }\n`;
  expect((await check(get, structural + positive)).verified).toEqual(['positive']);
});

test.each([
  ['a property', 'interface Array<T> { length: 3; }'],
  ['an optional method', 'interface Array<T> { filter?(x: 1): 2; }'],
  ['an iterator', 'interface Array<T> { [Symbol.iterator](): ArrayIterator<never>; }'],
  ['an iterator step', 'interface Iterator<T, TReturn, TNext> { next(): { done: true; value: 1 }; }'],
  ['a promise', 'interface Promise<T> { then(): 1; }'],
  ['a call signature', 'interface BooleanConstructor { (x: number): true; }'],
  ['a method of a pack type', 'interface Date { getTime(x?: 1): 1; }'],
  ['a pack constructor', 'interface NumberConstructor { isInteger(x: string): true; }'],
  ['a global function', 'declare function isNaN(x: string): true;'],
])('still rejects %s', async (_, globals) => {
  const { verified, messages } = await check(globals, positive);
  expect(verified).toEqual([]);
  expect(messages.join()).toMatch(replaced);
});

test('declare global in a source file follows the same rules, also for the other files', async () => {
  const augment = (text: string) => `export {};\ndeclare global { ${text} }\n`;
  const get = `/** @ensures result === 1 */\nexport function g(m: ReadonlyMap<string, 1>): number { return m.get('a'); }\n`;
  const other = positive.replaceAll('positive', 'other');
  const added = augment('interface ReadonlyMap<K, V> { get(key: K): V }') + other;
  // Nothing imports b.ts, but its declarations are global.
  const { verified, messages } = await check('', get + positive, { 'b.ts': added });
  expect(verified).toEqual(['other', 'positive']);
  expect(messages.join()).toContain('a.ts:2 g depends on the overload of get');
  const length = await check('', positive, {
    'b.ts': augment('interface Array<T> { length: 3 }') + other,
  });
  expect(length.verified).toEqual([]);
  expect(length.messages.join()).toMatch(replaced);
});
