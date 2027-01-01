import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

// TypeScript accepts `s[k] = v` for `k: K` and `v: Size[K]`. A caller can give K a union of keys, so the value of one
// field goes to another one (#3690).
const directory = mkdtempSync(join(tmpdir(), 'verifyscript-key-unions-'));
afterAll(() => rmSync(directory, { force: true, recursive: true }));
let count = 0;
async function check(source: string, external?: string) {
  const folder = join(directory, String(++count));
  mkdirSync(folder);
  const file = join(folder, 'm.ts');
  writeFileSync(file, source);
  const files = [file];
  if (external) {
    const other = join(folder, 'other.ts');
    writeFileSync(other, external);
    files.push(other);
  }
  return verify(files, { contractsOnly: true });
}
const size = `export interface Size { width: number; name: string }
/** @ensures result === true */
export function claim(s: Size): boolean { return typeof s.width === 'number'; }
`;
const own = '<K extends keyof Size>(s: Size, k: K, v: Size[K])';
const any = '<S extends object, K extends keyof S>(s: S, k: K, v: S[K])';
const put = `function put${own}: void { s[k] = v; }`;
const copy = `function put${own}: Size { return { ...s, [k]: v }; }`;
const patch = '<K extends keyof Size>(s: Size, p: Partial<Size>, k: K)';
const union = `export function use(s: Size, k: keyof Size): void { put(s, k, 'x'); }`;
const single = `export function use(s: Size): void { put(s, 'width', 2); put(s, 'name', 'b'); }`;

test.each([
  // Code outside the project can choose the union.
  `export ${put}`,
  `${put} export { put };`,
  `export function put${any}: void { s[k] = v; }`,
  `export ${copy}`,
  `export function put${any}: S { return { ...s, [k]: v }; }`,
  `export function put${own}: Size { const r = { ...s, [k]: v }; return r; }`,
  // The calls of a local function show the keys.
  `${put} ${union}`,
  `${copy} ${union}`,
  `const put = ${own}: void => { s[k] = v; }; ${union}`,
  `function put${any}: void { s[k] = v; } ${union}`,
  `${put} export function use(s: Size): void { put<keyof Size>(s, 'width', 'x'); }`,
  `${put} export function use(s: Size): void { put(s, 'width', JSON.parse('"x"')); }`,
  `${put} export function use<K extends keyof Size>(s: Size, k: K, v: Size[K]): void { put(s, k, v); }`,
  `function put${any}: void { s[k] = v; }
  export function use(s: Size): void { const w: { width: number | string } = s; put(w, 'width', 'x'); }`,
  // Other uses of a local function.
  `${put} export function use(s: Size, k: keyof Size): void { const f = put; f(s, k, 'x'); }`,
  `${put} export const api = { put };`,
  `${put} export function use(s: Size, xs: ['width' | 'name', string]): void { put(s, ...xs); }`,
  // Other forms of the key, the object and the store.
  `export function put${own}: void { const key = k; const t = s; t[key] = v; }`,
  `export function put${own}: void { [s[k]] = [v]; }`,
  `export function put${own}: void { s[k] ||= v; }`,
  `export function swap<K extends keyof Size>(s: Size, a: K, b: K): void { s[a] = s[b]; }`,
  `export function put<K extends keyof Size>(s: Size, k: K & string, v: Size[K]): void { s[k] = v; }`,
  `export function put<K extends keyof Size>(o: { s: Size; k: K; v: Size[K] }): void { o.s[o.k] = o.v; }`,
  `export function put<K extends keyof Size>(s: Size, ks: K[], v: Size[K]): void { for (const k of ks) s[k] = v; }`,
  `export function setter<K extends keyof Size>(s: Size, k: K): (v: Size[K]) => void { return (v) => { s[k] = v; }; }`,
  `export class Setter<K extends keyof Size> {
    constructor(readonly k: K) {}
    put(s: Size, v: Size[K]): void { s[this.k] = v; }
  }`,
  // A view of the object with a record type.
  `export function put<K extends keyof Size>(s: Size, k: K): void { const r: Record<K, string | number> = s; r[k] = 'x'; }`,
  `function put<K extends keyof Size>(s: Pick<Size, K>, k: K, v: Size[K]): void { s[k] = v; } ${union}`,
  // Built-in functions that store under the key.
  `export function put${own}: void { Object.assign(s, { [k]: v }); }`,
  `export function put${any}: void { Object.assign(s, { [k]: v }); }`,
  `export function put${own}: void { Reflect.set(s, k, v); }`,
  `export function put${any}: void { Reflect.set(s, k, v); }`,
  // TypeScript compares no calculated member of a new object with its field.
  `export function put(s: Size, k: keyof Size): Size { return { ...s, [k]: 'x' }; }`,
  `export function put(s: Size, k: string): Size { return { ...s, [k]: 'x' }; }`,
  `export function put(s: Size, k: string, v: any): Size { return { ...s, [k]: v }; }`,
  `export function put(s: Size, k: string): Size { return { ...s, [k]() { return 1; } }; }`,
  // The value of the same key in a patch can be undefined, and that of another key has another type.
  `export function patch${patch}: void { s[k] = p[k]!; }`,
  `export function patch${patch}: Size { return { ...s, [k]: p[k] }; }`,
  `export function patch<K extends keyof Size>(s: Size, p: Partial<Size>, k: K, j: K): void {
    const v = p[j];
    if (v !== undefined) s[k] = v;
  }`,
  `export function patch<K extends keyof Size>(s: Size, p: { width?: number | string; name?: string }, k: K): Size {
    const v = p[k];
    return v === undefined ? s : { ...s, [k]: v };
  }`,
])('a store under a key that can be a union stops a proof: %s', async (code) => {
  const result = await check(size + code);
  expect(result.verified).toEqual([]);
  expect(result.diagnostics[0]!.message).toContain('Field width is given a value of another type');
});

