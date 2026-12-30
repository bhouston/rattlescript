import { resolve } from 'node:path';
import ts from 'typescript';
import { expect, test } from 'vitest';
import { approvals, loadLibraries } from '../packages/core/src/library.js';

function load(text: string) {
  return loadLibraries([ts.createSourceFile('custom.d.ts', text, ts.ScriptTarget.ES2022, true)]);
}

test('approved contracts are packs, packages, ambient modules or files', () => {
  for (const name of ['./custom.txt', '/custom', '../acme', '@acme', '@/acme', 'two words', '', 'a\\b'])
    expect(() => approvals([name]), name).toThrow(
      'Expected es, dom, node, a package name or the path of a .d.ts or source file',
    );
  const names = ['acme', '@acme/math', 'acme/math', 'node:crypto'];
  expect([...approvals(names)]).toEqual(names);
  // A file with trusted functions, or the package of this name.
  expect([...approvals(['big.js', './a.ts'])]).toEqual(['big.js', resolve('big.js'), './a.ts', resolve('a.ts')]);
  expect([...approvals(['./a.d.ts', './b.d.mts'])]).toEqual([resolve('a.d.ts'), resolve('b.d.mts')]);
  expect([...approvals(['node'])]).toContainEqual(expect.stringMatching(/node.index\.d\.ts$/));
});

test.each([
  ['', 'Empty contract pack'],
  ['interface Empty {}', 'Expected an ambient interface with members'],
  ['interface A { readonly x: int }\ninterface A { readonly y: int }', 'Duplicate interface A'],
  ['interface A { readonly x?: int }', 'Expected a required field or method'],
  ['interface A { readonly x: int; readonly x: int }', 'Duplicate member x'],
  ['interface A { a: A }', 'Expected readonly object field without range tags'],
  ['interface A {\n/** @range 0 1 */ readonly a: A }', 'Expected readonly object field without range tags'],
  ['interface A { readonly a: A; readonly a: int }', 'Duplicate member a'],
  ['interface A { readonly a: A[] }', 'Expected a numeric, boolean, string or library object field, or a read method'],
  ['interface A { readonly a: B }', 'Expected a numeric, boolean, string or library object field, or a read method'],
  [
    'interface A { readonly a: null | A }',
    'Expected a numeric, boolean, string or library object field, or a read method',
  ],
  [
    'interface A { readonly a: A | null | undefined }',
    'Expected a numeric, boolean, string or library object field, or a read method',
  ],
  ['interface A { a(): A }', 'Expected a numeric, boolean, string or library object field, or a read method'],
  [
    'interface A { readonly m: Math }\ninterface Math {\n/** @intrinsic */ abs(x:number):number }',
    'Expected a numeric, boolean, string or library object field, or a read method',
  ],
  [
    'interface A { readonly x: symbol }',
    'Expected a numeric, boolean, string or library object field, or a read method',
  ],
  ['interface A { x: string }', 'Expected readonly string field without range tags'],
  ['interface A {\n/** @range 0 1 */ readonly x: string }', 'Expected readonly string field without range tags'],
  ['interface A { on: boolean }', 'Expected readonly boolean field without range tags'],
  ['interface A {\n/** @range 0 1 */ readonly on: boolean }', 'Expected readonly boolean field without range tags'],
  ['interface A { on(): boolean }', 'Expected a numeric, boolean, string or library object field, or a read method'],
  [
    'interface A { readonly on: boolean | undefined }',
    'Expected a numeric, boolean, string or library object field, or a read method',
  ],
  ['interface A { readonly x: number }', 'Expected @range min max'],
  ['/** @elements 3 */ interface A { readonly length: int }', 'Expected @elements min max'],
  ['/** @elements 3 2 */ interface A { readonly length: int }', 'Invalid element range'],
  [
    '/** @elements 0 1 */ interface A { readonly [i:number]:number }',
    'Indexed reads require a nonnegative length field',
  ],
  [
    '/** @elements -128 127 */ interface A {\n/** @reads 1 @range 0 255 @encoding le */ read(i:number):number }',
    'Encoded reads require unsigned byte elements',
  ],
  ['interface A { get x(): int; get x(): int }', 'Duplicate member x'],
  ['interface A { get x(): int; readonly x: int }', 'Duplicate member x'],
  ['interface A { readonly x: int; set x(value: int) }', 'Duplicate member x'],
  ['interface A { get x(): void }', 'Expected a type for the value that a read gives'],
  ['interface A { get x(): symbol }', 'Expected a scalar or void return type'],
  ['interface A { set x(value?: int) }', 'Expected one required parameter'],
  ['interface A { set x(a: int, b: int) }', 'Expected one required parameter'],
  ['interface A {\n/** @ensures this.x === value */ set x(value: float64) }', 'Expected get for the same field'],
  [
    'interface A { get x(): int;\n/** @ensures this.x === value */ set x(value: int) }',
    'With @ensures on set, get can only have the type float64, boolean, string or a floating alias',
  ],
  ['interface A {\n/** @ensures 1 > 0 */ x(): void }', 'Void methods only support @requires'],
])('rejects invalid contract declarations: %s', (source, reason) => {
  expect(() => load(source)).toThrow(reason);
});

