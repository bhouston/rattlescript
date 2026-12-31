import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { compile, verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-utility-types-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let count = 0;
function save(source: string, ext = 'ts') {
  const path = join(dir, `case${count++}.${ext}`);
  writeFileSync(path, source);
  return path;
}
const messages = (report: { diagnostics: { message: string }[] }) => report.diagnostics.map((d) => d.message);

const types = `type Layout = {
  kind: 'a' | 'b'; size: number; n?: int; m?: int | null; u: int | undefined; v?: int | undefined;
  b: uint8; toString: string; at?: { x: int }; run(): void; list: string[];
};`;

// The type, a result, a contract that holds and one that does not.
const cases = [
  ["Pick<{ x: int } & { y: int }, 'x'>", 'int', 's.x', 'result === s.x', 'result >= 0'],
  ["Pick<{ x: uint8 } & { y: int }, 'x'>", 'int', 's.x', '0 <= result && result <= 255', 'result < 255'],
  ["Pick<Layout, 'kind'>", 'string', 's.kind', 'result === s.kind', "result === 'a'"],
  ["Pick<Layout, 'n'>", 'boolean', 's.n === undefined', 'result === (s.n === undefined)', '!result'],
  ["Omit<Layout, 'size'>", 'int', 's.b', '0 <= result && result <= 255', 'result < 255'],
  ["Omit<Layout, 'size'>", 'boolean', 's.n === undefined', 'result === (s.n === undefined)', '!result'],
  ["Partial<Omit<Layout, 'toString'>>", 'int', 's.b ?? 7', '0 <= result && result <= 255', 's.b !== undefined'],
  ["Partial<Omit<Layout, 'toString'>>", 'boolean', 's.m === null', 's.m !== undefined || !result', 's.m !== undefined'],
  ["Partial<Omit<Layout, 'toString'>>", 'boolean', 's.u === undefined', 'true', '!result'],
  // Only the undefined that the question mark allows goes away, as in TypeScript.
  ['Required<Layout>', 'int', 's.n', 'result === s.n', 'result >= 0'],
  ['Required<Layout>', 'int', 's.v', 'result === s.v', 'result >= 0'],
  ['Required<Layout>', 'boolean', 's.m === null', 'result === (s.m === null)', '!result'],
  ['Required<Layout>', 'boolean', 's.u === undefined', 'result === (s.u === undefined)', '!result'],
  ['Required<Layout>', 'int', 's.at.x', 'result === s.at.x', 'result >= 0'],
  ['Readonly<Layout>', 'number', 's.size', 'Object.is(result, s.size)', 'result === s.size'],
  ["Readonly<Pick<Layout, 'n' | 'b'>>", 'int', 's.n ?? s.b', 's.n !== undefined || result >= 0', 'result >= 0'],
  ["Required<Partial<Pick<Layout, 'u'>>>", 'int', 's.u', 'result === s.u', 'result >= 0'],
  ["Partial<Required<Pick<Layout, 'n'>>>", 'boolean', 's.n === undefined', 'result === (s.n === undefined)', '!result'],
] as const;

test.each(['parameter', 'field'])('a %s has the fields that a utility type gives a record', async (place) => {
  const inside = (text: string) => (place === 'field' ? text.replace(/\bs\./g, 's.in.') : text);
  const source = cases.flatMap(([type, result, body, right, wrong], i) =>
    [right, wrong].map(
      (clause, j) => `/** @ensures ${inside(clause)} */
export function f${i}_${j}(s: ${place === 'field' ? `{ in: ${type}; other: bigint }` : type}): ${result} { return ${inside(body)}; }`,
    ),
  );
  const imported = "import type { int, uint8 } from '@verifyscript/core';\n";
  const report = await verify([save(imported + types + '\n' + source.join('\n'))]);
  expect(report.verified).toEqual(cases.map((_, i) => `f${i}_0`));
  expect(messages(report)).toEqual(cases.map(() => 'Postcondition failed'));
});

test('aliases, patterns, arguments and JSDoc types', async () => {
  const source = `import type { int } from '@verifyscript/core';
interface Layout { kind: string; n?: int; at?: { x: int } }
type Kind = Pick<Layout, 'kind'>;
/** @ensures result === s.kind */
export function kind(s: Kind): string { return s.kind; }
/** @ensures result === s.kind */
export function pass(s: Layout): string { return kind(s); }
/** @ensures result === 'a' */
export function literal(): string { return kind({ kind: 'a' }); }
/** @ensures result === (n ?? 9) */
export function pattern({ n = 9 }: Partial<Layout>): int { return n; }
/** @ensures result === 9 */
export function empty(): int { return pattern({}); }
/** @ensures result === x */
export function nested({ at: { x } }: Required<Layout>): int { return x; }
interface Tree { v: int; next: Partial<Tree> }
/** @ensures result === t.v */
export function tree(t: Tree): int { return t.v; }`;
  expect(await verify([save(source)])).toEqual({
    verified: ['kind', 'pass', 'literal', 'pattern', 'empty', 'nested', 'tree'],
    diagnostics: [],
  });
  const script = `/** @typedef {{ kind: string, n?: int }} Layout */
/** @param {Required<Layout>} s
 * @returns {int}
 * @ensures result === s.n */
export function f(s) { return s.n; }`;
  expect(await verify([save(script, 'js')])).toEqual({ verified: ['f'], diagnostics: [] });
});

test.each([
  ['an optional record', 't: Partial<{ at: { x: int } }>, u: { n: int }', 't.at!.x', 't.at can be undefined'],
  ['a recursive type', 't: Tree', 't.next.next.next.v', 'Recursive record types are unsupported'],
  ['two declarations of the selected field', "t: Pick<{ x: int } & { x: int }, 'x'>", 't.x', 'found Pick'],
  ['a type parameter', 't: Partial<T>', '1', 'found Partial'],
  ['an open list of fields', 't: Pick<{ x: int; y: int }, K>', '1', 'at least one field'],
  [
    'an optional name that every object has',
    't: Partial<{ toString: string }>',
    't.toString === undefined ? 1 : 2',
    'Every object has a member toString',
  ],
  ['an argument without the field', "t: Omit<{ a: int; n?: int }, 'n'>", 'optional(t)', 'needs a field n'],
])('rejects %s', async (name, params, body, message) => {
  const generic = { 'a type parameter': '<T extends { x: int }>', 'an open list of fields': "<K extends 'x' | 'y'>" }[
    name
  ];
  const report = await verify([
    save(`import type { int } from '@verifyscript/core';
interface Tree { v: int; next: Readonly<Tree> }
/** @ensures true */
export function optional(o: { a?: int; n?: int }): int { return o.n ?? 1; }
/** @ensures true */
export function f${generic ?? ''}(${params}): int { return ${body}; }`),
  ]);
  expect(report.verified).not.toContain('f');
  expect(messages(report).join('\n')).toContain(message);
});

test('a type of the project with the name of a utility type is another type', async () => {
  const report = await verify([
    save(`import type { int } from '@verifyscript/core';
type Pick<T, K> = { x: K; other: T };
/** @ensures result === 'x' */
export function f(s: Pick<{ x: int }, 'x'>): string { return s.x; }`),
  ]);
  expect(report).toEqual({ verified: ['f'], diagnostics: [] });
});

test('a package function can take a record that Readonly protects', async () => {
  const root = join(dir, 'project');
  mkdirSync(join(root, 'node_modules/acme'), { recursive: true });
  writeFileSync(join(root, 'node_modules/acme/package.json'), '{ "name": "acme", "types": "index.d.ts" }');
  writeFileSync(
    join(root, 'node_modules/acme/index.d.ts'),
    `type S = { v: bigint; in: { v: bigint }; list: string[] };
/** @ensures result >= s.v */
export declare function peek(s: Readonly<Pick<S, 'v'>>): bigint;
/** @ensures result >= 0n */
export declare function pick(s: Pick<S, 'v'>): bigint;
/** @ensures result >= 0n */
export declare function deep(s: Readonly<Omit<S, 'list'>>): bigint;
`,
  );
  const file = join(root, 'main.ts');
  const call = (name: string) =>
    `/** @ensures result >= s.v */\nexport function ${name}s(s: { v: bigint; in: { v: bigint } }): bigint { return ${name}(s); }\n`;
  writeFileSync(file, "import { peek, pick, deep } from 'acme';\n" + ['peek', 'pick', 'deep'].map(call).join(''));
  const report = await verify([file]);
  expect(report.verified).toEqual(['peeks']);
  const text = messages(report).join('\n');
  expect(text).toContain('it can change the field s.v. Only readonly fields are supported');
  expect(text).toContain('it can change the field s.in.v. Only readonly fields are supported');
});

test('compiled code keeps the types, and checked exports follow them', async () => {
  const type = 'type Layout = { size: string; n?: int; b: uint8 };\n';
  // Only a comment and a type import name uint8.
  const native = `${type.replace('uint8', 'int')}export function f(s: Partial<Omit<Layout, 'size'>>): int ensures result === (s.n ?? s.b ?? 0); { return s.n ?? s.b ?? 0; }
export function g(s: Required<Omit<Layout, 'size'>>): int ensures result === s.n; { return s.n; }`;
  const source = `import type { int, uint8 } from '@verifyscript/core';
${type}/** @ensures result === (s.n ?? s.b ?? 0) */
export function f(s: Partial<Omit<Layout, 'size'>>): int { return s.n ?? s.b ?? 0; }
/** @ensures result === s.n */
export function g(s: Required<Omit<Layout, 'size'>>): int { return s.n; }`;
  const plain = await compile([save(native, 'vts')]);
  expect(plain.diagnostics).toEqual([]);
  expect(await verify([save(plain.outputs[0]!.javascript, 'js')])).toEqual({ verified: ['f', 'g'], diagnostics: [] });
  const { outputs, diagnostics } = await compile([save(source)], { checkedExports: true });
  expect(diagnostics).toEqual([]);
  const { f, g } = await import(
    /* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(outputs[0]!.javascript)
  );
  expect([f({}), f({ b: 3 }), g({ n: 2, b: 0 })]).toEqual([0, 3, 2]);
  expect(() => f({ b: 256 })).toThrow();
  expect(() => g({ b: 1 })).toThrow(TypeError);
});

const root = `import type { int, uint8 } from '@verifyscript/core';
interface Root { readonly gap: number; readonly level: uint8 }
type Reducer<S> = (state: S | undefined, action: string) => S;
interface Box<T> { readonly gap: T }
declare function own(state: Root): Root;
declare function inline(): { readonly gap: number; readonly level: uint8 };
declare const reducer: Reducer<Root>;
declare function count(): int;
declare function maybe(): Root | undefined;
declare function boxed(): Box<number>;
declare function made(): Partial<Root>;
class Data { gap = 1; level = 1; }
declare function data(): Data;
const inferred = () => ({ gap: 1, level: 1 });
`;

test.each(['own', 'inline', 'reducer'])('ReturnType<typeof %s> is the record that the function returns', async (f) => {
  const source = `${root}type State = { root: ReturnType<typeof ${f}> };
/** @ensures Object.is(result, s.root.gap) */
export function right(s: State): number { return s.root.gap; }
/** @ensures Object.is(result, s.root.gap) */
export function wrong(s: State): number { return s.root.level; }
/** @ensures result <= 255 */
export function range({ level }: ReturnType<typeof ${f}>): number { return level; }
/** @ensures result < 255 */
export function narrow({ level }: ReturnType<typeof ${f}>): number { return level; }
export function call(): number { return range({ gap: 1, level: 255 }); }
export function outside(): number { return range({ gap: 1, level: 256 }); }
`;
  const report = await verify([save(source)]);
  expect(report.verified).toEqual(['inferred', 'right', 'range', 'call']);
  const failed = messages(report).filter((m) => /failed/.test(m));
  expect(failed).toEqual(['Postcondition failed', 'Postcondition failed', 'Precondition failed calling range']);
});

test.each([
  ['count', 's.root', 'without aliases'],
  ['maybe', 's.root!.gap', 'nested record'],
  ['boxed', 's.root.gap', 'nested record'],
  ['made', 's.root.gap ?? 1', 'nested record'],
  ['data', 's.root.gap', 'nested record'],
  ['inferred', 's.root.gap', 'nested record'],
])('a field of type ReturnType<typeof %s> is rejected', async (f, body, message) => {
  const report = await verify([
    save(`${root}export function f(s: { root: ReturnType<typeof ${f}> }): number { return ${body}; }`),
  ]);
  expect(report.verified).not.toContain('f');
  expect(messages(report)).toContainEqual(expect.stringContaining(message));
});

test('a result of type ReturnType<typeof g> does not lose the int of g', async () => {
  const source = `import type { int } from '@verifyscript/core';
export function g(): int { return 1; }
type R = ReturnType<typeof g>;
export function direct(): ReturnType<typeof g> { return 0.5; }
export function alias(): R { return 0.5; }`;
  const report = await verify([save(source)]);
  expect(report.verified).toEqual(['g']);
  // Both functions lead to the same place, the `int` of g.
  expect(messages(report)).toEqual([expect.stringContaining('without aliases')]);
});
