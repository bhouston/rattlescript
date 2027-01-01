---
title: Arrays and collections
sidebar_label: Arrays and collections
---

# Arrays and collections

A local copy such as `var keys = xs.slice()` or `let keys = xs.map(f)` can be read like a `const` when the binding is never assigned again. The usual scope checks for `var` still apply.

You can index a list of number or string literals directly, as in `[1, 2, 5][i % 3]`. The index must be in bounds.
Two required array parameters can refer to the same array. If `a === b`, their lengths are equal. Equal lengths alone do not establish identity.

Use `xs.length` to count elements. For `Object.keys(xs)` to enumerate exactly the indexes in order, each index must be an enumerable own property and there must be no extra enumerable string keys. An array type alone cannot establish these conditions.

In a top-level TypeScript or JSDoc function, an assignment such as `a[i] = value` can update a dense parameter declared as `number[]`, `bigint[]`, `string[]` or `boolean[]`. The checker proves that each write is in bounds and accounts for aliases through calls. These arrays must have writable data properties. Use unrefined element types. Returning an array parameter preserves its identity and its updates in the caller.

To append with `target.push(value)` or `target[target.length] = value`, prove `target.length < 4294967295` first. At the maximum length, `push` throws and assigning at that index creates an ordinary property. The checker assumes extensible dense arrays with writable lengths, ordinary data properties and the standard `push`, `reverse` and `splice` methods.

`values.reverse()` and `values.splice(start, count, ...items)` as statements also change such a parameter. The checker knows where each element goes, so a contract such as `@ensures Object.is(values[0], old(values[1]))` can say it. Pass the new elements of `splice` as separate arguments, not as a spread. The array that `splice` returns is unsupported. The other methods that change an array, such as `sort`, `pop` and `shift`, are rejected on a parameter.

