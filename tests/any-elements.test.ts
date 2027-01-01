import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

// TypeScript lets an element of an `any[]` go into a field of each type (#3647).
const directory = mkdtempSync(join(tmpdir(), 'verifyscript-any-elements-'));
afterAll(() => rmSync(directory, { force: true, recursive: true }));
let count = 0;
async function check(source: string) {
  const folder = join(directory, String(++count));
  mkdirSync(folder);
  const file = join(folder, 'm.ts');
  writeFileSync(file, source);
  return verify([file], { contractsOnly: true });
}
const claim = `export class P {
  x: number = 0;
  label: unknown = '';
  /** @ensures result === true */
  ok(): boolean { return typeof this.x === 'number'; }
}
`;
const list = (body: string) => `export function put(p: P, xs: any[]): void { ${body} }`;

test.each(["'x'", 'this.name', "JSON.parse('null')"])('private field copied through any from %s', async (source) => {
  const result = await check(`export class C {
    private shown: number = 0;
    name = 'x';
    show(): void { const a: any = ${source}; this.shown = a; }
    /** @ensures typeof result === 'number' */
    f(): number { return this.shown; }
  }`);
  expect(result.verified).toEqual([]);
  expect(result.diagnostics[0]?.message).toMatch(/Field shown .*a has type any/);
});

// A local or a call can give the field an unchecked value without an element read (#3776, #3783).
test.each([
  "export function put(p: P) { const a: any = 'x'; p.x = a; }",
  "export function put(p: P) { const a: any = JSON.parse('null'); p.x = a; }",
  'export function put(p: P, text: string) { p.x = JSON.parse(text); }',
  'export function put(p: P, v: any) { p.x = v; }',
  'export function put(p: P, o: { v: any }) { p.x = o.v; }',
  "export class C { v: any = 'x'; put(p: P) { p.x = this.v; } }",
  "function make(): any { return 'x'; } export function put(p: P) { p.x = make(); }",
])('a value still typed any at a store stops a proof: %s', async (code) => {
  const result = await check(claim + code);
  expect(result.verified).toEqual([]);
  expect(result.diagnostics[0]?.message).toMatch(/Field x .*has type any/);
});

test.each(['p.x = Number(v);', "const a: any = v; if (typeof a === 'number') p.x = a;", 'p.label = v;'])(
  'a conversion, a check or an open field keeps the proof: %s',
  async (body) => {
    expect((await check(claim + `export function put(p: P, v: any) { ${body} }`)).verified).toEqual(['P.ok']);
  },
);

test.each([
  // The object goes through a list in another object.
  `export class L {
    items: { kind: string; data: any[] }[] = [];
    add(...args: [number, P?]): void { this.items.push({ kind: 'a', data: args }); }
    last(out: P): void { const i = this.items[0]; if (i) out.x = i.data[1]; }
  }`,
  // Lists, rest parameters and tuples
  list('p.x = xs[0];'),
  'export function put(p: P, xs: readonly any[]): void { p.x = xs[0]; }',
  'export function put(p: P, xs: any[][]): void { p.x = xs[0]![0]; }',
  `function put(p: P, ...xs: any[]): void { p.x = xs[0]; } export function use(p: P): void { put(p, 'x'); }`,
  'export function put(p: P, ...xs: [number, string]): void { const a: any[] = xs; p.x = a[1]; }',
  'export function put(p: P, v: string): void { const a: any[] = []; a.push(v); p.x = a[0]; }',
  'export function put(p: P, v: string): void { const a: any[] = []; a.push(v); p.x = a.pop(); }',
  'export function put(p: P, v: string[]): void { const a: any[] = [...v]; p.x = a[0]; }',
  // A Map, a Set and a record
  `export function put(p: P, m: Map<string, any>): void { p.x = m.get('k'); }`,
  'export function put(p: P, s: Set<any>): void { for (const a of s.values()) p.x = a; }',
  'export function put(p: P, r: Record<string, any>): void { p.x = r.k; }',
  'export function put(p: P, r: { [k: string]: any }, k: string): void { p.x = r[k]; }',
  'export function put(p: P, o: object): void { for (const [, v] of Object.entries(o)) p.x = v; }',
  // Patterns, loops and callbacks
  list('const [a] = xs; p.x = a;'),
  list('[p.x] = xs;'),
  list('for (const a of xs) p.x = a;'),
  list('xs.forEach((a) => { p.x = a; });'),
  'export function put(p: P, [a]: any[]): void { p.x = a; }',
  'export function put(p: P, { k }: Record<string, any>): void { p.x = k; }',
  // Other code between the list and the store
  list('const a = xs[0]; const b: number = a; p.x = b;'),
  list('const ys: number[] = xs; p.x = ys[0]!;'),
  list('p.x = xs[0] ?? 0;'),
  list('p.x = xs.length ? xs[0] : 0;'),
  list('p.x += xs[0];'),
  `function first(xs: any[]): number { return xs[0]; } ${list('p.x = first(xs);')}`,
  list(`if (typeof xs[0] === 'number') p.x = xs[0];`),
  list(`const a = xs[0]; if (typeof a === 'number') p.x = 1; p.x = a;`),
])('an element of the type any in a field stops a proof: %s', async (code) => {
  const result = await check(claim + code);
  expect(result.verified).toEqual([]);
  expect(result.diagnostics[0]!.message).toContain('The value comes from elements of the type any in ');
});

