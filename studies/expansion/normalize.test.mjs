import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { normalize } from './normalize.mjs';

function check(input, names) {
  const root = mkdtempSync(join(tmpdir(), 'verified-record-'));
  try {
    const file = 'data.ts',
      path = join(root, file);
    writeFileSync(path, input);
    writeFileSync(
      join(root, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: {
          types: [],
          skipLibCheck: true,
          strict: true,
          exactOptionalPropertyTypes: true,
          noUncheckedIndexedAccess: true,
        },
      }),
    );
    const { edits, revised } = normalize(
      root,
      'tsconfig.json',
      names.map((name) => ({ file, name })),
    );
    expect(readFileSync(path, 'utf8')).toBe(input);
    return { edits, text: revised.get(path) };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('expand the complete input record and matching result without writing to disk', () => {
  const { edits, text } = check(
    `type Item = { readonly id: string; readonly ready?: boolean | undefined; readonly flags: readonly string[] };
 export function first(items: readonly Item[]): Item | null { return items[0] ?? null; }
 export function label(input: Pick<Item,"id"> & {readonly name: string}):string {return input.name || input.id;}
 export function other(input: Item) { return input.id; }`,
    ['first', 'label'],
  );
  expect(edits.map((e) => e.name)).toEqual(['first', 'first', 'label']);
  expect(edits[0].text).toContain('readonly ready?: boolean | undefined');
  expect(edits[0].text).toContain('readonly flags: readonly string[]');
  expect(edits[0].text).toBe(edits[1].text);
  expect(text).toContain('return items[0] ?? null;');
  expect(text).toContain('other(input: Item)');
});

test('reject declarations whose behavior or complete domain is lost in a field list', () => {
  const types = [
    'Mutable',
    'Getter',
    "Pick<Getter,'n'>",
    'Callable',
    'MapLike',
    'Private',
    'Brand',
    'Opaque',
    'Mixed',
    'Constructor',
    'Nested',
    'Removed',
  ];
  const { edits } = check(
    `
 type Mutable = {n:number};
 type Getter = {get n():number};
 type Row = {readonly n:number};
 type Callable = Row & (()=>number);
 type MapLike = {readonly [key:string]:number};
 class Private {private x=0;readonly n=0;}
 declare const tag:unique symbol;
 type Brand=Row & {readonly [tag]:true};
 type Opaque={readonly n:any};
 type Mixed=Row | {readonly n:string};
 type Constructor=Row & (new()=>Row);
 type Nested={readonly n:Row};
 type Removed={-readonly [K in keyof Row]:Row[K]};
 ${types.map((t, i) => `export function f${i}(input:${t}){return input.n;}`).join('\n')}`,
    types.map((_, i) => 'f' + i),
  );
  expect(edits).toEqual([]);
});