test.each(['max<T>(x:number,y:number):number', 'min(x:number,y:number):boolean', 'max(x:number,y?:number):number'])(
  'rejects incompatible Math intrinsic %s',
  (signature) => {
    expect(() => load('interface Math {\n/** @intrinsic */ ' + signature + ' }')).toThrow('Invalid Math intrinsic');
  },
);

test('accepts a binary Math intrinsic with two required numeric arguments', () => {
  const math = load('interface Math {\n/** @intrinsic */ max(x:number,y:number):number }').get('Math');
  expect(math?.intrinsics).toEqual(new Set(['max']));
});

test('rejects numeric aliases used as interface names', () => {
  expect(() => load('interface uint8 { readonly x: int }')).toThrow('Reserved numeric type uint8');
});

test.each(['-1 255', '0 256'])('rejects a declared element range wider than uint8: %s', (range) => {
  expect(() => load(`/** @elements ${range} */ interface Bytes { readonly [i:number]:uint8 }`)).toThrow(
    'Element range exceeds declared type',
  );
});

test('preserves a narrower explicit element range on a numeric index signature', () => {
  const bytes = load(
    '/** @elements 1 128 */ interface Bytes { readonly length:NonNegativeInteger; readonly [i:number]:uint8 }',
  );
  expect(bytes.get('Bytes')?.elements).toEqual({ min: 1, max: 128 });
});

test.each([
  ['x ? true : false', 'Expected boolean, got number'],
  ['x ** 2 > 0', 'Unsupported binary operator'],
  ['true + false', 'Invalid operands for +'],
  ['x && x', 'Expected a boolean @requires expression'],
  ['x / 2 === 0', 'Unsupported division or remainder on numbers. Use bigint'],
])('rejects invalid scalar expressions in pack contracts: %s', (predicate, reason) => {
  expect(() =>
    load(`interface Sensor {
    /** @requires ${predicate} */
    sample(x:number):number
  }`),
  ).toThrow(reason);
});

test('rejects floating remainder with a divisor that is not a positive literal', () => {
  expect(() =>
    load(`interface Sensor {
    /** @requires x % -2 === 0 */
    sample(x:float64):float64
  }`),
  ).toThrow('Unsupported float64 remainder');
});

test('a field can hold an object of any interface in the pack or an earlier one', () => {
  const pack = load('interface A { readonly b: B; readonly a: A }\ninterface B { readonly n: int }');
  expect(pack.get('A')!.objects).toEqual(
    new Map([
      ['b', { type: 'B' }],
      ['a', { type: 'A' }],
    ]),
  );
  const later = ts.createSourceFile('c.d.ts', 'interface C { readonly b: B }', ts.ScriptTarget.ES2022, true);
  expect(loadLibraries([later], pack).get('C')!.objects).toEqual(new Map([['b', { type: 'B' }]]));
});

test('a field of any supported type can be null', () => {
  const text = `interface A {
    readonly a: A | null; readonly s: string | null; readonly b: boolean | null; readonly f: float64 | null;
    /** @range 1 3 */ readonly n: uint8 | null
  }`;
  const lib = load(text).get('A')!;
  expect(lib.objects.get('a')).toEqual({ type: 'A', nullable: true });
  expect([...lib.fields.values()].map((f) => [f.sort, f.nullable, f.range])).toEqual([
    ['string', true, undefined],
    ['boolean', true, undefined],
    ['float64', true, undefined],
    ['number', true, { min: 1, max: 3 }],
  ]);
});
