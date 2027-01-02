---
title: Arrays and collections
sidebar_label: Arrays and collections
---

# Arrays and collections

A function can read an array, use the common array methods and read a `Map`, a `Set` or a constant lookup table. Every read of `xs[i]` needs an index that is in bounds. The proofs assume dense arrays with the standard methods.

| Feature                                                                            | Status    | Notes                                                                                                                                                                 |
| ---------------------------------------------------------------------------------- | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Reading `xs[i]`                                                                    | Supported | With an index in bounds, or a [test for a missing element](#element-reads).                                                                                           |
| `map`, `filter`, `every`, `some`, `find`, `findIndex`, `findLast`, `findLastIndex` | Supported | With [inline arrow callbacks](../vts/collections.md#check-array-callbacks), or the name of a [function inside the function](functions.md#functions-inside-functions). |
| `includes`, `indexOf`, `lastIndexOf`, `slice`, `join`, array spread                | Supported | Only `indexOf` takes a start position. See [the rules](../vts/collections.md#search-copy-and-join-arrays).                                                            |
| `flatMap`                                                                          | Partial   | [Equal-length array literals or a split on a nonempty literal separator](../vts/collections.md#flatten-an-array-of-parts).                                            |
| `reduce`                                                                           | Partial   | Needs an initial value, and usually an [`invariant`](../vts/collections.md#fold-an-array-with-reduce).                                                                |
| Filling a preallocated array                                                       | Partial   | Follow `const out = Array(n)` immediately with a `for` loop that writes each position in order and fills all `n` positions.                                           |
| Building a local array with `push`                                                 | Partial   | Usually needs [loop invariants](../vts/collections.md#build-an-array-with-push).                                                                                      |
| Changing an array parameter                                                        | Partial   | [Scalar elements](#change-an-array-parameter) in TypeScript and JSDoc functions.                                                                                      |
| Arrays of objects                                                                  | Partial   | [Reads, searches and copies](#arrays-of-objects). Changes to an element are rejected.                                                                                 |
| Arrays with a fixed length                                                         | Partial   | [Types such as `readonly [number, number]`](#arrays-with-a-fixed-length), with scalar elements.                                                                       |
| `sort`, `toSorted`                                                                 | Partial   | On a new array, with [`(a, b) => a - b` or `(a, b) => b - a`](../vts/collections.md#sort-numbers).                                                                    |
| `concat`, `at`                                                                     | Partial   | [`a.concat(b)` for two named scalar arrays, and `xs.at(i)`](../vts/collections.md#search-copy-and-join-arrays).                                                       |
| Lookup tables in constants                                                         | Partial   | [`Set`, `Map`, objects and arrays of literals](#lookup-tables) in a top-level `const`.                                                                                |
| `Map` and `Set`                                                                    | Partial   | [Reads, updates and loops](#map-and-set). `forEach` is rejected, except for [one form on a `Map` field](../classes/fields.md#keep-a-map-or-a-set-in-a-field).         |
| Typed arrays                                                                       | Partial   | [Elements of a field of a class](../classes/fields.md#use-a-typed-array-in-a-field) and some [buffer patterns](#typed-arrays).                                        |

## Element reads

A read of `xs[i]` needs a proof that the index is in bounds. For an `i` of type `number`, the precondition `Number.isInteger(i) && 0 <= i && i < xs.length` is enough.

You can index a list of number or string literals directly, as in `[1, 2, 5][i % 3]`. The index must be in bounds.

The read needs no proof if the code tests the value for a missing scalar element: a comparison with `undefined`, `typeof xs[i]`, `!xs[i]`, `xs[i] ?? fallback` or `xs[i] || fallback`.

```ts
/** @ensures result === (n === 1 ? 'st' : 'th') */
export function suffix(n: number): string {
  const labels = ['th', 'st'];
  return labels[n] || labels[0];
}
```

**Limits.**

- `||` also takes the fallback for an element that is `''`, `0`, `NaN` or `0n`.
- `flags[i] || other` with boolean elements is a test, so the index must be in bounds. Write `flags[i] ?? false` if the element can be missing.
- The fallback is checked like any other expression, so its own reads need a valid index.
- In a class method, the index must always be in bounds.
- A top-level function whose result type allows `undefined` can return an element read directly or as one arm of a conditional.

## Change an array parameter

A top-level TypeScript or JSDoc function can assign to an element of a parameter declared as `number[]`, `bigint[]`, `string[]` or `boolean[]`. Each write needs an index in bounds. Check this JavaScript file with `vsc check --isolated`.

```js
/**
 * @param {number[]} xs
 * @param {int} i
 * @param {int} j
 * @requires 0 <= i && i < xs.length && 0 <= j && j < xs.length
 * @ensures Object.is(xs[i], old(xs[j])) && Object.is(xs[j], old(xs[i]))
 */
export function swap(xs, i, j) {
  const saved = xs[i];
  xs[i] = xs[j];
  xs[j] = saved;
}
```

Each `old` expression reads the array as it was at the call. `Object.is` handles `NaN` and distinguishes negative zero from positive zero. The body can also be the statement `[xs[i], xs[j]] = [xs[j], xs[i]];`.

To check both the writes and the return, declare the result type and use `result === out`. This also checks calls where the input and output are the same dense array. Saving the first element before the first write makes that case work.

```js
/**
 * @param {number[]} out
 * @param {readonly number[]} input
 * @returns {number[]}
 * @requires out.length === 2 && input.length === 2
 * @ensures Object.is(out[0], old(input[1]))
 * @ensures Object.is(out[1], old(input[0]))
 * @ensures result === out
 */
export function flip(out, input) {
  const first = input[0];
  out[0] = input[1];
  out[1] = first;
  return out;
}
```

Reading `input[0]` again in the second assignment would fail the second postcondition when the arrays coincide and the two entries differ. A `readonly` parameter still allows an alias to write through `out`. These declarations cover ordinary dense arrays. They exclude typed array rounding and separate views over shared storage.

- To append with `target.push(value)` or `target[target.length] = value`, prove `target.length < 4294967295` first.
- `values.reverse()` and `values.splice(start, count, ...items)` work as statements, and a contract can say where each element goes. Pass the new elements of `splice` as separate arguments.
- Returning an array parameter keeps its identity and its updates in the caller.
- Two required array parameters can refer to the same array. If `a === b`, their lengths are equal. Equal lengths alone do not establish identity.

**Limits.**

- The element type has no refinement such as `uint8`.
- The array that `splice` returns is unsupported. `sort`, `pop`, `shift` and the other methods that change an array are rejected on a parameter.

## Array results

A synchronous function can return a new array of numbers, strings, booleans or bigints. It needs no result annotation when TypeScript infers that array type, as in `return xs.slice(1)`. Declare the result for refinements and for [arrays with a fixed length](#arrays-with-a-fixed-length).

To reverse a copy, return `Array.from(values).reverse()`. The element at `i` of the copy is `values[values.length - 1 - i]`.

For a parameter `names: string | string[]`, `[names].flat().includes(name)` tests equality on a single string and membership on an array.

An array spread can select a fallback for an optional list with `??` or copy a fixed tuple field whose elements have the same scalar type.

### Nested array results

For a result declared as `T[][]`, the checker tracks the number of rows and their lengths, and leaves the element values unknown. Return a literal such as `[[x], []]` or build consecutive slices in a loop.

```ts
/**
 * @requires 1 <= size && size <= 1000
 * @ensures result.length <= xs.length
 */
export function chunk<T>(xs: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += size) {
    out.push(xs.slice(i, i + size));
  }
  return out;
}
```

**Limits.**

- The slice loop starts at zero and advances by a parameter or local of at least 1. Nothing stands between the declaration of the array and the final `return` except the loop.
- Declare the stride as an integer, such as `int`, for exact row counts and row lengths. With a plain `number`, a claim that needs them can be inconclusive.
- Calls that return nested arrays and [checked exports](../jsdoc.md#check-calls-at-run-time) of these functions are unsupported.

## Arrays of arrays

A function can read the scalars in a parameter such as `number[][]` or `readonly (readonly string[])[]`. State the length of the rows in the contract, because each index must be in bounds.

```ts
/**
 * @requires ring.length >= 1
 * @requires ring.every((point) => point.length === 2)
 * @ensures Object.is(result, ring[0][0])
 */
export function firstX(ring: number[][]): number {
  return ring[0][0];
}
```

- `const [x, y] = ring[i]` and `for (const [x, y] of ring)` name the elements of a row, and `const point = ring[i]` names the row.
- `every`, `some`, `find`, `findIndex`, `map`, `reduce` and the other methods for [arrays of objects](#arrays-of-objects) visit the rows.
- `ring[0] === ring[1]` compares two rows by identity.
- A call passes the whole array to a checked function with the same type of rows.
- Copy a row with `rows[0].slice()`. Use a literal or a named integer for the row index and prove it is in bounds.
- In a read-only function, an array of arrays in a parameter field exposes the number of rows and their lengths, including in a `some` callback.
- A private constant array of numeric pairs supports a column projection such as `zones.map(([, to]) => to)` when all uses select a column and no row can escape.
- For a required parameter of type `unknown[][]` or an array of rows of records, the checker exposes the outer length and the length of each row. Individual cell reads are unsupported for these types.

**Limits.**

- The function can only read the array and its rows.
- Returning or passing the original row and calling methods such as `ring[0].every` are unsupported. Read its elements by index or copy the row.
- The numbers have the type `number` or `int`, not a range such as `uint8`, and no element can be `null` or `undefined`.
- Unsupported: an array literal of arrays as an argument, three levels of arrays, and an array of arrays in a class method or a function that [changes an object](../vts/records.md#change-a-record).
- [Checked exports](../jsdoc.md#check-calls-at-run-time) reject such a parameter.

## Arrays of one type or another

A parameter can be a union of arrays, such as `number[] | number[][]` or `string[] | number[]`. All elements of one array are of one kind, so a test of one element decides the type.

```ts
export function isFlat(rows: number[] | number[][]): rows is number[] {
  return rows.length === 0 || !Array.isArray(rows[0]);
}
```

**Limits.**

- The elements are numbers, strings, booleans, bigints or arrays, and each member of the union has another kind of element.
- Test an element before you use it, as for an [array of any values](values.md#arrays-of-any-values). The contents of an inner array are unknown.
- Such a parameter cannot be optional or `null`, and the function can only read it.

## Arrays of objects

A function can [read fields of the elements, search, and use `filter`, `slice`, `map` and `toSorted` by a number field](../vts/collections.md#read-an-array-of-records).

- `===` compares two elements by identity.
- The elements can have a tagged union as their type.
- A field of [an object parameter](../vts/records.md#read-an-array-in-a-field) or [a result](../vts/records.md#return-an-object-with-an-array) can hold such an array.
- [Class methods](../classes/fields.md#read-an-array-of-objects-in-a-method) read them in parameters and in fields of `this`.

**Limits.**

- A function can read a required scalar list inside an element of a record array parameter, as in `orders[i].tags[j]`, when it checks both lengths. For a list of objects, only its length is available. After `const all = [order, ...orders]`, `all[0].items.length` gives the length of `order.items` when `order` has the same type as the elements of `orders`.
- Support for object spreads and changes to elements is limited. See [#598](https://github.com/bhouston/verifyscript/issues/598).
- An assertion that repeats the type, as in `return xs[0] as Item`, still requires a proof that the element exists.

## Optional array methods

When `items` can be `null` or `undefined`, a chain such as `items?.filter((item) => item.active).length` is `undefined` for a missing array, and the callback runs only when the array is there.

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

In `items?.filter((item) => item.id > 0n)?.slice(1) || []`, the chain gives an array or `undefined`. An array is truthy, so `||` and `??` choose the same branch. A scalar such as `length` can be zero, so there `||` and `??` differ.

## Spread into Math.min and Math.max

`Math.min` and `Math.max` accept one spread of a numeric array of any length, also between other arguments.

```ts
/** @ensures values.every((value) => Number.isNaN(result) || result <= value) */
export function smallest(values: readonly number[]): number {
  return Math.min(...values);
}
```

- The result is one of the arguments, and none of them is less, or greater for `Math.max`. `-0` counts as less than `0`.
- If an argument is NaN, so is the result. Require `values.every((value) => !Number.isNaN(value))` to rule that out.
- An empty array gives `Infinity` for `Math.min` and `-Infinity` for `Math.max`. For an integer result, prove that the array is not empty or add a fixed argument, as in `Math.max(0, ...xs)`.
- An argument after the spread cannot call a function. If the spread calls one, as in `...xs.map(f)`, only a literal number can follow it.
- A JavaScript engine may throw a `RangeError` for a very long argument list. The proof does not cover that. Use a loop if it can happen.

## Collect match lengths

`Array.from` can take a string match iterator and an inline arrow that reads the length of each whole match. Use a global regular expression literal that cannot match the empty string.

```ts
/**
 * @requires s.length <= 8
 * @ensures result >= 0 && result <= s.length
 */
function longest(s: string): number {
  return Math.max(0, ...Array.from(s.matchAll(/a+/g), (m) => m[0].length));
}
```

The first three lengths are exact. Later matches have bounds only.

## Test an array iterator

A function can ask whether an array is empty through its iterator. Read `.done` directly on the result of `next()`.

```ts
/** @ensures result === (values.length === 0) */
export function isEmpty(values: readonly number[]): boolean {
  const iterator = values[Symbol.iterator]();
  return iterator.next().done === true;
}
```

The function cannot pass the iterator on, use it in a nested function or read `.value`. To visit all the elements, use `for...of`.

A rest parameter of type `Array<Iterator<T>>` counts the iterators passed to the function. A function can also return `values.values()` as an opaque `IteratorObject`. Neither operation consumes an iterator or establishes how many values it can produce.

## `Map` and `Set`

A function can use `has`, `size`, `get(k) ?? fallback` and [updates to a local](../vts/collections.md#use-map-and-set) or to a [field of a class](../classes/fields.md#keep-a-map-or-a-set-in-a-field).

- `for...of` and spreads work over a [local](../vts/collections.md#visit-a-local-map-or-set), in an unknown order, and over a [`Set` parameter](../vts/collections.md#read-a-set-parameter) or a [`Map` parameter](../vts/collections.md#read-a-map-parameter).
- The type can have a name without type parameters, as in `type Counts = ReadonlyMap<string, number>`.
- The values of a `Map` parameter, or of one in a field, can be [objects](../vts/collections.md#read-a-map-with-objects).
- A grouping function can return a new `Map<string, T[]>`. In one `for...of` pass, bind the result of `get` to a constant. If it is `undefined`, set the key to a new array with one element. Otherwise push the item through that constant. The contract can read `size` and `has`.

**Limits.**

- `forEach` is rejected on a parameter and on a local collection. Use `for...of`.
- Checked code cannot call a function that returns such a `Map` of arrays, or read the arrays in it.

## Lookup tables

A function can read a table that a top-level `const` lists in full, and the proof uses the contents.

On a nonempty constant list of string literals, `some` and `every` check the callback in order. They stop at the first entry that decides the result. Use this form outside other callbacks.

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

| Table                             | Reads                                                             |
| --------------------------------- | ----------------------------------------------------------------- |
| `new Set([10, 13])`               | `T.has(x)`                                                        |
| `new Map([['a', 1], ['b', 2]])`   | `T.has(k)` and `T.get(k)`                                         |
| `{ small: 1, large: 2 }`          | `T.small`, `T[k]`, `k in T` and `Object.hasOwn(T, k)`             |
| `[2, 3, 5]`, also with `as const` | `T.includes(x)`, `T[i]`, `T.length` and, for strings, `T.join(s)` |

**Read an object with a string key carefully.** TypeScript says that `SIZES[name]` is a `number`, but it is `undefined` for a missing key and a function for an inherited name such as `'toString'`. `name in SIZES` is true for an inherited name too. For a key of type `string`, test `Object.hasOwn(SIZES, name)` first, require it with `@requires`, or use a `Map`. A parameter `k: 'small' | 'large'` or `k: keyof typeof T` [has one of the listed values](values.md#literal-types), so the key is there.

- A lookup with a variable index preserves the kind of each value, so a list can contain both `1` and `"1"`.
- `has`, `get` and `includes` find `NaN` and treat `0` and `-0` as equal. If a key occurs twice, the last one counts.
- An object can copy earlier constant objects of its file, as in `Object.freeze({ ...BASE, digits: 2 })`.
- An object key can be computed from a safe integer literal or a `const` with one, as in `{ [ZIP]: 16 }`.
- `T.name` can be the [default of a parameter](functions.md#parameter-defaults).
- In JavaScript, an object that is read with a string needs a type, such as `/** @type {Record<string, number>} */`.

### Tables of functions

An object can hold arrow functions. A call through a key runs the function that the key names.

```ts
const checks = {
  DE: (text: string) => text.length === 5,
  CH: (text: string) => text.length === 4,
};

/** @ensures !result || text.length === (country === 'DE' ? 5 : 4) */
export function isPostalCode(text: string, country: 'DE' | 'CH'): boolean {
  return checks[country](text);
}
```

The proof uses the body of each function, with the limits of [a function inside a function](functions.md#functions-inside-functions). The key must name a function of the table. For a key of type `string`, wrap the table in `Object.freeze`, and require or test the names.

Two searches over a private top-level array are also supported, and the table can be used for nothing else. For up to 16 arrow functions, write `for (const pass of passes) { if (pass(a) === pass(b)) return true; }`. For pairs of a string and a regular expression without the flags `g` and `y`, write `for (const [name, pattern] of kinds) { if (pattern.test(text)) return name; }`.

### Defaults for an options object

An object with defaults can stand in for an options parameter that is missing.

```ts
const DEFAULTS = { separator: ', ', digits: 3 };

/** @ensures result === (options?.separator ?? ', ') */
export function separatorOf(options?: { separator?: string; digits?: number }): string {
  const { separator = DEFAULTS.separator } = options ?? DEFAULTS;
  return separator;
}
```

A default replaces only `undefined`, so an empty string or a `null` stays. The pattern names each scalar field, without rest elements, nested patterns or computed keys. `const chosen = options ?? DEFAULTS` passes the table on, which makes its contents unknown.

### Limits of a table

- Keys and values are literals or other [constant expressions](files.md#imports-and-exports), and there are at most 256 entries. A large table takes the solver longer.
- All keys of a table need one type, and so do all values. Only an object whose fields are read by name, as in `T.small`, can mix them.
- Code that can change the table or pass it on, such as `T.add(3)`, `T.a = 5`, `const alias = T`, `use(T)` or an `export`, makes the contents unknown. The error names that line.
- `Object.freeze({ small: 1 })` and `Object.freeze([2, 3])` allow all of these, including the export. `Object.freeze` does not protect a `Set` or a `Map`, so do not export those.
- Rejected in a table: a getter, a method, `__proto__`, a spread of anything but an earlier object table of the file, a table built from another array, as in `new Set(OTHER)`, and `null` or `undefined` as entries.
- Writing to a value, as in `T[k][m] = v`, is always rejected.
- With `--isolated`, every entry is a literal and no function, and no text contains `$` or an escape such as `\n`. Methods of a class in a TypeScript file cannot read a table.
- Another package cannot use a contract that reads a table.

## Arrays with a fixed length

A parameter or a result can be an array whose type lists each element.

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

- Each element has its own scalar type: a number, a bigint, a boolean, a string, a [literal union](values.md#literal-types) or a [union of them](values.md#unions-of-scalar-types), also with `null` and `undefined`.
- A function can read by a literal index, write `const [min, max] = range`, read `range.length`, pass the array to a function that takes the same type, and return a parameter, a call or a new array such as `[a, b]`.
- Such an array can be a field of an object, as in `match.range[1]`, or an element of another array, as in `ranges.some(([min, max]) => min > max)` and `for (const [min, max] of ranges)`.
- A union of such types with different lengths works. Test `box.length === 6` before you read `box[4]`.
- A function without a declared result can return `[x, 0] as const`.
- A tuple result can include a plain record or a record with `undefined`. Check `result[1] !== undefined` before using `result[1].type`.
- A tuple result can return named arrays, including `[T[], T[]]`. Return fresh arrays for any positions a caller can change.
- An array of functions can be a parameter when the function reads only its length. A tuple result such as `[boolean, () => void]` can contain an inline arrow. Skip it when reading the tuple.
- In JavaScript, a numeric tuple parameter can return a mapped tuple with the same length using `return /** @type {[number, number]} */ (v.map(c => c * 2))`. Write a single-parameter arrow with an expression body.

**Limits.**

- Rejected types: a union with two members of the same length, optional elements or a rest element, and elements that are dates. Object and array elements are supported only in results.
- A function that changes no element cannot use `range[i]`, `[...range]`, a map with an index argument, `for...of` or `===` on the array, or pass it where a `readonly number[]` is expected.
- [A function that assigns to an element](../vts/records.md#change-a-record), as in `range[0] = 0`, can also use a calculated index if all elements have one type. It cannot be async, and it cannot also take another array or an object with one, because both could be the same array.
- Not supported: a pattern as a parameter, class methods, such an array as the whole result of a function checked with `--isolated`, functions with `@trusted` or of a package, and [runtime checks](../jsdoc.md#check-calls-at-run-time).

## Typed arrays

Methods can [read and write the elements of a typed array in a field](../classes/fields.md#use-a-typed-array-in-a-field). Some [buffer patterns](../api.md#strided-writes-in-isolated-javascript) are supported. A function can also use a typed array parameter:

- A read needs an index in bounds, with the same exceptions as for an [array of numbers](#element-reads). A `Uint8Array` read gives an integer from 0 to 255. A `Float32Array` or `Float64Array` read can give `NaN`.
- A function can read `length` and elements and use `every`, `some` and `for...of` on numeric typed array parameters. It can pass bytes to a checked function with a `Uint8Array` parameter, including in safe-integer mode. The type can also be `Uint8Array | readonly number[]`.
- A `Uint8Array` parameter accepts `reduceRight((word, byte) => (word << 8) | byte, 0)`. Use a two-parameter inline arrow and an initial value. The checker can prove an integer result for bitwise steps.
- A `let` can start with a named typed array and be assigned another view of the same kind. Reading or writing through the local uses the selected view.
- A function can read a numeric typed array field of a record parameter, write to its elements and use a fallback such as `table.bits[i] ?? 0`. Test an optional field against `undefined` before reading it. A `const` object pattern can bind required typed array and scalar fields.
- A function that writes to a typed array or creates one can return a fresh record with required scalar and typed array fields. Give each field once, without a spread.
- A function can write to an element, make an array with `new Uint8Array(length)` and return one, also of the other kinds of numbers. A write needs an index in bounds and converts the number as at run time.
- `bytes.fill(value, start, end)` and `bytes.set(source, offset)` work as statements. `bytes.slice(start, end)` and `new Uint8Array(source)` need a `const` or a `return`. A source is an array literal or a typed array of the same kind.
- `at`, `includes`, `indexOf`, `byteLength` and `byteOffset` use the contracts of the [es pack](../contracts.md). For `Uint8Array`, `Int8Array` and `Uint8ClampedArray`, `byteLength` equals `length`. A function with one of these operations cannot use `every` or `some`, or pass the array on.

A typed array read or write can advance a cursor field, as in `this.bytes[this.position++] = byte`. To handle missing elements, use `const value = this.bytes[this.position++]` and then `return value ?? 0`. The access uses the old position. For `return bytes[cursor.value++]!`, show that the old index is an integer in bounds.

**Limits.**

- VerifyScript rejects a Node.js `Buffer` argument for a `Uint8Array` parameter, although TypeScript allows it. `Buffer.slice` shares the original memory, while `Uint8Array.slice` copies it.
- Unchecked callers can still pass a `Buffer`. To be safe with one, prove that each `fill` position is between zero and the length, and copy with `new Uint8Array(bytes.subarray(start, end))` instead of `slice`.
- A function can return a slice of a parameter directly when no checked caller uses it. A checked caller could observe the difference between a copy and a shared view.
- A `subarray` can be the immediate source of a copy or `set`, a local constant or a return value. Its elements share storage with the original array. Two calls to `new Uint8Array(buffer)` with the same `ArrayBuffer` parameter also share their elements. Constructor offsets and variable arrays of numbers are unsupported.
- A parameter can be a union of numeric typed arrays, optional or nullable when the function tests for absence and reads only the length.
- A function can return a typed array or `null`. A checked caller cannot yet use that nullable result.
- A function can return an array literal of named typed arrays, or choose between allocations of different types such as `Uint16Array` and `Uint32Array`. For these results the contract can read `length` only, and calls from checked functions are unsupported.
- An async or recursive function cannot return a typed array.
- The proof assumes that nothing deletes or redefines `length`.
