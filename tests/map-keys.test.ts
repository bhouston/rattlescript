import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
import { evaluate } from './adversarial-helpers.js';

// A Map gives its keys back from keys(), entries(), forEach and a loop, and never from get() and values().
const dir = mkdtempSync(join(tmpdir(), 'verifyscript-map-keys-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let index = 0;
const types = `export class Name {
  text: string;
  constructor(text: string) { this.text = text; }
  /** @ensures result === true */
  isText(): boolean { return typeof this.text === 'string'; }
}
function same<G>(x: G): G { return x; }
`;
// `put` gets a key that is no string.
const names = `const names = new Map<string, string>();
function put(key: string): void { names.set(key, 'a'); }
export function fill(text: string): void { put(same(JSON.parse(text))); }
`;
async function check(code: string) {
  const file = join(dir, `keys${++index}.ts`);
  writeFileSync(file, types + code);
  const { verified, diagnostics } = await verify([file]);
  // Only what the check says about a field. The functions that fill the map can have problems of their own.
  const fields = diagnostics.map(({ message }) => message).filter((message) => message.startsWith('Field '));
  return { verified, messages: fields.join('\n') };
}
/** What the program really gives. */
function run(code: string, witness: string) {
  const { outputText } = ts.transpileModule(`${types}${code}\nfunction run() { ${witness} }`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  });
  return evaluate(outputText, 'run').run();
}

const make = (body: string) => `${names}export function make(): Name { ${body} }`;
const first = "fill('1'); return make().isText();";
test.each<[string, string, string]>([
  ['keys()', make("for (const key of names.keys()) return new Name(key); return new Name('');"), first],
  ['a list of the keys', make("return new Name([...names.keys()][0] ?? '');"), first],
  ['Array.from', make("return new Name(Array.from(names.keys())[0] ?? '');"), first],
  ['entries()', make("for (const [key] of names.entries()) return new Name(key); return new Name('');"), first],
  ['a loop over the map', make("for (const [key] of names) return new Name(key); return new Name('');"), first],
  ['an entry', make("for (const entry of names) return new Name(entry[0]); return new Name('');"), first],
  ['forEach', make("let n = new Name(''); names.forEach((_, key) => { n = new Name(key); }); return n;"), first],
  [
    'a copy of the map',
    make("for (const key of new Map(names).keys()) return new Name(key); return new Name('');"),
    first,
  ],
  [
    'a second map that gets the keys as values',
    make(
      "const other = new Map<string, string>(); names.forEach((_, key) => { other.set('k', key); }); return new Name(other.get('k') ?? '');",
    ),
    first,
  ],
  [
    'the keys of a map in a map',
    `${names}const all = new Map<string, Map<string, string>>();
export function make(): Name {
  all.set('a', names);
  const inner = all.get('a');
  if (inner) for (const key of inner.keys()) return new Name(key);
  return new Name('');
}`,
    first,
  ],
  [
    'the keys of a map among the values of a map',
    `${names}const all = new Map<string, Map<string, string>>();
export function make(): Name {
  all.set('a', names);
  for (const inner of all.values()) for (const key of inner.keys()) return new Name(key);
  return new Name('');
}`,
    first,
  ],
  [
    'an object that is a key',
    `const made = new Map<Name, string>();
export function make(text: string): Name {
  made.set(new Name(same(JSON.parse(text))), 'a');
  for (const key of made.keys()) return key;
  return new Name('');
}`,
    "return make('1').isText();",
  ],
  [
    'a map in a field',
    `export class Table {
  rows = new Map<string, string>();
  put(key: string): void { this.rows.set(key, 'a'); }
  first(): Name { for (const key of this.rows.keys()) return new Name(key); return new Name(''); }
}
export function fill(table: Table, text: string): void { table.put(same(JSON.parse(text))); }`,
    "const t = new Table(); fill(t, '1'); return t.first().isText();",
  ],
  [
    'a wrong value',
    `const names = new Map<string, string>();
function put(name: string): void { names.set('a', name); }
export function fill(text: string): void { put(same(JSON.parse(text))); }
export function make(): Name { return new Name(names.get('a') ?? ''); }`,
    first,
  ],
  [
    'a wrong value from values()',
    `const names = new Map<string, string>();
function put(name: string): void { names.set('a', name); }
export function fill(text: string): void { put(same(JSON.parse(text))); }
export function make(): Name { for (const name of names.values()) return new Name(name); return new Name(''); }`,
    first,
  ],
  [
    'one variable as the key and the value',
    `const names = new Map<string, string>();
function put(name: string): void { names.set(name, name); }
export function fill(text: string): void { put(same(JSON.parse(text))); }
export function make(): Name { for (const name of names.values()) return new Name(name); return new Name(''); }`,
    first,
  ],
  [
    'values of type any',
    `const names = new Map<string, any>();
export function fill(text: string): void { names.set('a', JSON.parse(text)); }
export function make(): Name { return new Name(names.get('a')); }`,
    first,
  ],
  [
    'one of two maps',
    `${names}const others = new Map<string, number>();
export function make(text: string): Name {
  others.set('a', same(JSON.parse(text)));
  const some: Map<string, string> | Map<string, number> = text ? others : names;
  return new Name(same<any>(some.get('a')));
}`,
    "return make('1').isText();",
  ],
  [
    'the values of a generic subclass of Map',
    `class Back<V, K> extends Map<K, V> {}
const names = new Back<any, string>();
export function fill(text: string): void { names.set('a', JSON.parse(text)); }
export function make(): Name { return new Name(names.get('a')); }`,
    first,
  ],
  [
    'a subclass of Map that returns the key',
    `class Echo extends Map<string, string> { get(key: string): string { return key; } }
const names: Map<string, string> = new Echo();
function find(key: string): Name { return new Name(names.get(key) ?? ''); }
export function make(text: string): Name { return find(same(JSON.parse(text))); }`,
    "return make('1').isText();",
  ],
  [
    'a generic subclass of Map that stores the key',
    `class Echo<K> extends Map<K, K> { set(key: K, _: K): this { return super.set(key, key); } }
const names: Map<string, string> = new Echo<string>();
function put(key: string): void { names.set(key, 'a'); }
export function fill(text: string): void { put(same(JSON.parse(text))); }
export function make(): Name { for (const name of names.values()) return new Name(name); return new Name(''); }`,
    first,
  ],
])('refuses a reader with a wrong value from %s', async (_, code, witness) => {
  expect(run(code, witness)).toBe(false);
  const { verified, messages } = await check(code);
  expect(verified).not.toContain('Name.isText');
  expect(messages).toContain('another type');
});

test.each<[string, string]>([
  ['get()', make("return new Name(names.get('a') ?? '');")],
  [
    'get() with the same key',
    `${names}function find(key: string): Name { return new Name(names.get(key) ?? ''); }
export function make(text: string): Name { return find(same(JSON.parse(text))); }`,
  ],
  ['values()', make("for (const name of names.values()) return new Name(name); return new Name('');")],
  [
    'an object that the map makes for each new key',
    `const made = new Map<string, Name>();
function nameOf(key: string): Name {
  let found = made.get(key);
  if (!found) { found = new Name('a'); made.set(key, found); }
  return found;
}
export function make(text: string): Name { return nameOf(same(JSON.parse(text))); }`,
  ],
  [
    'a map in a field',
    `export class Table {
  rows = new Map<string, string>();
  put(key: string): void { this.rows.set(key, 'a'); }
  find(key: string): Name { return new Name(this.rows.get(key) ?? ''); }
}
export function fill(table: Table, text: string): void { table.put(same(JSON.parse(text))); }`,
  ],
  [
    'a map that can be missing',
    `export class Table {
  rows?: Map<string, string>;
  put(key: string): void { this.rows ??= new Map<string, string>(); this.rows.set(key, 'a'); }
  find(): Name { return new Name(this.rows?.get('a') ?? ''); }
}
export function fill(table: Table, text: string): void { table.put(same(JSON.parse(text))); }`,
  ],
  [
    'a WeakMap',
    `const names = new WeakMap<object, string>();
export function find(text: string): Name {
  const key: object = same(JSON.parse(text));
  names.set(key, 'a');
  return new Name(names.get(key) ?? '');
}`,
  ],
])('verifies a reader with a value from %s', async (_, code) => {
  const { verified, messages } = await check(code);
  expect(messages).not.toContain('another type');
  expect(verified).toContain('Name.isText');
});

// The program of issue 3564.
test('verifies a class that gets its objects from a map with a key of an unknown type', async () => {
  const { verified, messages } = await check(`export class Spot {
  id: number;
  constructor(id: number) { this.id = id; }
}
export class Edge {
  from: Spot;
  constructor(from: Spot) { this.from = from; }
  /** @ensures Object.is(result, this.from.id) */
  start(): number { return this.from.id; }
}
const spots = new Map<string, Spot>();
function spotOf(key: string): Spot {
  let found = spots.get(key);
  if (!found) { found = new Spot(1); spots.set(key, found); }
  return found;
}
export function load(text: string): Edge { return new Edge(spotOf(same(JSON.parse(text)))); }`);
  expect(messages).not.toContain('another type');
  expect(verified).toContain('Edge.start');
});
