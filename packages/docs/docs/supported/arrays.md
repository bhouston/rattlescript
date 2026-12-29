---
title: Arrays and collections
sidebar_label: Arrays and collections
---

# Arrays and collections

Which array methods, `Map` and `Set` operations and lookup tables are supported. This page is part of [Will it work on my code?](../supported.md), which has the index of all features.

| Feature                                                                            | Status      | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ---------------------------------------------------------------------------------- | ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Reading `xs[i]`                                                                    | Supported   | A direct test against `undefined`, `!xs[i]` or `xs[i] ?? fallback` admits a missing scalar element. A `const` can hold the read until this test. Other reads still need an in-bounds index. This assumes a dense array with no custom numeric properties outside its range or on its prototype. Negative and fractional indices give `undefined`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `map`, `filter`, `every`, `some`, `find`, `findIndex`, `findLast`, `findLastIndex` | Supported   | With [inline arrow callbacks](../vts/collections.md#check-array-callbacks), or the name of a [function inside the function](functions.md#functions-inside-functions).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `includes`, `indexOf`, `slice`, `join`, array spread                               | Supported   | Without a start position for a search. See [the rules](../vts/collections.md#search-copy-and-join-arrays).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `flatMap`                                                                          | Partial     | [Fixed-length array literals or a split on a nonempty literal separator](../vts/collections.md#flatten-an-array-of-parts) in executable code.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `reduce`                                                                           | Partial     | Needs an initial value, and usually an [`invariant`](../vts/collections.md#fold-an-array-with-reduce).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Building a local array with `push`                                                 | Partial     | Usually needs [loop invariants](../vts/collections.md#build-an-array-with-push).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Arrays of objects                                                                  | Partial     | In functions, with [reads of fields, searches, `filter`, `slice`, `map` and `toSorted` by a number field](../vts/collections.md#read-an-array-of-records). A new array, a local array with `push`, an object literal, a `let` or a result can hold elements and new objects, and `===` compares two elements by identity. The elements can have a tagged union as their type. A field of [an object parameter](../vts/records.md#read-an-array-in-a-field) or [a result](../vts/records.md#return-an-object-with-an-array) can hold one. [Class methods](../classes/fields.md#read-an-array-of-objects-in-a-method) read them in parameters and in fields of `this`. Functions read only the length of arrays in an element. Spread of an object, and changes to an element or, in a method, to such an array are rejected. Tracked in [#598](https://github.com/bhouston/verifyscript/issues/598). |
| Arrays with a fixed length                                                         | Partial     | [Parameters and results](#arrays-with-a-fixed-length) of functions, such as `readonly [number, number]`, with scalar elements.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Changing an array parameter                                                        | Unsupported | `Array parameter xs is changed here`. Read `number[]` freely, but build a new array to return.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `sort`, `concat` and others                                                        | Unsupported | Use spread instead of `concat`. `toSorted` and `at` work on [arrays of objects](../vts/collections.md#read-an-array-of-records) only.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Lookup tables in constants                                                         | Partial     | [`Set`, `Map`, objects and arrays of literals](#lookup-tables) in a top-level `const`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `Map` and `Set`                                                                    | Partial     | `has`, `size`, `get(k) ?? fallback` and [updates to a local](../vts/collections.md#use-map-and-set) or to a [field of a class](../classes/fields.md#keep-a-map-or-a-set-in-a-field). `for...of` and spreads over a [local](../vts/collections.md#visit-a-local-map-or-set), in an unknown order, and over a [`Set`](../vts/collections.md#read-a-set-parameter) or [`Map` parameter](../vts/collections.md#read-a-map-parameter). `forEach` is rejected.                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Typed arrays                                                                       | Partial     | Some [specific buffer patterns](../api.md#strided-writes-in-isolated-javascript). A read from a `Uint8Array` parameter needs a proof that the index is in bounds. Assignments to another array’s length do not replace the typed array’s length getter. Deleting or redefining `length` may invalidate the check.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

A synchronous function can return a new array of numbers, strings, booleans or bigints without a result annotation when TypeScript infers that array type. For example, `return xs.slice(1)` gives a new array. Declare the result explicitly for refinements and tuples.

When returning an object from an array, an assertion that repeats its type, as in `return xs[0] as Item`, still requires a proof that the element exists.

## Optional array methods

When `items` can be `null` or `undefined`, `items?.filter(item => item.active).length` is `undefined` for either missing value. The callback runs only when the array is present. VerifyScript can infer the fields of an object returned by `map` in the same kind of chain.

```ts
interface Item {
  readonly id: bigint;
}

/** @ensures result === (items?.length ?? 0) */
export function count(items?: readonly Item[] | null): number {
  const copies = items?.map((item) => ({ id: item.id }));
  return copies?.length ?? 0;
}
```

In `items?.filter(item => item.id > 0n)?.slice(1) || []`, a successful filter always returns an array. Even an empty array is truthy, so `||` and `??` choose the same branch here. That rule does not apply to a scalar such as `length`, which can be zero.

## Arrays with a fixed length

A parameter or a result can be an array whose type lists each element, also beside `null` and `undefined`:

```ts
type Range = readonly [min: number, max: number];

/** @ensures result === (range[0] > range[1]) */
export function isFlipped(range: Range): boolean {
  const [min, max] = range;
  return min > max;
}

/** @ensures Object.is(result[0], range[1]) && Object.is(result[1], range[0]) */
export function flip(range: Range): Range {
  return [range[1], range[0]];
}
```

- Each element has its own type: a number, a bigint, a boolean, a string, a [literal union](values.md#literal-types) or a [union of them](values.md#unions-of-scalar-types), also with `null` and `undefined`.
- Supported are a read by a literal index, `const [min, max] = range`, `range.length`, `range?.length`, `const other = range`, a call that takes the same type, and `return` of a parameter, of a call or of a new array such as `[a, b]`.
- `const pair: [number, number] = [a, b]` is an [array of numbers](../vts/collections.md#check-array-callbacks). It can be passed and returned as an array with a fixed length if the function does not change it.
- Unsupported are other uses of such a parameter or result, such as `range[i]`, `[...range]`, `const [min, max] = range ?? [0, 1]`, `range.map(f)`, `for...of`, `===`, and a call that takes a `readonly number[]`. Read the elements by their index.
- Unsupported are types with optional elements or a rest element, elements that are objects, arrays or dates, such an array in a field of an object or as an element of another array, a pattern as a parameter, class methods, results of functions checked with `--isolated`, functions with `@trusted` or of a package, and [runtime checks](../jsdoc.md#check-calls-at-run-time).

## Lookup tables

A function can read a table that a top-level `const` lists in full. The contents count in the proof:

```ts
const NEWLINES = new Set([10, 13]);
const SIZES: Readonly<Record<string, number>> = { small: 1, large: 2 };
const ESCAPES = new Map([
  ['&', '&amp;'],
  ['<', '&lt;'],
]);

/** @ensures result === (code === 10 || code === 13) */
export function isNewline(code: number): boolean {
  return NEWLINES.has(code);
}

/** @ensures 0 <= result && result <= 2 */
export function size(name: string): number {
  return Object.hasOwn(SIZES, name) ? SIZES[name] : 0;
}

/** @ensures char === '&' || char === '<' || result === char */
export function escapeChar(char: string): string {
  return ESCAPES.get(char) ?? char;
}
```

| Table                             | Reads                                                 |
| --------------------------------- | ----------------------------------------------------- |
| `new Set([10, 13])`               | `T.has(x)`                                            |
| `new Map([['a', 1], ['b', 2]])`   | `T.has(k)` and `T.get(k)`                             |
| `{ small: 1, large: 2 }`          | `T.small`, `T[k]`, `k in T` and `Object.hasOwn(T, k)` |
| `[2, 3, 5]`, also with `as const` | `T.includes(x)`, `T[i]` and `T.length`                |

- **Entries.** Keys and values are literals or other [constant expressions](files.md#imports-and-exports), and there are at most 128 entries. Every read becomes a comparison with each entry, so a large table takes the solver longer. Object keys may be computed from a safe integer literal or a `const` initialized to one, including a constant imported from the project, as in `{ [ZIP]: 16 }`. A spread, any other computed name, a getter, a method, `__proto__` and a table built from another array, as in `new Set(OTHER)`, are rejected. So are `null`, `undefined` and a unary `+` as entries. All keys of a table need one type, and so do all values. Only an object whose fields are read by name, as in `T.small`, can mix them.
- **Changes.** Code in the file can read the table. Code that can change it or pass it on, such as `T.add(3)`, `T.a = 5`, `const alias = T` or `use(T)`, makes the contents unknown, and the error names that line. So does an `export`. `Object.freeze({ small: 1 })` and `Object.freeze([2, 3])` allow all of this. They do not protect a `Set` or a `Map`, so do not export those. Writing to a value, as in `T[k][m] = v`, is always rejected, because `T['__proto__']` is the prototype of every object.
- **Missing keys.** TypeScript says that `SIZES[name]` is a `number`, but it is `undefined` for a missing key. The proof uses the real value: compare it, write `SIZES[k] ?? 0`, or prove that the key is there. A parameter `k: 'small' | 'large'` or `k: keyof typeof T` [has one of the listed values](values.md#literal-types), so the key is there. For a parameter of type `string`, write `@requires Object.hasOwn(SIZES, k)`.
- **Names such as `toString`.** Every object inherits members from `Object.prototype`, so `SIZES[name] ?? 0` gives a function for `'toString'`. For an unknown string, ask `Object.hasOwn(SIZES, name)` first, require it with `@requires`, or use a `Map`. A number as a key needs none of this. `name in SIZES` is true for inherited names too.
- **Equality.** `has`, `get` and `includes` find `NaN` and treat `0` and `-0` as equal. If a key occurs twice, the last one counts.
- **JavaScript.** An object that is read with a string needs a type, such as `/** @type {Record<string, number>} */`.
- **`--isolated`.** Tables work in functions and class methods if every entry is a literal. A function cannot read a table with `$` or an escape such as `\n` in its text. Methods of a class in a TypeScript file cannot read a table.
- **Packages.** Another package cannot use a contract that reads a table.