test.each([
  list('p.x = Number(xs[0]);'),
  list('p.x = +xs[0];'),
  list('p.x = xs.length;'),
  list('p.x = Math.max(...xs);'),
  list(`const a = xs[0]; if (typeof a === 'number') p.x = a;`),
  list(`const a: unknown = xs[0]; p.x = typeof a === 'number' ? a : 0;`),
  list(`for (const a of xs) if (typeof a === 'number') p.x = a;`),
  list('p.label = xs[0];'),
  // A cast is trusted here as in every other store.
  list('p.x = xs[0] as number;'),
  list('const ys = xs as number[]; p.x = ys[0]!;'),
  list('p.x = xs.map((a) => String(a).length)[0] ?? 0;'),
  'export function put(p: P, xs: number[]): void { p.x = xs[0]!; }',
  `export function put(p: P, m: Map<any, number>): void { p.x = m.get('a') ?? 0; }`,
  'export function put(p: P, r: { n: number; [k: string]: any }): void { p.x = r.n; }',
])('a tested or a typed value keeps the proof: %s', async (code) => {
  expect((await check(claim + code)).verified).toEqual(['P.ok']);
});

const holder = (body: string) => `export class C {
  list: number[] = [];
  n: number = 0;
  ${body}
  up(): void { this.n = this.list[0]!; }
  /** @ensures result === true */
  ok(): boolean { return typeof this.n === 'number'; }
}`;
test.each([
  ['this.list = xs;', false],
  ['this.list = [...xs];', false],
  ['this.list.push(...xs);', false],
  ['this.list = new Array(3).fill(xs[0]);', false],
  ['this.list = new Array(xs.length).fill(0);', true],
  ['this.list = xs.map((x) => String(x).length);', true],
  ['this.list = [];', true],
])('a list of the type any[] in a field with a list: %s', async (body, valid) => {
  expect((await check(holder(`set(xs: any[]): void { ${body} }`))).verified).toEqual(valid ? ['C.ok'] : []);
});

test('Object.assign copies an element of the type any', async () => {
  const assign = (type: string, from: string) =>
    check(`${claim}export function put(p: P, o: ${type}): void { Object.assign(p, ${from}); }`);
  expect((await assign('Record<string, any>', 'o')).verified).toEqual([]);
  expect((await assign('any[]', '{ x: o[0] }')).verified).toEqual([]);
  expect((await assign('Record<string, number>', 'o')).verified).toEqual(['P.ok']);
  expect((await assign('any[]', '{ x: Number(o[0]) }')).verified).toEqual(['P.ok']);
});

test.each([
  ["import * as other from './other.js';", 'other.first', false],
  ["import { first } from './other.js';", 'first', false],
  ["import * as other from './other.js';", 'other.num', true],
  ["import * as other from './other.js';", "typeof other.first === 'number' ? 1 : 0", true],
])('an element that another file exports: %s p.x = %s', async (imports, value, valid) => {
  const folder = join(directory, String(++count));
  mkdirSync(folder);
  const files = {
    'p.ts': claim,
    'other.ts': "const xs: any[] = ['x']; export const first = xs[0]; export const num = 1;",
    'use.ts': `${imports} import { P } from './p.js'; export function put(p: P): void { p.x = ${value}; }`,
  };
  for (const [name, text] of Object.entries(files)) writeFileSync(join(folder, name), text);
  const { verified, diagnostics } = await verify(
    Object.keys(files).map((name) => join(folder, name)),
    { contractsOnly: true },
  );
  expect(verified).toEqual(valid ? ['P.ok'] : []);
  if (!valid) expect(diagnostics.map(({ message }) => message).join()).toContain('elements of the type any in xs[0]');
});

test.each([
  ['const tmp = { x: value }; const alias = tmp;', true],
  ['const tmp = { x: value }; const first = tmp, alias = first;', true],
  ['const tmp = p; const alias = tmp;', false],
  ['const tmp = p; const alias: { x: any } = tmp;', false],
  ['const tmp = { x: value }; const alias = value ? tmp : p;', false],
] as const)('an any store distinguishes a fresh object from the class instance: %s', async (setup, safe) => {
  const result = await check(
    claim +
      `export function change(p: P, value: any) {
    ${setup}
    alias.x = value;
    return alias;
  }`,
  );
  expect(result.verified.includes('P.ok')).toBe(safe);
  if (!safe) expect(result.diagnostics[0]?.message).toMatch(/Field x .*has type any/);
});
