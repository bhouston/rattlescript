import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
import { evaluate } from './adversarial-helpers.js';

// An object literal stores a value in each of its members. A wrong one stops the proofs of the functions that read the
// member from an object of that type, as a wrong store in a field of a class does.
const dir = mkdtempSync(join(tmpdir(), 'verifyscript-literal-members-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let index = 0;
const box = `export interface Box { n: number }
`;
const reader = `
/** @ensures result === true */
export function read(b: Box): boolean { return typeof b.n === 'number'; }
`;
async function check(code: string, name = 'read') {
  const file = join(dir, `literal${++index}.ts`);
  writeFileSync(file, box + code + reader);
  const { verified, diagnostics } = await verify([file]);
  return { isVerified: verified.includes(name), messages: diagnostics.map(({ message }) => message) };
}

/** What the program really gives. */
function run(code: string, witness: string) {
  const { outputText } = ts.transpileModule(`${box}${code}${reader}\nfunction run() { return ${witness}; }`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  });
  return evaluate(outputText, 'run').run();
}

const state = `interface S { cur: number | null }
function each(f: () => void): void { f(); }
`;
// Each witness returns false from a function that promises true.
test.each<[string, string, string]>([
  ['an assertion', 'export function make(v?: number): Box { return { n: v! }; }', 'read(make())'],
  ['a shorthand member', 'export function make(v?: number): Box { const n = v!; return { n }; }', 'read(make())'],
  ['an arrow function', 'export const make = (v?: number): Box => ({ n: v! });', 'read(make())'],
  ['a constant', 'export function make(v?: number): Box { const b = { n: v! }; return b; }', 'read(make())'],
  ['a typed constant', 'export function make(v?: number): Box { const b: Box = { n: v! }; return b; }', 'read(make())'],
  ['a nested literal', 'export function make(v?: number): { b: Box } { return { b: { n: v! } }; }', 'read(make().b)'],
  ['an array', 'export function make(v?: number): Box[] { return [{ n: v! }]; }', 'read(make()[0]!)'],
  [
    'a Map',
    'export function make(m: Map<string, Box>, v?: number): void { m.set("a", { n: v! }); }',
    '(() => { const m = new Map<string, Box>(); make(m); return read(m.get("a")!); })()',
  ],
  [
    'an outer variable',
    'let last: Box = { n: 1 }; export function make(v?: number): Box { last = { n: v! }; return last; }',
    'read(make())',
  ],
  [
    'a field of a class',
    'export class K { b: Box = { n: 1 }; put(v?: number): void { this.b = { n: v! }; } }',
    '(() => { const k = new K(); k.put(); return read(k.b); })()',
  ],
  [
    'a generic function',
    'function same<T>(x: T): T { return x; } export function make(v?: number): Box { return same({ n: v! }); }',
    'read(make())',
  ],
  ['more members', 'export function make(v?: number) { return { n: v!, m: "a" }; }', 'read(make())'],
  [
    'a type with more members',
    'interface Big extends Box { m: string } export function make(v?: number): Big { return { n: v!, m: "a" }; }',
    'read(make())',
  ],
  [
    'a condition',
    'export function make(c: boolean, v?: number): Box { return { n: c ? 1 : v! }; }',
    'read(make(false))',
  ],
  ['a wrong cast', 'export function make(v: unknown): Box { return { n: v as number }; }', 'read(make("a"))'],
  ['a hidden type error', '// @ts-ignore\nexport function make(): Box { return { n: "a" }; }', 'read(make())'],
  [
    'a callback that changes the value',
    state +
      `export function make(s: S): Box {
  if (s.cur === null) throw new Error('no');
  each(() => { s.cur = null; });
  return { n: s.cur };
}`,
    'read(make({ cur: 1 }))',
  ],
  [
    'a callback before a nested literal',
    state +
      `export function make(s: S): { b: Box } {
  if (s.cur === null) throw new Error('no');
  each(() => { s.cur = null; });
  return { b: { n: s.cur } };
}`,
    'read(make({ cur: 1 }).b)',
  ],
  [
    'two reads of an interface getter',
    state +
      `export function make(s: S): Box {
  if (s.cur === null) throw new Error('no');
  return { n: s.cur };
}`,
    '(() => { let i = 0; return read(make({ get cur() { return i++ ? null : 1; } })); })()',
  ],
  [
    'a second read after a wrong guard',
    `function isBox(value: unknown): value is { n: number } { return typeof value === 'object' && value !== null; }
export function make(box: unknown): Box {
  if (!isBox(box)) return { n: 0 };
  if (typeof box.n === 'number') return { n: box.n };
  return { n: 0 };
}`,
    "read(make({ i: 0, get n() { return (this as any).i++ ? 'x' : 1; } }))",
  ],
  ['a member of any', 'export function make(k: any): Box { return { n: k.z }; }', 'read(make({}))'],
  [
    'a copy of a wrong literal member',
    'interface W { w: number } function wrong(v?: number): W { return { w: v! }; } export function make(): Box { const q = wrong(); return { n: q.w }; }',
    'read(make())',
  ],
  [
    'a copy of a wrong field of a class',
    'export class W { w: number = 1; put(v?: number): void { this.w = v!; } } export function make(w: W): Box { return { n: w.w }; }',
    '(() => { const w = new W(); w.put(); return read(make(w)); })()',
  ],
  [
    'a spread of an object with a wrong member',
    'interface Big extends Box { m: string } export function make(v?: number): Box { const q: Big = { n: v!, m: "a" }; return { ...q }; }',
    'read(make())',
  ],
  [
    'a function with a wrong result',
    'function num(v?: number): number { return v!; } export function make(): Box { return { n: num() }; }',
    'read(make())',
  ],
  [
    'an assertion in trusted code',
    '/** @trusted\n * @ensures result.n === result.n */\nexport function make(v?: number): Box { return { n: v! }; }',
    'read(make())',
  ],
  [
    'an assertion beside a nested contract',
    'export function make(v?: number): Box { /** @ensures result === 1 */ function one(): number { return 1; } one(); return { n: v! }; }',
    'read(make())',
  ],
])('refuses the reader of a literal with %s', async (_name, code, witness) => {
  const { isVerified, messages } = await check(code);
  expect.soft(run(code, witness)).toBe(false);
  expect(isVerified, messages.join('\n')).toBe(false);
});

test.each<[string, string]>([
  [
    'a checked value',
    'export function make(v?: number): Box { if (v === undefined) return { n: 0 }; return { n: v }; }',
  ],
  ['a default', 'export function make(v?: number): Box { return { n: v ?? 0 }; }'],
  [
    'an assertion after a check',
    'export function make(v?: number): Box { if (v === undefined) return { n: 0 }; return { n: v! }; }',
  ],
  [
    'a constant copy before a callback',
    state +
      `export function make(s: S): Box {
  const { cur } = s;
  if (cur === null) throw new Error('no');
  each(() => { s.cur = null; });
  return { n: cur };
}`,
  ],
  [
    'a checked read',
    state +
      `export function make(s: S): Box {
  const n = s.cur;
  if (n === null) throw new Error('no');
  return { n };
}`,
  ],
  [
    'a wrong value in another member',
    'export function make(v?: string): Box & { m: string } { return { n: 1, m: v! }; }',
  ],
  [
    'a wrong value in an object of another type',
    'export function make(v?: string): { n: string } { return { n: v! }; }',
  ],
  ['a type that allows undefined', 'export function make(v?: number): { n?: number } { return { n: v! }; }'],
  [
    'an element and a lookup',
    'export function make(xs: number[], m: Map<string, number>): Box[] { return [{ n: xs[0]! }, { n: m.get("a")! }]; }',
  ],
  [
    'a member of any after a test',
    'export function make(k: any): Box { const z = k.z; return { n: typeof z === "number" ? z : 0 }; }',
  ],
  ['a pattern', 'export function make(o: { n?: string }): string { let q = ""; ({ n: q = "a" } = o); return q; }'],
  ['a literal number', 'export function make(): Box { return { n: 1 }; }'],
  ['a calculation', 'export function make(v: number, w: Box): Box { return { n: w.n * v + 1 }; }'],
  [
    'an assertion that a contract proves',
    '/** @requires v !== undefined\n * @ensures result.n > 0 || result.n <= 0 || Number.isNaN(result.n) */\nexport function make(v?: number): Box { return { n: v! }; }',
  ],
])('verifies the reader of a literal with %s', async (_name, code) => {
  const { isVerified, messages } = await check(code);
  expect(isVerified, messages.join('\n')).toBe(true);
});

// TypeScript compares a literal with a whole union. Only the variants that the literal can be count as its type.
test.each<[string, boolean]>([
  ["read({ kind: 'open', n: v })", true],
  ["read({ kind: 'open', n: v! })", true],
  ["read({ kind: 'done', n: 1 })", true],
  ["read({ kind: 'done', n: v! })", false],
  ["read({ kind: 'done' as 'open', n: v })", false],
  ["read({ kind: c ? 'open' : 'done', n: v! })", false],
  ["read({ kind: 'open', ...done, n: v! })", false],
])('a literal for a tagged union: %s', async (call, valid) => {
  const file = join(dir, `literal${++index}.ts`);
  writeFileSync(
    file,
    `export type U = { kind: 'open'; n?: number } | { kind: 'done'; n: number };
/** @ensures typeof result === 'number' */
export function read(u: U): number { return u.kind === 'done' ? u.n : 0; }
const done = { kind: 'done' as const };
export const go = (c: boolean, v?: number): number => ${call};
export const kind = done.kind;`,
  );
  const { verified, diagnostics } = await verify([file], { contractsOnly: true });
  expect(verified, diagnostics.map(({ message }) => message).join('\n')).toEqual(valid ? ['read'] : []);
});