| Feature                                                                            | Status      | Notes                                                                                                                                                                   |
| ---------------------------------------------------------------------------------- | ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Reading `xs[i]`                                                                    | Supported   | With an index in bounds, or a [test for a missing element](#element-reads).                                                                                             |
| `map`, `filter`, `every`, `some`, `find`, `findIndex`, `findLast`, `findLastIndex` | Supported   | With [inline arrow callbacks](../vts/collections.md#check-array-callbacks), or the name of a [function inside the function](functions.md#functions-inside-functions).   |
| `includes`, `indexOf`, `lastIndexOf`, `slice`, `join`, array spread                | Supported   | Without a start position for a search. See [the rules](../vts/collections.md#search-copy-and-join-arrays).                                                              |
| `flatMap`                                                                          | Partial     | [Equal-length array literals or a split on a nonempty literal separator](../vts/collections.md#flatten-an-array-of-parts) in executable code.                           |
| `reduce`                                                                           | Partial     | Needs an initial value, and usually an [`invariant`](../vts/collections.md#fold-an-array-with-reduce).                                                                  |
| Filling a preallocated array                                                       | Partial     | Follow `const out = Array(n)` immediately with a `for` loop. Write each position in order, read only initialized positions, and prove the loop fills all `n` positions. |
| Building a local array with `push`                                                 | Partial     | Usually needs [loop invariants](../vts/collections.md#build-an-array-with-push).                                                                                        |
| Arrays of objects                                                                  | Partial     | [Reads, searches and copies](#arrays-of-objects). Changes to an element are rejected.                                                                                   |
| Arrays with a fixed length                                                         | Partial     | [Parameters, results, fields and elements](#arrays-with-a-fixed-length) such as `readonly [number, number]`, with scalar elements.                                      |
| Changing an array parameter                                                        | Partial     | TypeScript and JSDoc functions can update scalar elements and append with a capacity proof.                                                                             |
| `sort`, `toSorted`                                                                 | Partial     | On a new array, with [`(a, b) => a - b` or `(a, b) => b - a`](../vts/collections.md#sort-numbers).                                                                      |
| `concat` and others                                                                | Unsupported | Use spread instead of `concat`. `at` works on [arrays of objects](../vts/collections.md#read-an-array-of-records) only.                                                 |
| Lookup tables in constants                                                         | Partial     | [`Set`, `Map`, objects and arrays of literals](#lookup-tables) in a top-level `const`.                                                                                  |
| `Map` and `Set`                                                                    | Partial     | [Reads, updates and loops](#map-and-set). `forEach` is rejected.                                                                                                        |
| Typed arrays                                                                       | Partial     | [Elements of a field of a class](../classes/fields.md#use-a-typed-array-in-a-field) and some [buffer patterns](#typed-arrays).                                          |

## Swap two elements

Check this JavaScript file with `vsc check --isolated`. Both indices must be in bounds. They may be equal, in which case the element stays the same. Each `old` expression reads the array before either assignment.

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

`Object.is` handles `NaN` and distinguishes negative zero from positive zero. Replacing the final `saved` with `xs[i]` copies the same value into both positions and fails the check. The body can also be the statement `[xs[i], xs[j]] = [xs[j], xs[i]];`, which reads both values before it writes the first one. Such a pattern has only elements or fields on the left, and as many values on the right.

For a parameter `names: string | string[]`, `[names].flat().includes(name)` tests equality on a single string and membership on an array.

An array spread can select a fallback for an optional list with `??` or copy a fixed tuple field whose elements have the same scalar type.

## Spread into Math.min and Math.max

In a function body, `Math.min` and `Math.max` accept one spread of a dense numeric array of any length, also between other arguments.

```ts
/** @ensures values.every((value) => Number.isNaN(result) || result <= value) */
export function smallest(values: readonly number[]): number {
  return Math.min(...values);
}
```

- The result is one of the arguments, and none of them is less, or greater for `Math.max`. `-0` counts as less than `0`.
- If an argument is NaN, so is the result. Require `values.every((value) => !Number.isNaN(value))` to rule that out.
- Without another argument, an empty array gives `Infinity` for `Math.min` and `-Infinity` for `Math.max`. So a function with an integer result needs a proof that the array is not empty, or a fixed argument, as in `Math.max(0, ...xs)`.
- An argument after the spread cannot call a function. If the spread calls one, as in `...xs.map(f)`, only a literal number can follow it. In a contract, say what holds for all elements instead, as above.
- A JavaScript engine may throw a `RangeError` for a very long argument list. If that can happen, use a loop.

## Test an array iterator

A rest parameter of type `Array<Iterator<T>>` counts the iterators passed to the function. A function can also return `values.values()` as an opaque `IteratorObject`. Neither operation consumes an iterator or establishes how many values it can produce.

For an array parameter with the standard iterator, `typeof values[Symbol.iterator] === 'function'` holds. Use a local constant to check whether the iterator has reached the end.

```ts
/** @ensures result === (values.length === 0) */
export function isEmpty(values: readonly number[]): boolean {
  const iterator = values[Symbol.iterator]();
  return iterator.next().done === true;
}
```

Each `next()` consumes one element if any remain. Read `.done` directly on the result, where the call runs exactly once. You cannot pass the iterator on, use it in a nested function or read `.value`. To visit all the elements, use `for...of`.

To reverse a copy without changing the input, return `Array.from(values).reverse()` without a mapper. The copy has the same length and its element at `i` is `values[values.length - 1 - i]`.

## Collect match lengths

`Array.from` can take a fresh string match iterator and an inline arrow that reads the length of each whole match. Use a global regular expression literal that cannot match the empty string. For example, each run of `a` contributes one length in source order.

```ts
/**
 * @requires s.length <= 8
 * @ensures result >= 0 && result <= s.length
 */
function longest(s: string): number {
  return Math.max(0, ...Array.from(s.matchAll(/a+/g), (m) => m[0].length));
}
```

The verifier tracks the first three lengths precisely and uses bounds for later matches.

## Element reads

A read of `xs[i]` needs a proof that the index is in bounds, unless the code tests the value. For an `i` of type `number`, the precondition `Number.isInteger(i) && 0 <= i && i < xs.length` is enough. A direct test against `undefined`, `typeof xs[i]`, `!xs[i]`, `xs[i] ?? fallback` or `xs[i] || fallback` admits a missing scalar element. A `const` can hold the read, or a conditional such as `c ? xs[i] : other`, until this test.

```ts
/** @ensures result === (n === 1 ? 'st' : 'th') */
export function suffix(n: number): string {
  const labels = ['th', 'st'];
  return labels[n] || labels[0];
}
```

**Limits.**

- Negative and fractional indices give `undefined`. A top-level function whose result type allows `undefined` can return this read directly or as one arm of a conditional.
- `||` also takes the fallback for an element that is `''`, `0`, `NaN` or `0n`.
- `flags[i] || other` with boolean elements is a test, so the index must be in bounds. Write `flags[i] ?? false` if the element can be missing.
- The fallback is checked like any other expression, so its own reads need a valid index. In `xs[i] || xs[j] || other`, only `other` does.
- In a class method, the index must always be in bounds.
- The check assumes a dense array with no custom numeric properties outside its range or on its prototype.

A private constant array of numeric pairs supports a column projection such as `zones.map(([, to]) => to)` when all uses select a column and no row can escape.

## Arrays of arrays

For a required parameter of type `unknown[][]` or an array of rows of records, the checker exposes the outer length and the length of each row. Individual cell reads are unsupported for these types.

A function can read the numbers, strings, booleans or bigints in a parameter that is an array of arrays, as in `number[][]` or `readonly (readonly string[])[]`. State the length of the rows in the contract, because each index must be in bounds.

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

- `const [x, y] = ring[i]` and `for (const [x, y] of ring)` give names to the elements of a row, and `const point = ring[i]` gives one to the row.
- `every`, `some`, `find`, `findIndex`, `map`, `reduce` and the other methods for [arrays of objects](#arrays-of-objects) visit the rows.
- `ring[0] === ring[1]` compares two rows by identity. The same row has the same elements in both places.
- A call passes the whole array to a checked function with the same type of rows.

**Limits.**

- The function can only read the array and its rows.
- Copy a row with `rows[0].slice()`. Use a literal or a named integer for the row index and prove it is in bounds. Returning or passing the original row and calling methods such as `ring[0].every` are unsupported.
- A call cannot pass an array literal of arrays.
- The numbers have the type `number` or `int`, not a range such as `uint8`, and no element can be `null` or `undefined`.
- In a read-only function, an array of arrays in a parameter field exposes the number of rows and their lengths, including in a `some` callback.
- An array of arrays of arrays, and an array of arrays in a class method or a function that [changes an object](../vts/records.md#change-a-record) are unsupported.
- [Checked exports](../jsdoc.md#check-calls-at-run-time) reject such a parameter.

## Arrays of one type or another

A parameter can be a union of arrays, such as `number[] | number[][]` or `string[] | number[]`. The proof knows that all elements are of one kind, and it proves a type predicate about the array.

```ts
export function isFlat(rows: number[] | number[][]): rows is number[] {
  return rows.length === 0 || !Array.isArray(rows[0]);
}
```

**Limits.**

- The elements of each array are numbers, strings, booleans, bigints or arrays, and each member of the union has another kind of element.
- An element is an [array of any values](values.md#arrays-of-any-values) element, so test it before you use it. The contents of an inner array are unknown.
- Such a parameter cannot be optional or `null`, and the function can only read it.

## Array results

A synchronous function can return a new array of numbers, strings, booleans or bigints without a result annotation when TypeScript infers that array type, as in `return xs.slice(1)`.

**Limits.**

- Declare the result explicitly for refinements and tuples.

### Nested array results

For a result declared as `T[][]`, the checker tracks row lengths and checks both indices on an element read. It leaves the element values unknown. Return a literal such as `[[x], []]` or build consecutive slices in a loop.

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

The slice loop must start at zero and advance by a parameter or local of at least 1. Other statements, such as a check of the parameters or an early `return []`, can stand before the declaration of the array, but not between it and the final `return`. For a stride declared as an integer, such as `int`, the checker knows the number of rows and the length of each row. For any other `number` it knows that no row is empty, that a stride of at least `xs.length` gives one row, and what a stride below 4 gives if it is whole. A claim that needs more is inconclusive. Calls returning nested arrays and checked exports of these functions are unsupported.

## Optional array methods

When `items` can be `null` or `undefined`, `items?.filter(item => item.active).length` is `undefined` for either missing value, and the callback runs only when the array is present. VerifyScript infers the fields of an object returned by `map` in the same kind of chain.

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

In `items?.filter(item => item.id > 0n)?.slice(1) || []`, a successful filter always returns an array, and an array is truthy, so `||` and `??` choose the same branch.

**Limits.**

- That rule does not apply to a scalar such as `length`, which can be zero.

## Arrays of objects

A function can [read fields of the elements, search, and use `filter`, `slice`, `map` and `toSorted` by a number field](../vts/collections.md#read-an-array-of-records).

- A new array, a local array with `push`, an object literal, a `let` or a result can hold elements and new objects.
- `===` compares two elements by identity.
- The elements can have a tagged union as their type.
- A field of [an object parameter](../vts/records.md#read-an-array-in-a-field) or [a result](../vts/records.md#return-an-object-with-an-array) can hold such an array.
- [Class methods](../classes/fields.md#read-an-array-of-objects-in-a-method) read them in parameters and in fields of `this`.

**Limits.**

- Functions read only the length of arrays in an element.
- Spread of an object, and changes to an element or, in a method, to such an array are rejected. Tracked in [#598](https://github.com/bhouston/verifyscript/issues/598).
- An assertion that repeats the type, as in `return xs[0] as Item`, still requires a proof that the element exists.

## `Map` and `Set`

A grouping function can return a fresh `Map<string, T[]>`. Its contract can read `size` and test membership with `has`. In one `for...of` pass, bind the result of `get` to a constant. If it is `undefined`, set the key to a new singleton array. Otherwise push the current item through that constant. This keeps each bucket associated with one key. The checker rejects intervening writes, reads of the returned buckets and calls that return these maps.

A function can use `has`, `size`, `get(k) ?? fallback` and [updates to a local](../vts/collections.md#use-map-and-set) or to a [field of a class](../classes/fields.md#keep-a-map-or-a-set-in-a-field).

- `for...of` and spreads work over a [local](../vts/collections.md#visit-a-local-map-or-set), in an unknown order.
- They also work over a [`Set` parameter](../vts/collections.md#read-a-set-parameter) or a [`Map` parameter](../vts/collections.md#read-a-map-parameter).
- The type can have a name without type parameters, as in `type Counts = ReadonlyMap<string, number>`.
- The values of a `Map` parameter, or of one in a field, can be [objects](../vts/collections.md#read-a-map-with-objects).

**Limits.**

- `forEach` is rejected.

## Lookup tables

On a nonempty constant list of string literals, `some` and `every` check the callback in order. They stop at the first entry that decides the result. Use this form outside other callbacks.

A private top-level array of up to 16 arrow functions can be searched with `for (const pass of passes) { if (pass(a) === pass(b)) return true; }`. For pairs of a string and a regular expression, use `for (const [name, pattern] of kinds) { if (pattern.test(text)) return name; }`. Use the table only for these searches. Omit the stateful flags `g` and `y`.

A function can read a table that a top-level `const` lists in full, and the contents count in the proof. A lookup with a variable index preserves the kind of each value, so a list can contain both `1` and `"1"`.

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

- TypeScript says that `SIZES[name]` is a `number`, but it is `undefined` for a missing key. Compare it, write `SIZES[k] ?? 0`, or prove that the key is there.
- A parameter `k: 'small' | 'large'` or `k: keyof typeof T` [has one of the listed values](values.md#literal-types), so the key is there. For a parameter of type `string`, write `@requires Object.hasOwn(SIZES, k)`.
- `SIZES[name] ?? 0` gives a function for an inherited name such as `'toString'`, and `name in SIZES` is true for it. For an unknown string, ask `Object.hasOwn(SIZES, name)` first, require it with `@requires`, or use a `Map`. A number as a key needs none of this.
- `has`, `get` and `includes` find `NaN` and treat `0` and `-0` as equal. If a key occurs twice, the last one counts.
- Object keys may be computed from a safe integer literal or a `const` initialized to one, including a constant imported from the project, as in `{ [ZIP]: 16 }`.
- An object can copy earlier constant objects of its file, as in `Object.freeze({ ...BASE, digits: 2 })`. The last field with a name counts.
- `T.name` can be the [default of a parameter](functions.md#parameter-defaults), also in a pattern such as `{ digits = T.digits }`.
- In JavaScript, an object that is read with a string needs a type, such as `/** @type {Record<string, number>} */`.

An object can also hold arrow functions, and a call through a key runs the one that the key names:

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

- The proof uses the body of each function, as for [a function inside a function](functions.md#functions-inside-functions), with the same limits. The table belongs to the file of the call.
- Without `Object.freeze`, the key must be a literal, a parameter of a function with a contract, or a variable that gets its values from these.
- The key must name a function of the table. For a key of type `string`, use `Object.freeze`, and require or test the names.

An object with defaults can stand in for an options parameter that is missing:

```ts
const DEFAULTS = { separator: ', ', digits: 3 };

/** @ensures result === (options?.separator ?? ', ') */
export function separatorOf(options?: { separator?: string; digits?: number }): string {
  const { separator = DEFAULTS.separator } = options ?? DEFAULTS;
  return separator;
}
```

- Each name gets the field of the object that is there. Its default replaces only `undefined`, so an empty string or a `null` stays.
- The value to the left of `??` is the name of a parameter or a `const` with one object. The pattern belongs to a `const` without a type, and names each field without rest elements, nested patterns or computed keys.
- A default is a [constant expression](files.md#imports-and-exports) or a field of a table, as in `DEFAULTS.separator`. Only scalar fields can be read this way. A sibling field can hold a literal array of constant expressions or an imported constant array. Its contents remain unknown because another reference could change them, even when the defaults object is frozen.
- The pattern copies the fields, so it does not count as passing the table on. `const chosen = options ?? DEFAULTS` does.

**Limits.**

- Keys and values are literals or other [constant expressions](files.md#imports-and-exports), and there are at most 256 entries. Every read becomes a comparison with each entry, so a large table takes the solver longer.
- All keys of a table need one type, and so do all values. Only an object whose fields are read by name, as in `T.small`, can mix them.
- Rejected in a table: a spread in an array, a `Set` or a `Map`, a spread of anything but an earlier table of the file, any other computed name, a getter, a method, `__proto__`, a table built from another array, as in `new Set(OTHER)`, and `null`, `undefined` or a unary `+` as entries.
- Code that can change the table or pass it on, such as `T.add(3)`, `T.a = 5`, `const alias = T` or `use(T)`, makes the contents unknown, and the error names that line. So does an `export`.
- `Object.freeze({ small: 1 })` and `Object.freeze([2, 3])` allow all of this. They do not protect a `Set` or a `Map`, so do not export those.
- Writing to a value, as in `T[k][m] = v`, is always rejected, because `T['__proto__']` is the prototype of every object.
- With `--isolated`, tables work in functions and class methods if every entry is a literal and no function, also in the tables that a spread copies. A function cannot read a table with `$` or an escape such as `\n` in its text. Methods of a class in a TypeScript file cannot read a table.
- Another package cannot use a contract that reads a table.

## Arrays with a fixed length

A parameter or a result can be an array whose type lists each element, also beside `null` and `undefined`.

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

- A tuple result can include a plain record or a record with `undefined`. Check `result[1] !== undefined` before using `result[1].type`.
- A tuple result can return named arrays, including `[T[], T[]]`. Return fresh arrays for any positions a caller can change.
- An array of functions can be a parameter when the function reads only its length. A tuple result such as `[boolean, () => void]` can contain an inline arrow. Skip it when reading the tuple.
- In JavaScript, a numeric tuple parameter can return a mapped tuple with the same length using `return /** @type {[number, number]} */ (v.map(c => c * 2))`. Write a single-parameter arrow with an expression body.
- Each element has its own type: a number, a bigint, a boolean, a string, a [literal union](values.md#literal-types) or a [union of them](values.md#unions-of-scalar-types), also with `null` and `undefined`.
- Supported are a read by a literal index, `const [min, max] = range`, `range.length`, `range?.length`, `const other = range`, a call that takes the same type, and `return` of a parameter, of a call or of a new array such as `[a, b]`.
- Such an array can also be a field of an object, as in `match.range[1]`, or an element of another array, as in `ranges[0][1]`, `ranges.some(([min, max]) => min > max)` and `for (const [min, max] of ranges)`.
- A function without a declared result can return `[x, 0] as const`. If it returns several such arrays, they need the same length and one type at each index. The literal values are not known to a caller unless the contract says so.
- A call can take a new array of them, as in `countRanges([[x, 1], range])`. The same goes for objects, as in `total([{ price: 1 }])`. Give an array with a spread a name first. If the array has several elements, also give the result of each call in it a name.
- A parameter, an element or a field can have a union of such types with different lengths, as in `box: [number, number, number, number] | [number, number, number, number, number, number]`. An index that every member has can be read at once. Test `box.length === 6` before `box[4]`.
- The rows of a local such as `const edges = [[a, b], [b, a]]` are arrays with a fixed length too, without a declared type. Write each row as a new array of the same length. Rows can be read but not changed.
- `const pair: [number, number] = [a, b]` is an [array of numbers](../vts/collections.md#check-array-callbacks). It can be passed and returned as an array with a fixed length if the function does not change it.

**Limits.**

- Rejected types: a union with two members of the same length, optional elements or a rest element, and elements that are dates. Object and array elements are supported only in results.
- A function that changes no element reads them by a literal index. Other uses of such a parameter or result are rejected, such as `range[i]`, `[...range]`, a map with an index argument, `for...of`, `===`, and a call that takes a `readonly number[]`.
- [A function that assigns to an element](../vts/records.md#change-a-record), as in `range[0] = 0`, can also read and write by a calculated index, as in `range[i] = 0`, if all elements have one type. It cannot be async, and it cannot also take another array or an object with one, because both could be the same array. A function that changes an object has the same rules for such a parameter, and cannot read such an array in a field.
- Not supported: a pattern as a parameter, class methods, such an array as the whole result of a function checked with `--isolated`, functions with `@trusted` or of a package, and [runtime checks](../jsdoc.md#check-calls-at-run-time).

## Typed arrays

Methods can [read and write the elements of a typed array in a field](../classes/fields.md#use-a-typed-array-in-a-field). Some [specific buffer patterns](../api.md#strided-writes-in-isolated-javascript) are supported.

A typed array read or write can advance a cursor field, as in `this.bytes[this.position++] = byte`. To handle missing elements, use `const value = this.bytes[this.position++]` and then `return value ?? 0`. The access uses the old position. For `return bytes[cursor.value++]!`, show that the old index is an integer in bounds.

**Limits.**

- A read from a `Uint8Array` parameter needs a proof that the index is in bounds. The exceptions are the same as for an array of numbers, such as `!bytes[0]` and `bytes[0] || 0`.
- A function can read `length` and elements and use `every`, `some` and `for...of` on numeric typed array parameters. A `Float32Array` or `Float64Array` read can give `NaN`. A `Uint8Array` read gives an integer from 0 to 255. A function can pass bytes to a checked function with a `Uint8Array` parameter, including in safe-integer mode.
- A `Uint8Array` parameter accepts `reduceRight((word, byte) => (word << 8) | byte, 0)`. Use a two-parameter inline arrow and an initial value. The checker can prove an integer result for bitwise steps.
- The type can also be `Uint8Array | readonly number[]`, which allows the same reads. Tests such as `Array.isArray` and `instanceof` are unsupported there.
- A `let` can start with a named typed array and be assigned another view of the same kind. Reading or writing through the local uses the selected view.
- A function can read a numeric typed array field of a record parameter, write to its elements and use a fallback such as `table.bits[i] ?? 0`. Test an optional field against `undefined` before reading it. A `const` object pattern can bind required typed array and scalar fields.
- A function that writes to a typed array or creates one can return a fresh record with required scalar and typed array fields. Give each field once, without a spread.
- `at`, `includes`, `indexOf`, `byteLength` and `byteOffset` use the contracts of the [es pack](../contracts.md). For `Uint8Array`, `Int8Array` and `Uint8ClampedArray`, `byteLength` equals `length`. A function with one of these operations cannot use `every` or `some`, or pass the array on.
- A function can write to an element, make an array with `new Uint8Array(length)`, and return one, also of the other kinds of numbers. A write needs a proof that the index is in bounds, and converts the number as at run time.
- `bytes.fill(value, start, end)` and `bytes.set(source, offset)` work as statements. `bytes.slice(start, end)` and `new Uint8Array(source)` need a `const` or a `return`. A source is an array literal or a typed array of the same kind.
- VerifyScript rejects a Node.js `Buffer` argument for a `Uint8Array` parameter even though TypeScript allows it. `Buffer.slice` shares the original memory, while `Uint8Array.slice` copies it. `Buffer.fill` can throw for positions that `Uint8Array.fill` adjusts to fit.
- Unchecked callers can still supply a `Buffer`. For a `Uint8Array` parameter, prove that each `fill` position is between zero and the length, inclusive. Use a local `slice` only for reads when nothing can change the shared bytes. To return a copy or keep it across a write, use `new Uint8Array(bytes.subarray(start, end))`. A plain typed array created locally can use `slice` and negative `fill` positions directly.
- A function can return a slice of a parameter directly when no checked caller uses it. A checked caller could observe the difference between a copy and a shared view.
- A `subarray` can be the immediate source of a copy or `set`, a local constant or a return value. Its elements share storage with the original array. Two calls to `new Uint8Array(buffer)` with the same `ArrayBuffer` parameter also share their elements. Constructor offsets and variable arrays of numbers are unsupported.
- Such a function can use `every`, `some` and `forall` on the array, for example in a loop invariant.
- A parameter can be a union of numeric typed arrays, optional or nullable when the function tests for absence and reads only the length.
- A function can return a typed array or `null`. A checked caller cannot yet use that nullable result.
- A function can return an array literal of named typed arrays, or choose between allocations of different types such as `Uint16Array` and `Uint32Array`. For these results the contract can read `length` only, and calls from checked functions are unsupported.
- An async or recursive function cannot return a typed array.
- Assignments to another array’s length do not replace the typed array’s length getter.
- Deleting or redefining `length` may invalidate the check.
