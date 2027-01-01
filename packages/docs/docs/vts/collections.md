---
title: Arrays, Map and Set
sidebar_label: Arrays, Map and Set
---

# Arrays, Map and Set

[`.vts` modules](../vts.md) and JSDoc contracts use the same rules for arrays, `Map` and `Set`.

## Check array callbacks

On a string array, `words.filter(Boolean)` drops empty strings. It keeps whitespace and the text `"0"`. The checker treats the global `Boolean` here as `word => word !== ""`.

`every`, `some`, `find`, `findIndex`, `findLast`, `findLastIndex`, `map` and `filter` take inline arrow callbacks, in code and in contracts. [arrays.vts](https://github.com/bhouston/verifyscript/blob/main/examples/native/arrays.vts) uses three of them.

```ts
export function curve(scores: readonly int[], bonus: int): readonly int[]
  requires 0 <= bonus && bonus <= 10;
  requires scores.every((s) => 0 <= s && s <= 100);
  ensures result.length === scores.length;
  ensures result.every((s, i) => s === scores[i] + bonus && s <= 110);
{
  return scores.map((s) => s + bonus);
}
```

The checker models each method exactly as JavaScript defines it, so `every` is true on an empty array and `map` returns a new array of the same length. Remove the second precondition and the addition can overflow for some element. The checker reports `Unsafe integer arithmetic` inside the callback even though no contract mentions it.

**Limits.**

- A checked function can read a literal passed directly as an argument, as in `head([42])`, or a list of scalar literals frozen with `Object.freeze` in a module constant.
- An array parameter has the type `readonly number[]`, `ReadonlyArray<number>`, `Readonly<number[]>`, `number[]` or `Array<number>`. With the last two, the function can only read the array, pass it directly to another checked function or [return it](#return-an-array). An alias such as `type Row = readonly number[]` works, also from another file, unless it has type parameters.
- Elements are numbers, bigints, booleans or strings, also under an alias such as `type Id = number`, and can be [`null` or `undefined`](../supported/values.md#values-that-can-be-null-or-undefined). They can also be [records](#read-an-array-of-records) or [values of any type](../supported/values.md#arrays-of-any-values).
- A callback is an arrow with one or two simple parameters and either an expression body or a block with scalar `const` locals, `if` statements and returns on every path. In TypeScript and JavaScript files it can also be the name of a `const` with such an arrow, [declared in the function](../supported/functions.md#functions-inside-functions). It can read captured bindings and other arrays, but cannot call executable functions or library methods.
- Callback obligations are checked for every index. This is stricter than JavaScript, which stops `some`, `find` and `findIndex` at the first match, and `findLast` and `findLastIndex` at the last one.
- A [numeric type](../numbers.md) on a parameter or the result, as in `bytes.map((x: uint8) => x + 1)`, `xs.map((x): uint8 => 1)` and `forall(0, n, (i: uint8) => ...)`, is an obligation: the proof has to show that every value fits. In JavaScript, write `(/** @type {uint8} */ x) => ...`, or `@param` and `@returns` in a comment directly before the arrow. Such a type is rejected in the contract of a package and as an alias.
- Bind a `map` result or an array-returning call directly to a `const`, or return it. A callback can return a boolean, as in `lines.map(line => line !== "")`. You can also build a `boolean[]` with `push`.
- A proof can use that `filter` keeps the matching elements in their order, and that the result is as long as the source exactly when every element matches. `xs.filter((x) => x > 0).length` counts the matches, but the exact number needs a loop or a fold invariant. Some false claims about filtered elements end as an inconclusive solver result instead of a counterexample.
- The result of `find` can be `undefined`. [Compare it or use `??`](../supported/values.md#values-that-can-be-null-or-undefined) before you use the value. Class methods cannot use `find`.
- `find`, `findIndex`, `findLast`, `findLastIndex`, `indexOf`, `lastIndexOf`, `map` and `filter` cannot stand inside another callback or a quantifier. Array methods that this page does not list, function references, a `thisArg` and the trailing `array` callback parameter are rejected.

You can destructure a slice or a freshly sorted array directly, as in `const [a, b] = xs.slice(start, start + 2)`. Prove the array has a value at each position you bind.

## Copy or map with Array.from

With `Array.from({ length: n }, (_, i) => i)`, the mapper gets `undefined` and the index at every position. The length must be a nonnegative integer no larger than 4294967295. The object literal must contain just the length property.

For a named array of strings, booleans or bigints, `Array.from(new Set(xs))` and `[...new Set(xs)]` keep the first occurrence of each value. The result is at most as long as the input. Proofs about exact positions among duplicates can exceed the solver budget.

For a dense array of scalars, `Array.from(xs)` creates a shallow copy in order. A mapper can read the element and its index, just as in `map`. For example, `Array.from(['a', 'bbb'], s => s.length)` gives `[1, 3]`. Both forms assume the standard array iterator. Custom iterators, strings and a `thisArg` are unsupported.

## Build an array with push

To initialize every slot at once, use `new Array<boolean>(n).fill(false)`. Prove that `n` is an integer between zero and 4294967295 inclusive. A fill with start or end positions can leave holes and is unsupported.

A function can create a local array from a literal, fill it with `push` or `r[i] = e` and return it. In [build.vts](https://github.com/bhouston/verifyscript/blob/main/examples/native/build.vts), `range` states the length and contents built so far as loop invariants.

```text
export function range(n: int): readonly int[]
  requires 0 <= n && n <= 1000000;
  ensures result.length === n;
  ensures result.every((x, i) => x === i);
{
  const r: int[] = [];
  for (let i = 0; i < n; i++)
    invariant 0 <= i && i <= n;
    invariant r.length === i;
    invariant forall(0, i, k => r[k] === k);
  {
    r.push(i);
  }
  return r;
}
```

Like any other local, a loop forgets the array, so it needs invariants for the length and contents. VerifyScript [guesses them from the postconditions](loops.md#infer-invariants-for-sums-counts-maxima-and-searches), so write those that it does not find.

**Limits.**

- Initialize the local with an array literal or a new array, as in `xs.slice()`, `[...xs]` and `xs.map(f)`. Annotate an empty literal, as in `const r: int[] = []`, unless the function returns it. The elements of a literal such as `[1]` can be any `number`, so you can push `0.5` later.
- Only `push` and `r[i] = e` change the array. The array of a split has [`shift`](../strings.md#take-parts-off-with-shift) instead. `r[i] = e` must write within the current length. In an array that starts as `[]` and never uses `push`, it can also write at `i === r.length`, which adds an element. `push` must not grow the array past 2^32 - 1 elements, so a loop without a bound on its iterations is reported.
- The array cannot escape while it can still change. You can read it, return it, or pass it to a checked function that does not return an array. Assigning it to another binding, passing it to a function that returns an array, reassigning it and using the result of `push` are rejected.
- Pushing to the array that a `for...of` loop is visiting makes the measure fail.
- Array parameters stay readonly, because the caller could hold another reference.

## Fold an array with reduce

`reduce` needs an explicit initial value and usually an invariant, which you write at the start of a block body, before the single `return`.

```ts
export function total(scores: readonly int[]): int
  requires scores.length <= 1000000;
  requires scores.every((s) => 0 <= s && s <= 100);
  ensures 0 <= result && result <= 100 * scores.length;
{
  return scores.reduce((sum, s, i) => {
    invariant 0 <= sum && sum <= 100 * i;
    return sum + s;
  }, 0);
}
```

The invariant describes the accumulator before the element at index `i` is visited. The checker proves it by induction, like a loop invariant: the initial value satisfies it at index 0, each step preserves it, and the result satisfies it at the array length. Without it the accumulator is unconstrained in the step, so this sum is reported as `Unsafe integer arithmetic` or `Conversion to int requires a safe integer`.

**Limits.**

- An invariant can refer to the accumulator, the index and captured bindings, but not to the current element.
- Without an invariant, the only fact known about the result is that it equals the initial value for an empty array. Bounds on the elements alone are not enough.
- In TypeScript and JavaScript, write the invariant in a [comment before the callback](../jsdoc.md#loop-invariants-and-assertions), as in `scores.reduce(/** @invariant 0 <= sum && sum <= 100 * i */ (sum, s, i) => sum + s, 0)`.
- A `reduce` inside a `.vts` contract cannot have a block body, so it has no invariants. Except for [left-to-right sums from zero](loops.md#infer-invariants-for-sums-counts-maxima-and-searches), a caller sees a `reduce` in a callee's postcondition as an unconstrained value. State the facts it needs as separate guarantees.
- `reduceRight` is rejected.

## Search, copy and join arrays

`includes`, `indexOf`, `lastIndexOf`, `slice`, `join` and spread work on arrays of scalars without changing the original array. For two named arrays of the same scalar type, `a.concat(b)` makes the same copy as `[...a, ...b]`.

```ts
export function replaceAt(xs: readonly int[], i: int, x: int): readonly int[]
  requires 0 <= i && i < xs.length;
  ensures result.length === xs.length && result[i] === x;
  ensures forall(0, xs.length, j => j === i || result[j] === xs[j]);
{
  return [...xs.slice(0, i), x, ...xs.slice(i + 1)];
}
```

Write `xs.slice(i)` and the checker reports that the result is one element too long.

**Limits.**

- `includes`, `indexOf` and `lastIndexOf` treat `0` and `-0` as equal, `includes` finds `NaN` and the other two never do, as in JavaScript. On a named scalar array, `indexOf(value, start)` accepts a safe integer. A negative start counts back from the end, stopping at the beginning.
- On a TypeScript scalar array, `xs.at(i)` accepts a safe integer. It counts negative positions from the end and returns `undefined` outside the array.
- `includes` and `indexOf` also work on an array literal without spreads, as in `['a', 'b'].includes(s)` and `['string', 'number'].includes(typeof x)`.
- `xs.slice(start, end)` takes zero to two positions. A `number` parameter, also with an integer added as in `end + 1`, can have any value, and JavaScript cuts off its fraction. Any other position needs a proof that it is a safe integer.
- `xs.join(separator)` works on an array of strings without `null` and `undefined`. It is exact for an array literal, for a [constant array](../supported/arrays.md#lookup-tables), for an array whose length is known to be at most 3, and for [the parts of a split](../strings.md#join-the-parts-of-a-split). For a longer array the checker knows only that the result contains each element and how it starts and ends. Convert the elements of a `bigint[]` or `int[]` first, as in `xs.map((x) => String(x)).join(', ')`.
- A template such as `` `shape (${xs})` `` and `String(xs)` take an array of numbers, strings, booleans or bigints, as in an error message. For strings the result is that of `xs.join(',')`. For other elements the proof knows only that no elements give an empty text, and that the same elements give the same text.
- A spread can be a named array, a `map`, `filter` or `slice` of one, an array-returning call or a local array that still changes. It can also choose between two of these, or `[]`, as in `[...xs, ...(more ? ys : [])]`. Every part needs the same element type. An array of `int` and one of `number` together make an array of `number`. Strings and a local `Map` or `Set` cannot be spread, and [`[...map]`](#read-a-map-parameter) works only on its own.
- Bind the result of `slice` or a spread directly to a `const`, or return it. `filter`, `slice` and `map` can follow each other there, as in `return xs.filter((x) => x > 0).slice(0, 3)`.
- The result of `filter`, `slice`, `map` or a checked function needs no name where a statement always reads it by index, with `length` or with a method such as `some`: in a `return`, an `if` condition, an assignment, the value of a local or `for (const x of xs.filter(...))`. It needs a `const` where the read may not run, as after `&&` or in `?:`, in the condition of a loop, and where something to the left of a call in the chain has a call or a check of its own. A contract or a callback can read only the length, as in `xs.filter(...).length`.
- A `const` can choose between two arrays with elements of the same type, as in `const shown = all ? xs : xs.filter((x) => x > 0)`. Either can be `[]`.
- JavaScript throws a `RangeError` for an array of more than 2<sup>32</sup> - 1 elements, so a proof can use that the code after a spread runs only if the array is not longer. An assertion [cannot call a function with such a proof](../strings.md#the-longest-string).

## Sort numbers

`sort` changes its array, so sort a copy. The checker knows that the result has the same elements in rising order.

```js
/**
 * @param {readonly number[]} xs
 * @returns {number}
 * @requires xs.length > 0 && xs.every((v) => Number.isFinite(v))
 * @ensures xs.every((v) => result <= v)
 */
export function smallest(xs) {
  const sorted = xs.slice().sort((a, b) => a - b);
  return sorted[0];
}
```

**Limits.**

- The comparator is `a - b`, `b - a` for falling order, or a three-way comparison such as `a < b ? -1 : a > b ? 1 : 0`. `sort()` without a comparator compares numbers as strings and is rejected.
- With a `NaN` in the array nothing is known about the order, only that the elements are the same. A precondition such as `xs.every((v) => !Number.isNaN(v))` excludes it. `Infinity` is allowed.
- `sort` needs an array that the function made and that has no other name, such as `xs.slice()`, `[...xs]` or a local built with `push`. The array of a parameter is rejected.
- `sort` returns the same array, so for a local call it as a statement, as in `ys.sort((a, b) => a - b);`, or return it. `xs.toSorted((a, b) => a - b)` gives a new array.
- The elements are numbers without `null` and `undefined`. [Arrays of objects](#read-an-array-of-records) have `toSorted` only.

## Read an array of records

The elements of an array parameter can be records, with the same types and the same assumptions as a [record parameter](records.md#pass-a-record).

```ts
import type { int } from '@verifyscript/core';

type Item = { readonly price: int; readonly tag: string };

/**
 * @requires items.every((item) => 0 <= item.price && item.price <= limit)
 * @ensures result === -1 || (0 <= result && result <= limit)
 * @ensures result !== -1 || items.every((item) => item.tag !== tag)
 */
export function priceOf(items: readonly Item[], tag: string, limit: int): int {
  for (const item of items) if (item.tag === tag) return item.price;
  return -1;
}
```

**Limits.**

- Read a field with `items[i].price` or `items[i].min.x`. The index must be valid.
- Name an element with `const item = items[i]`, `for (const item of items)`, `for (const [i, item] of items.entries())` or the parameter of a callback. A pattern without defaults and rest elements works in the same places, as in `for (const { price, tag: name } of items)`.
- `every`, `some`, `find`, `findIndex`, `findLast`, `findLastIndex`, `map` and `reduce` take callbacks over records. `items.at(i)` counts a negative `i` from the end and gives `undefined` outside the array.
- The result of `find` can be `undefined`. Test it as in `if (hit)` or `hit === undefined`, or read a scalar field with `hit?.price`. `items[i] === undefined` says whether the index is outside the array.
- `items.filter(...)` and `items.slice(1)`, also in a chain, make a new array of the same records with all of these uses. The result needs no name where a statement always reads it, as in `return items.filter(...)[0]`.
- `let best = items[0]` keeps an element that an assignment can replace, as in `if (item.price < best.price) best = item`. The new value is an element of any array, a new object, `null` or `undefined`, and `let best: Item | null = null` starts without one. A loop needs no invariant for `best` if it started as `items[0]` and each assignment gives it the current element of that array. Otherwise an invariant can say `best !== undefined`. For an array in a field, give the array a name first, as in `const items = order.items`.
- `const next = [...items, { price: 1, tag: '' }, other[0]]` makes a new array of new objects, elements and [record parameters](records.md#pass-a-record). `const kept: Item[] = []` starts an array that [`push`](#build-an-array-with-push) can add them to. An object literal can hold an element too, as in `{ item: items[0], count: 2 }`, and lists its fields by name, without spread, getters and methods.
- `items.map((item) => ({ tag: item.tag, price: 0 }))` makes an array of new objects. The callback can also return an element, as in `item.price > 9 ? { tag: item.tag, price: 9 } : item`. A type for the result goes on the `const` or the function, not on the callback.
- `===` between two elements, such as `items[0] === items[1]` or `items.some((item) => item === result)`, asks whether they are the same object. Equal fields do not prove that, and one object can be in an array twice or in two arrays. A new object is not known to be the same as any other one, nor to be a different one.
- `items.includes(e)`, `items.indexOf(e)` and `items.lastIndexOf(e)` look for an element by identity, where `e` is an element such as `other[i]` or the result of `find`. A new object such as `{ price: 1, tag: '' }` is rejected there, because it is never found. Use `some` or `findIndex` to compare fields.
- `items.toSorted((a, b) => a.price - b.price)` sorts by one `number` field, and `b.price - a.price` sorts from high to low. The new array has the same objects, and those with equal prices keep their order. For a `number` field, a precondition such as `items.every((item) => !Number.isNaN(item.price))` has to exclude `NaN`. A comparator can also use a three-way comparison such as `a.price < b.price ? -1 : a.price > b.price ? 1 : 0`. Each test must compare the same field and equal keys must give zero. A class method can return the sorted array directly, using either an array parameter or a field of `this`.
- Pass the array, or an element such as `items[i]`, to another checked function. For the array, both functions must declare each field with the same type.
- A function can return an element, as in `Item | undefined`, or an array of elements, as in `readonly Item[]`, and its contract can read their fields, as in `@ensures result === undefined || result.tag === tag`. The value is an element, a new object, a record parameter, `undefined`, an array of them, or a call of another such function, which you bind to a `const` or return. Each field needs the same type in the result as in the array. A result that can be `null` follows [other rules](../supported/values.md#arrays-and-objects-that-can-be-missing).
- Changes to a new object, such as `next[0].price = 2`, are rejected, and so are changes to an array other than `push` to one that started as a literal without spreads. That array cannot get a second name while it can change, so copy it with `kept.slice()`. Comparing an element with a [record parameter](records.md#pass-a-record) or an object inside an element is rejected too.
- An element cannot be a condition if TypeScript accepts `''` or `0` for its type, as for `{ length: number }` or a type without a required field. Compare it with `undefined`.
- The elements can have a [tagged union](records.md#pass-a-tagged-union) as their type, as in `readonly Shape[]`. A field that only some members have is read where the tag of that element is known, as in `shapes.filter((s) => s.kind === 'square' && s.side > 3)`. A field with different types in the members cannot be read.
- An element can have a field with an array, of which a function can read [only the length](records.md#read-an-array-in-a-field), as in `orders[i].items.length`. To read more, give the function the array as a parameter of its own.
- Elements can be [`null` or `undefined`](../supported/values.md#arrays-and-objects-that-can-be-missing), as in `readonly (Item | null)[]`.
- A function that [changes a record](records.md#change-a-record), or calls one that does, cannot take an array of records, because an element could be the object that changes.
- A [function of a package](../contracts.md#contracts-of-packages) can take a `readonly` array of objects whose fields are all `readonly`. A call proves the range of every field of every element.
- A class method can [read such an array](../classes/fields.md#read-an-array-of-objects-in-a-method) in a parameter or in a field, without elements that can be missing.

## Return an array

A function can return `readonly number[]` or `number[]`, and the type decides what the caller can do with the result.

```ts
/** @ensures result.length <= xs.length */
export function tail<T>(xs: readonly T[]): T[] {
  return xs.slice(1);
}
```

With `readonly number[]`, the function can return any array, also a parameter. With `number[]` or `Array<number>`, the caller can change the array, so each `return` needs a new one or a parameter of the same type. A new one is an array literal, `[...xs]`, `map`, `filter`, `slice`, `split`, a local array that the function made, or a call of another checked function that always makes one.

A postcondition can say with `===` or `!==` whether the result is a parameter itself:

```ts
/**
 * @ensures implies(lines.length % 2 === 0, result === lines)
 * @ensures implies(lines.length % 2 !== 0, result !== lines && result.length === 2 * lines.length)
 */
export function dashes(lines: number[]): number[] {
  return lines.length % 2 !== 0 ? [...lines, ...lines] : lines;
}
```

**Limits.**

- Only the array is new. Objects in it are the same objects as in the array that they come from.
- A caller cannot return the result of `dashes` as `number[]` itself, because that array can be its own argument. Copy it, as in `[...dashes(xs)]`.
- Copy a parameter first to return it from an `async` function, in an array of objects as `T[]`, or where the result can be missing.
- If a checked function always returns a new array of numbers, bigints or strings, bind it directly to a local to change it, as in `const r = tail(xs); r.push(1)`. Prove the length allows the append. Keep a single name for the array. When the function can return an input, the caller can only read the result.
- A function with `@trusted` and a function that a class method calls need `readonly number[]`.
- A `readonly` result can also be [`null` or `undefined`](../supported/values.md#arrays-and-objects-that-can-be-missing), and a result can be [an object that holds arrays](records.md#return-an-object-with-an-array).

## Flatten an array of parts

`flatMap` accepts an inline arrow that returns an array literal of scalars or splits a string.

```ts
/** @ensures result.every(part => part.length > 0 && !part.includes('.')) */
export function names(paths: string[]): string[] {
  return paths.flatMap((path) => path.split('.')).filter((part) => part !== '');
}
```

Each output of the split is a substring of an input and excludes the separator. Consecutive separators can produce empty strings, so the filter matters.

**Limits.**

- `flatMap` works in executable code only. An array literal in the callback has no spreads. For `xs.flatMap((x, i) => [x, i])`, VerifyScript checks both expressions at each input position and tracks the output order and the length.
- The callback can choose between literals, as in `values.flatMap((v, i) => (v > 0 ? [i] : []))`, which filters and maps in one step. All of them are empty or have one length, and at least one is not empty. As for `filter`, a proof knows the order of the results and that each comes from an element that passes the test, but not their exact number.
- The separator of a split is a nonempty literal. The verifier does not know the exact count or order of the parts.

## Use Map and Set

A local Set can start with an array literal, as in `const ends = new Set([from, to])` for two strings. List each element explicitly. Duplicates count once.

Read a `ReadonlyMap<K, V>` or `ReadonlySet<K>` parameter with `size`, `has` and `get`, or create an empty local with `new Map<K, V>()` or `new Set<K>()` and change it with `set`, `add`, `delete` and `clear`. In [inventory.vts](https://github.com/bhouston/verifyscript/blob/main/examples/native/inventory.vts), `stock` requires the item to be present and `distinct` counts different values.

```text
export function stock(counts: ReadonlyMap<string, int>, item: string): int
  requires counts.has(item);
  ensures result === counts.get(item)!;
{
  return counts.get(item)!;
}

export function distinct(xs: readonly number[]): int
  ensures 0 <= result && result <= xs.length;
{
  const seen = new Set<number>();
  for (const [i, x] of xs.entries())
    invariant seen.size <= i;
  {
    seen.add(x);
  }
  return seen.size;
}
```

The checker models a collection as the set of keys present, a value for each key and the size. Keys compare by SameValueZero, as in JavaScript: `NaN` matches `NaN`, and `0` matches `-0`.

**Limits.**

- Keys and values are `bigint`, `number`, `int`, `boolean` or `string`, and in a function they can include `null` and `undefined`. A readonly parameter of a checked top-level function can also use a range such as `uint8`. A `Map` parameter can also have [objects as its values](#read-a-map-with-objects). For maps from objects to objects, see [object keys](#object-keys).
- `get` returns `undefined` for a missing key. [Compare it](../supported/values.md#values-that-can-be-null-or-undefined), write `m.get(k) ?? fallback`, or write `m.get(k)!`, which obliges the key to be present (`Map key may be missing`). JavaScript code has no `!`, but a contract in a comment can use it.
- The size is zero exactly when no key is present. Other counting facts, such as two different present keys implying a size of at least two, are not known. Engine limits on the number of entries are outside the model.
- A local cannot be aliased, reassigned, or created from an iterable. It can be passed to a function with a readonly parameter, which reads its current state. `set`, `add`, `delete` and `clear` must be statements.
- `for...of` and spreads read the entries of a [local](#visit-a-local-map-or-set), of a [`Set` parameter](#read-a-set-parameter) and of a [`Map` parameter](#read-a-map-parameter). `forEach` is rejected.
- A parameter of a class method must be a `ReadonlyMap` or a `ReadonlySet` with keys that are not `null` or `undefined`, and `get` needs `??` or `!` there.

### Object keys

A synchronous top-level function can use `has` and `get` on a required `Map`, `ReadonlyMap` or `WeakMap` parameter whose keys and values are objects. Two objects with equal fields can be different keys. A miss returns `undefined`, so a copier can fall back to the original object.

```ts
type Node = { readonly a: number };

/** @ensures copies.has(value) || result === value */
export function copyOf(value: Node, copies: ReadonlyMap<Node, Node>): Node {
  return copies.get(value) ?? value;
}
```

In JavaScript, use `@param {object} value`, `@param {WeakMap<object, object>} copies` and `@returns {object}`. The checker supports identity comparisons and reads of required readonly scalar fields on named objects. It rejects writes to the map, iteration, checked export guards and calls to these functions from other checked functions.

### Visit a local Map or Set

`for (const x of set)` visits each value of a local `Set` once, and `for (const [key, value] of map)` each entry of a local `Map`.

```ts
/** @ensures result >= 0n */
export function total(a: string, b: string): bigint {
  const counts = new Map<string, bigint>();
  counts.set(a, 1n);
  counts.set(b, 2n);
  let sum = 0n;
  /** @invariant sum >= 0n */
  for (const [key, value] of counts) {
    if (value > 0n && counts.has(key)) sum = sum + value;
  }
  return sum;
}
```

Write `sum - value` in the loop and the checker reports that the invariant is not preserved.

**Limits.**

- Loops can also use `map.keys()`, `map.values()`, `map.entries()`, `set.values()` and `set.keys()`. `[...set]`, `[...map.keys()]` and `[...map.values()]` are arrays.
- The checker does not know the order of the entries, so a claim such as `[...set][0] === 'a'` for a set with two values is not proved. Two visits without a change between them have the same order.
- The loop cannot change what it visits. Visit a copy, as in `const copy = [...set]` or `const keys = [...map.keys()]`, which keeps its values when the collection changes later.
- To name the visited values in an invariant, loop over `for (const [i, x] of copy.entries())`. Then `copy[k]` for `k < i` are the visited values, and `copy.length === set.size` holds.
- `[...map]` of a local, `set.entries()`, iterators in a variable and iterator methods such as `map.keys().next()` are rejected.

### Read a Set parameter

A `Set<unknown>` parameter supports `size` and iteration over opaque elements. A function can visit the values of a `Set<T>` or `ReadonlySet<T>` parameter with `for...of`, and `[...set]` stands for these values in insertion order, in code and in contracts.

```ts
/**
 * @pure doesMatch
 * @ensures result === [...set].every((value) => doesMatch(value))
 */
export function every<T>(set: Set<T>, doesMatch: (value: T) => boolean): boolean {
  for (const value of set) {
    if (!doesMatch(value)) return false;
  }
  return true;
}
```

Write `return true` in the loop and the checker reports a set with a value that does not match. Every array method that a contract supports works on `[...set]`.

**Limits.**

- `T` can be a type parameter. The values differ from each other by SameValueZero, and none of them is `-0`, because a `Set` stores `0` instead.
- To name the visited values in an invariant, loop over `for (const [i, value] of [...set].entries())` and read `[...set][k]` for `k < i`.
- The function cannot change the set, also where its type is `Set<T>`, so `set.add(x)` and `const other = set` are rejected, and so is `entries`. `set.values()` and `set.keys()` work in a loop and in a spread.
- A function of a package or with `@trusted` needs a `ReadonlySet<T>`, because its body is not read.
- A function can pass its own local `Set`, and change it after the call. The order of its values is then unknown.
- A parameter of a class method, and every parameter in `--isolated` mode, supports only `size` and `has`.

### Change a Map parameter

A synchronous top-level function that returns void can update a required Map of scalars with a direct `set` statement. Its other parameters must be required primitives. The postcondition reads the entries at exit, including on an early return. Calls to such functions in checked code and runtime argument checks with `--checked-exports` are unsupported.

```ts
/** @ensures map.has(key) */
export function addCount(map: Map<string, number>, key: string): void {
  map.set(key, (map.get(key) ?? 0) + 1);
}
```

### Read a Map parameter

The entries of a `Map<K, V>` or `ReadonlyMap<K, V>` parameter work in the same way: `for (const [key, value] of map)` visits them, and `[...map]` stands for them in insertion order.

```ts
/**
 * @pure doesMatch
 * @ensures none: implies(![...map].some(([k, v]) => doesMatch(v, k, map)), result === undefined)
 * @ensures one: result === undefined || (map.has(result) && doesMatch(map.get(result)!, result, map))
 */
export function findKey<K, V>(map: Map<K, V>, doesMatch: (value: V, key: K, map: Map<K, V>) => boolean): K | undefined {
  for (const [key, value] of map) {
    if (doesMatch(value, key, map)) return key;
  }
  return undefined;
}
```

Leave out the test in the loop and the checker reports a map with an entry that does not match.

**Limits.**

- The rules of a [`Set` parameter](#read-a-set-parameter) apply, with `map.set(k, v)` rejected except for the [single writable input](#change-a-map-parameter) and `get` also available to a class method and in `--isolated` mode.
- The keys differ from each other by SameValueZero, and none of them is `-0`. The values can be equal.
- A callback can use `map.get(k)`, as in `[...a].every(([k, v]) => b.get(k) === v)`.
- A callback can destructure an entry or read `entry[0]` and `entry[1]` on a named entry. In a loop, destructure it as `[key, value]`. Two entries cannot be compared because each visit makes a new array.
- To name the visited entries in an invariant, loop over `for (const [i, [key, value]] of [...map].entries())`.
- `map.keys()`, `map.values()` and `map.entries()` work in a loop and in a spread, as in `[...map.values()]`.

### Read a Map with objects

The values of a `Map` or `ReadonlyMap` parameter, or of a `Map` in a field of an object parameter, can be objects of one plain type. `get` gives the object, or `undefined` for a missing key.

```ts
interface Term {
  readonly id: number;
  readonly count: number;
}

/** @ensures terms.byName.has(name) || result === 0 */
export function countOf(terms: { readonly byName: ReadonlyMap<string, Term> }, name: string): number {
  const term = terms.byName.get(name);
  return term === undefined ? 0 : term.count;
}
```

- Read a field with `m.get(k)?.count`, or with `m.get(k)!.count` where the key is present. `for (const [key, value] of map)` names each object.
- A checked function can take the object, as in `total(term)`, or the whole parameter `m`, if it has the same types of keys and fields.

**Limits.**

- Two keys can have the same object. Two objects cannot be compared with `===`.
- The function can only read the map and its objects. A function that changes one of its parameters cannot take such a map.
- `map.values()`, returning the object of an entry, values that can be `null`, that are arrays or of a union type, `@trusted` functions, class methods and a local `new Map()` with objects are rejected.

### Return a collection or read one in a record

An object parameter can expose an optional Set through a pattern, as in `function check({ starts }: File)`, or a nullable Map through a constant such as `const chunks = store.chunks`. Check that the collection exists before reading it.

A synchronous top-level function can return an empty collection, a local or a parameter, and can read a collection field of a record parameter with `size`, `has` or, for a map, `get`.

```ts
/** @ensures result.size <= words.length */
export function lengths(words: readonly string[]): Map<string, number> {
  const seen = new Map<string, number>();
  for (const word of words) seen.set(word, word.length);
  return seen;
}

/** @ensures result === index.names.has(name) */
export function has(index: { readonly names: ReadonlySet<string> }, name: string): boolean {
  return index.names.has(name);
}
```

A postcondition describes the entries at return. The result type can be mutable or readonly and can include `null` or `undefined`.

**Limits.**

- A returned parameter still refers to the caller's collection, so calls to functions that return collections are rejected. A call can forward a record parameter with required Set fields of the same element type. Other collection fields in calls and checked exports with these fields or results are unsupported.
- In an array of collections only the size is available, as in `sets[i].size`. To read entries, pass a collection separately.
