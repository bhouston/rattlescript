---
title: Arrays, Map and Set
sidebar_label: Arrays, Map and Set
---

# Arrays, Map and Set

A function can read an array parameter, call the array methods with inline callbacks, build a new array and use a local `Map` or `Set`. [`.vts` modules](../vts.md) and JSDoc contracts use the same rules.

Each section covers one task. Most end with a list of limits, which you need only when a check rejects your code.

## Check array callbacks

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

Each method behaves as JavaScript defines it, so `every` is true on an empty array and `map` returns a new array of the same length. Remove the second precondition and the addition can overflow for some element. The checker reports `Unsafe integer arithmetic` inside the callback even though no contract mentions it.

On a string array, `words.filter(Boolean)` drops empty strings. It keeps whitespace and the text `"0"`. The checker treats the global `Boolean` here as `word => word !== ""`.

**Limits.**

- An array parameter has the type `readonly number[]`, `ReadonlyArray<number>`, `number[]` or `Array<number>`. The function can read the array, pass it to another checked function or [return it](#return-an-array), but not change it.
- Elements are numbers, bigints, booleans or strings, and can be [`null` or `undefined`](../supported/values.md#values-that-can-be-null-or-undefined). They can also be [records](#read-an-array-of-records) or [values of any type](../supported/values.md#arrays-of-any-values).
- A callback is an arrow with one or two parameters and either an expression body or a block with scalar `const` locals, `if` statements and a return on every path. In TypeScript and JavaScript files it can also be the name of such an arrow [declared in the function](../supported/functions.md#functions-inside-functions). It can read captured bindings and other arrays, but cannot call executable functions or library methods.
- The checks inside a callback must hold at every index. This is stricter than JavaScript, which stops `some`, `find` and `findIndex` at the first match.
- A [numeric type](../numbers.md) on a callback parameter or result, as in `bytes.map((x: uint8) => x + 1)`, is an obligation: the proof has to show that every value fits.
- Bind a `map` result or an array-returning call directly to a `const`, or return it. A callback can return a boolean, as in `lines.map(line => line !== "")`. You can also build a `boolean[]` with `push`.
- A checked function can read a literal passed directly as an argument, as in `head([42])`, or a list of scalar literals frozen with `Object.freeze` in a module constant.
- A proof can use that `filter` keeps the matching elements in their order. `xs.filter((x) => x > 0).length` counts the matches, but the exact number needs a loop or a fold invariant.
- The result of `find` can be `undefined`. [Compare it or use `??`](../supported/values.md#values-that-can-be-null-or-undefined) before you use the value. Class methods cannot use `find`.
- `find`, `findIndex`, `findLast`, `findLastIndex`, `indexOf`, `lastIndexOf`, `map` and `filter` cannot stand inside another callback or a quantifier. Array methods that this page does not list, function references, a `thisArg` and the third callback parameter are rejected.

You can destructure a slice or a freshly sorted array directly, as in `const [a, b] = xs.slice(start, start + 2)`. Prove the array has a value at each position you bind.

## Copy or map with Array.from

For a dense array of scalars, `Array.from(xs)` creates a shallow copy in order. A mapper can read the element and its index, as in `map`: `Array.from(['a', 'bbb'], s => s.length)` gives `[1, 3]`. Both forms assume the standard array iterator. Custom iterators, strings and a `thisArg` are unsupported.

For a named array of strings, booleans or bigints, `Array.from(new Set(xs))` and `[...new Set(xs)]` keep the first occurrence of each value. The result is at most as long as the input. Proofs about exact positions among duplicates can exceed the solver budget.

With `Array.from({ length: n }, (_, i) => i)`, the mapper gets `undefined` and the index at every position. The length must be a nonnegative integer no larger than 4294967295. The object literal must contain just the length property.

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

A loop forgets a local array like any other local, so it needs invariants for the length and contents. VerifyScript [guesses them from the postconditions](loops.md#infer-invariants-for-sums-counts-maxima-and-searches), so write those that it does not find.

**Limits.**

- Initialize the local with an array literal or a new array, as in `xs.slice()`, `[...xs]` and `xs.map(f)`. Give an empty literal a type, as in `const r: int[] = []`, unless the function returns it.
- Only `push` and `r[i] = e` change the array. `r[i] = e` must write within the current length. `push` must not grow the array past 2^32 - 1 elements, so a loop without a bound on its iterations is reported.
- The array cannot escape while it can still change. You can read it, return it, or pass it to a checked function that does not return an array. A second name for it, a new value for the binding and the result of `push` are rejected.
- Array parameters stay read-only, because the caller could hold another reference.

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

The invariant describes the accumulator before the element at index `i` is visited. It must hold for the initial value at index 0, and each step must preserve it. Without it, nothing is known of the accumulator in the step, so this sum is reported as `Unsafe integer arithmetic` or `Conversion to int requires a safe integer`.

**Limits.**

- An invariant can refer to the accumulator, the index and captured bindings, but not to the current element.
- In TypeScript and JavaScript, write the invariant in a [comment before the callback](../loop-invariants.md#give-reduce-an-invariant).
- A `reduce` in a `.vts` contract has no invariants. Except for [left-to-right sums from zero](../loop-invariants.md#sum-an-array-in-order), a caller knows nothing of a `reduce` in a postcondition of a callee. State the facts that callers need as separate guarantees.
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

- `includes`, `indexOf` and `lastIndexOf` treat `0` and `-0` as equal. `includes` finds `NaN` and the other two never do, as in JavaScript. On a named scalar array, `indexOf(value, start)` accepts a safe integer. A negative start counts back from the end, stopping at the beginning.
- On a TypeScript scalar array, `xs.at(i)` accepts a safe integer. It counts negative positions from the end and returns `undefined` outside the array.
- `xs.slice(start, end)` takes zero to two positions. A position needs a proof that it is a safe integer, unless it is a `number` parameter, whose fraction JavaScript cuts off.
- `xs.join(separator)` works on an array of strings without `null` and `undefined`. It is exact for an array literal, for a [constant array](../supported/arrays.md#lookup-tables), for an array whose length is known to be at most 3, and for [the parts of a split](../strings.md#join-the-parts-of-a-split). For a longer array the checker knows only that the result contains each element and how it starts and ends. Convert the elements of a `bigint[]` or `int[]` first, as in `xs.map((x) => String(x)).join(', ')`.
- A spread can be a named array, a `map`, `filter` or `slice` of one, an array-returning call or a local array. Every part needs the same element type. Strings and a local `Map` or `Set` cannot be spread.
- Bind the result of `slice` or a spread directly to a `const`, or return it. `filter`, `slice` and `map` can follow each other, as in `return xs.filter((x) => x > 0).slice(0, 3)`.
- A result of `filter`, `slice` or `map` needs a `const` where the read may not run, as after `&&` or in `?:`, and in the condition of a loop. A contract or a callback can read only its length, as in `xs.filter(...).length`.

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
- With a `NaN` in the array nothing is known about the order, only that the elements are the same. A precondition such as `xs.every((v) => !Number.isNaN(v))` excludes it.
- `sort` needs an array that the function made and that has no other name, such as `xs.slice()`, `[...xs]` or a local built with `push`. The array of a parameter is rejected. `xs.toSorted((a, b) => a - b)` gives a new array.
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

- **Read a field** with `items[i].price`. The index must be valid.
- **Name an element** with `const item = items[i]`, `for (const item of items)`, `for (const [i, item] of items.entries())` or the parameter of a callback. A pattern works in the same places, as in `for (const { price, tag: name } of items)`.
- **Search and copy** with `every`, `some`, `find`, `findIndex`, `findLast`, `findLastIndex`, `map`, `reduce`, `filter`, `slice` and `at`. `filter` and `slice` make a new array of the same records.
- **Sort** with `items.toSorted((a, b) => a.price - b.price)`, by one `number` field. A precondition has to exclude `NaN`, as in `items.every((item) => !Number.isNaN(item.price))`.
- **Build** a new array with `[...items, { price: 1, tag: '' }, other[0]]`, with `map` and a callback that returns a new object or an element, or with [`push`](#build-an-array-with-push) to `const kept: Item[] = []`.
- **Pass** the array or an element to another checked function. For the array, both functions must declare each field with the same type.
- **Return** an element, as in `Item | undefined`, or an array of elements, as in `readonly Item[]`. The contract can read their fields, as in `@ensures result === undefined || result.tag === tag`.

**Limits.**

- The result of `find` can be `undefined`. Test it as in `if (hit)` or `hit === undefined`, or read a scalar field with `hit?.price`.
- `let best = items[0]` keeps an element that an assignment can replace, as in `if (item.price < best.price) best = item`.
- `===` between two elements asks whether they are the same object. Equal fields do not prove that, and one object can be in an array twice or in two arrays. `includes`, `indexOf` and `lastIndexOf` look for an element by identity too. Use `some` or `findIndex` to compare fields.
- Changes to an element or to a new object, such as `next[0].price = 2`, are rejected. A function that [changes a record](records.md#change-a-record), or calls one that does, cannot take an array of records, because an element could be the object that changes.
- An element cannot be a condition if TypeScript accepts `''` or `0` for its type, as for `{ length: number }`. Compare it with `undefined`.
- The elements can have a [tagged union](records.md#pass-a-tagged-union) as their type. A field that only some members have is read where the tag of that element is known, as in `shapes.filter((s) => s.kind === 'square' && s.side > 3)`.
- Of an array in a field of an element, a function can read [only the length](records.md#read-an-array-in-a-field).
- Elements can be [`null` or `undefined`](../supported/values.md#arrays-and-objects-that-can-be-missing), as in `readonly (Item | null)[]`.
- A [function of a package](../contracts.md#contracts-of-packages) can take a `readonly` array of objects whose fields are all `readonly`.
- A class method can [read such an array](../classes/fields.md#read-an-array-of-objects-in-a-method) in a parameter or in a field.

## Make room to append

A JavaScript array can hold at most 4294967295 elements. At that length, `xs[xs.length] = value` sets a property without increasing the length and `xs.push(value)` throws a `RangeError`. To prove that one append grows the array, require `xs.length < 4294967295`. When replacing an existing record with `words.splice(0, 1, { start })`, `words.length > 0` ensures that one element is removed to make room.

If a loop appends one value for every record, bound the sum of the lengths before the loop.

```ts
type Item = { name: string };

/**
 * @requires errors.length + items.length <= 4294967295
 * @ensures items.length === old(items.length)
 * @ensures errors.length === old(errors.length) + items.length
 */
export function collect(items: Item[], errors: string[]): void {
  for (const item of items) errors.push(item.name);
}
```

## Return an array

A function can return `readonly number[]` or `number[]`, and the type decides what the caller can do with the result.

```ts
/** @ensures result.length <= xs.length */
export function tail<T>(xs: readonly T[]): T[] {
  return xs.slice(1);
}
```

With `readonly number[]`, the function can return any array, also a parameter. With `number[]` or `Array<number>`, the caller can change the array, so each `return` needs a new one or a parameter of the same type. A new one is an array literal, `[...xs]`, `map`, `filter`, `slice`, `split`, a local array that the function made, or a call of another checked function that always makes one.

A postcondition can say with `===` or `!==` whether the result is a parameter itself, as in `@ensures result !== lines`.

**Limits.**

- Only the array is new. Objects in it are the same objects as in the array that they come from.
- If a checked function always returns a new array of numbers, bigints or strings, a caller can bind it to a local and change it, as in `const r = tail(xs); r.push(1)`. When the function can return an input, the caller can only read the result, and must copy it to return it as `number[]`.
- Copy a parameter first to return it from an `async` function, in an array of objects as `T[]`, or where the result can be missing.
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

- `flatMap` works in executable code only. An array literal in the callback has no spreads.
- The callback can choose between literals, as in `values.flatMap((v, i) => (v > 0 ? [i] : []))`. All of them are empty or have one length, and at least one is not empty. A proof knows the order of the results and that each comes from an element that passes the test, but not their exact number.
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

Keys compare as in JavaScript: `NaN` matches `NaN`, and `0` matches `-0`.

**Limits.**

- Keys and values are bigints, numbers, booleans or strings, and in a function they can include `null` and `undefined`. A `Map` parameter can also have [objects as its values](#read-a-map-with-objects) or [as its keys](#object-keys).
- `get` returns `undefined` for a missing key. [Compare it](../supported/values.md#values-that-can-be-null-or-undefined), write `m.get(k) ?? fallback`, or write `m.get(k)!`, which obliges you to prove that the key is present (`Map key may be missing`). JavaScript code has no `!`, but a contract in a comment can use it.
- The size is zero exactly when no key is present. Other counting facts, such as two different present keys implying a size of at least two, are not known.
- A local cannot get a second name or a new value, and cannot be created from an iterable. It can be passed to a function with a readonly parameter. `set`, `add`, `delete` and `clear` must be statements.
- `for...of` and spreads read the entries of a [local](#visit-a-local-map-or-set), of a [`Set` parameter](#read-a-set-parameter) and of a [`Map` parameter](#read-a-map-parameter). `forEach` is rejected.
- A parameter of a class method must be a `ReadonlyMap` or a `ReadonlySet` with keys that are not `null` or `undefined`, and `get` needs `??` or `!` there.

### Object keys

A synchronous top-level function can use `has` and `get` on a required `Map`, `ReadonlyMap` or `WeakMap` parameter whose keys and values are objects. Two objects with equal fields can be different keys. A miss returns `undefined`.

```ts
type Node = { readonly a: number };

/** @ensures copies.has(value) || result === value */
export function copyOf(value: Node, copies: ReadonlyMap<Node, Node>): Node {
  return copies.get(value) ?? value;
}
```

In JavaScript, use `@param {object} value`, `@param {WeakMap<object, object>} copies` and `@returns {object}`. Writes to the map, loops over it, checked export guards and calls to these functions from other checked functions are rejected.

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
- The checker does not know the order of the entries, so a claim such as `[...set][0] === 'a'` for a set with two values is not proved.
- The loop cannot change what it visits. Visit a copy, as in `const copy = [...set]`, which keeps its values when the collection changes later.
- To name the visited values in an invariant, loop over `for (const [i, x] of copy.entries())`. Then `copy[k]` for `k < i` are the visited values, and `copy.length === set.size` holds.
- `[...map]` of a local, `set.entries()` and iterators in a variable are rejected.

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

- The function cannot change the set, also where its type is `Set<T>`, so `set.add(x)` and `const other = set` are rejected.
- The values differ from each other, and none of them is `-0`, because a `Set` stores `0` instead.
- To name the visited values in an invariant, loop over `for (const [i, value] of [...set].entries())` and read `[...set][k]` for `k < i`.
- A function of a package or with `@trusted` needs a `ReadonlySet<T>`, because its body is not read.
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

The entries of a `Map<K, V>` or `ReadonlyMap<K, V>` parameter work in the same way: `for (const [key, value] of map)` visits them, and `[...map]` stands for them in insertion order, and a callback can use `map.get(k)`, as in `[...a].every(([k, v]) => b.get(k) === v)`.

**Limits.**

- The rules of a [`Set` parameter](#read-a-set-parameter) apply. `map.set(k, v)` is rejected except for the [single writable input](#change-a-map-parameter). `get` is also available to a class method and in `--isolated` mode.
- The keys differ from each other. The values can be equal.
- A callback can destructure an entry or read `entry[0]` and `entry[1]` on a named entry. In a loop, destructure it as `[key, value]`. Two entries cannot be compared because each visit makes a new array.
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

Read a field with `m.get(k)?.count`, or with `m.get(k)!.count` where the key is present. `for (const [key, value] of map)` names each object. A checked function can take the object, as in `total(term)`, or the whole map.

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

A postcondition describes the entries at return.

**Limits.**

- A returned parameter still refers to the collection of the caller, so calls to functions that return collections are rejected. A call can forward a record parameter with required Set fields of the same element type. Other collection fields in calls and checked exports with these fields or results are unsupported.
- In an array of collections only the size is available, as in `sets[i].size`. To read entries, pass a collection separately.