test.each([
  `${put} ${single}`,
  `${copy} ${single}`,
  `function put${any}: void { s[k] = v; } ${single}`,
  `function put${any}: S { return { ...s, [k]: v }; } ${single}`,
  // Another object, or another field.
  `interface Other { a: number; b: string }
  export function put<K extends keyof Other>(o: Other, k: K, v: Other[K]): Other { o[k] = v; return { ...o, [k]: v }; }`,
  `function put${any}: void { s[k] = v; }
  export function use(o: { a: number; b: string }, k: 'a' | 'b'): void { put(o, k, 1); }`,
  `export function put<K extends 'name'>(s: Size, k: K, v: Size[K]): Size { s[k] = v; return { ...s, [k]: v }; }`,
  `export function put<K extends 'width'>(s: Size, k: K, v: Size[K]): Size { s[k] = v; return { ...s, [k]: v }; }`,
  // The value of the same key.
  `export function put<K extends keyof Size>(s: Size, o: Size, k: K): Size { s[k] = o[k]; return { ...s, [k]: o[k] }; }`,
  `export function pick<T extends object, K extends keyof T>(o: T, keys: K[]): Pick<T, K> {
    const out = {} as Pick<T, K>;
    for (const k of keys) out[k] = o[k];
    return out;
  }`,
  // The tested value of the same key in a patch.
  `export function patch${patch}: void { const v = p[k]; if (v !== undefined) s[k] = v; }`,
  `export function patch${patch}: void { if (p[k] !== undefined) s[k] = p[k]; }`,
  `export function patch${patch}: Size { const v = p[k]; return v === undefined ? s : { ...s, [k]: v }; }`,
  `export function extend<T extends object>(o: T, p: Partial<T>): void {
    for (const k in p) { const v = p[k]; if (v !== undefined) o[k] = v; }
  }`,
  // A later member replaces the calculated one.
  `export function put${own}: Size { return { ...s, [k]: v, width: 1 }; }`,
  `export function put${own}: Size { return { [k]: v, ...s }; }`,
  // Dictionaries.
  `export function put(d: Record<string, unknown>, k: string, v: any): Record<string, unknown> { return { ...d, [k]: v }; }`,
  `export function group<K extends string, V>(xs: V[], keyOf: (x: V) => K): Record<K, V[]> {
    const out = {} as Record<K, V[]>;
    for (const x of xs) (out[keyOf(x)] ??= []).push(x);
    return out;
  }`,
])('a store that cannot give the field another type keeps the proof: %s', async (code) => {
  expect((await check(size + code)).verified).toEqual(['claim']);
});

test('fields of the same type keep a proof under any key', async () => {
  const code = size.replace('name: string', 'height: number') + `export ${put} export ${copy.replace('put', 'copy')}`;
  expect((await check(code)).verified).toEqual(['claim']);
});

test('a key filtered through private constant strings cannot write an unrelated field (#3108)', async () => {
  const read = `interface Options { accessibilityLayer: boolean }
interface Display { flag: boolean }
export function create(s: Options): Display { return {flag: s.accessibilityLayer}; }
/** @ensures boolean: result === true */
export function claim(s: Display): boolean { return typeof s.flag === 'boolean'; }
const keys = ['width', 'height'] as const;
const selected = new Set<string>(keys);
export function included(k: PropertyKey): boolean {
  if (typeof k !== 'string') { return false; }
  return selected.has(k);
}
export function data(k: PropertyKey): boolean {
  return typeof k === 'string' && k.startsWith('data-');
}
export function filter<T extends Record<PropertyKey, any>>(obj: T | boolean) {
 if (typeof obj !== 'object' || obj === null) return {};
 const result: Record<PropertyKey, any> = {};
 for (const k in obj) {
  if (Object.prototype.hasOwnProperty.call(obj, k)) {
   if (included(k) || data(k)) {
    result[k] = obj[k];
   }
  }
 }
 return result as Pick<T, Extract<keyof T, (typeof keys)[number]>>;
}
declare function isValidElement(input: unknown): input is {props: unknown};
export function use(input: unknown) {
 if (isValidElement(input) && typeof input.props === 'object' && input.props !== null) {
  const values: Partial<Record<PropertyKey, unknown>> = input.props;
  return filter(values);
 }
 return {};
}
`;
  const positive = await check(read);
  expect(positive.verified, JSON.stringify(positive.diagnostics)).toContain('claim');
  const negative = await check(read.replace('result === true', 'result === false'));
  expect(negative.diagnostics).toContainEqual(
    expect.objectContaining({
      clause: 'boolean',
      line: 4,
      message: 'Postcondition failed',
      counterexample: expect.anything(),
    }),
  );
  for (const source of [
    read.replace("'width'", "'accessibilityLayer'"),
    read.replace("'data-'", "'access'"),
    read.replace('const selected', 'export const selected'),
    read.replace('const selected', "(keys as any).push('accessibilityLayer'); const selected"),
    read + "selected.add('accessibilityLayer');",
    read.replace('included(k)', "included('width')"),
    read.replace('return selected.has(k);', 'return true;'),
    read.replace('if (included(k) || data(k))', 'if (included(k) || data(k)) {} else'),
  ]) {
    const unsafe = await check(source);
    expect(unsafe.verified, source).not.toContain('claim');
    expect(
      unsafe.diagnostics.some((d) => d.message.includes('Field accessibilityLayer is given a value')),
      JSON.stringify(unsafe.diagnostics),
    ).toBe(true);
  }
  for (const change of [
    'Set.prototype.has = () => true;',
    'Set.prototype.add = function (v) { return this; };',
    'String.prototype.startsWith = () => true;',
    "Array.prototype[Symbol.iterator] = function* () { yield 'accessibilityLayer'; } as any;",
  ]) {
    const unsafe = await check(read, 'export {}; ' + change);
    expect(unsafe.verified, change).not.toContain('claim');
  }
});

const store = (set: string, more = '') => `export interface State { n: number; t: string }
export class Store {
  state: State = { n: 0, t: '' };
  last = 0;
  set<K extends keyof State>(k: K, v: State[K]): void { ${set} }
  ${more}
  /** @ensures result === true */
  ok(): boolean { return typeof this.${more ? 'last' : 'state.n'} === 'number'; }
}`;
test.each(['this.state[k] = v;', 'this.state = { ...this.state, [k]: v };'])(
  'a method that stores under such a key stops a proof about the field and its copies: %s',
  async (set) => {
    expect((await check(store(set))).verified).toEqual([]);
    expect((await check(store(set, 'take(): void { this.last = this.state.n; }'))).verified).toEqual([]);
    expect((await check(store('this.state.n = 1;', 'take(): void { this.last = this.state.n; }'))).verified).toEqual([
      'Store.ok',
    ]);
  },
);

test.each([
  ['`aria-${k}`', false],
  ["`aria-${k === 'label' ? 'labelledby' : 'describedby'}`", false],
  ['`wi${k}x`', false],
  ['`wid${k}dth`', false],
  ['`wi${k}th`', true],
  ['`w${k}${k.slice(0, 0)}h`', true],
  ["'on' + k", false],
  ["k + 'px'", false],
  ["'wi' + k", true],
  ["k + 'th'", true],
])('checks whether %s can name width (#3856)', async (index, possible) => {
  const code = size + `export function put(s: Size, k: string): Size { return { ...s, [${index}]: 'x' }; }`;
  const result = await check(code);
  if (possible) expect(result.diagnostics[0]!.message).toContain('Field width is given a value of another type');
  else expect(result.verified).toEqual(['claim']);
});
