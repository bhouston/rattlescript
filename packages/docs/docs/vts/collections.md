---
title: Arrays, Map and Set
sidebar_label: Arrays, Map and Set
---

# Arrays, Map and Set

Read arrays with callbacks, build new ones, and use `Map` and `Set`. The examples are [`.vts` modules](../vts.md) and TypeScript files with JSDoc contracts. The rules are the same in both.

## Check array callbacks

Array parameters may contain numeric, bigint, boolean or string elements, which can also be [`null` or `undefined`](../supported/values.md#values-that-can-be-null-or-undefined). The type can be `readonly number[]`, `ReadonlyArray<number>`, `Readonly<number[]>`, `number[]` or `Array<number>`. With the last two, the function can only read the array or pass it directly to another checked function. An alias, such as `type Row = readonly number[]`, is the same as the type that it names, also if another file declares it. An alias with type parameters is rejected. An element can have an alias of `number`, `bigint`, `boolean` or `string`, such as `type Id = number`. Elements can also be [records](#read-an-array-of-records) or [values of any type](../supported/values.md#arrays-of-any-values). String and boolean arrays support length, indexed reads, `for...of`, bounded quantifiers and predicate callbacks; mapped results and mutable local arrays can also hold strings.

In [arrays.vts](https://github.com/bhouston/verifyscript/blob/main/examples/native/arrays.vts), `every`, `findIndex` and `map` take inline arrow callbacks over a readonly dense array. The checker models them exactly: `every` is true and `some` is false on an empty array, `findIndex` returns the least matching index or `-1`, `find` returns the element there or `undefined`, `findLastIndex` and `findLast` do the same for the greatest one, and `map` returns a fresh array of the same length whose element `i` is the callback applied to `xs[i]` and `i`.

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

Remove the second precondition and the addition can overflow for some element. The checker reports `Unsafe integer arithmetic` inside the callback even though no contract mentions it.

- A callback is an arrow with one or two simple parameters and either an expression body or a block with scalar `const` locals, `if` statements and returns on every path. In TypeScript and JavaScript files it can also be the name of a `const` with such an arrow, [declared in the function](../supported/functions.md#functions-inside-functions). Its parameters and locals can shadow outer names. It can read captured bindings, other arrays and call specification functions inside contracts. It cannot call executable functions or library methods.
- Callback obligations are checked for every index. This is stricter than JavaScript, which stops `some`, `find` and `findIndex` at the first match, and `findLast` and `findLastIndex` at the last one.
- A [numeric type](../numbers.md) on a parameter or the result, as in `bytes.map((x: uint8) => x + 1)`, `xs.map((x): uint8 => 1)` and `forall(0, n, (i: uint8) => ...)`, is an obligation. The proof has to show that every value fits, in code and in contracts, and also for elements after the one where `some`, `find` or `findIndex` stops. In a contract, an earlier clause can give the facts for it. Behind `&&` or `||`, only the cases that reach the callback count. In JavaScript, write `(/** @type {uint8} */ x) => ...`, or `@param` and `@returns` in a comment directly before the arrow. The contract of a package cannot have such a type, because nothing proves it there. An alias of a numeric type is rejected, and so is an object type with such a field unless it is the type that the array gives its elements.
- Bind a `map` result or an array-returning call directly to a `const`, or return it. Contracts and callers can use `result.length`, `result[i]`, quantifiers and callbacks on the result. A literal such as `[a, b]` is also an array value. The emitted JavaScript keeps the original call.
- `filter` returns the matching elements in their original order. Contracts can use that every kept element matches, that the result is no longer than the source, that it has the same length exactly when every element matches, and the order of kept elements. `xs.filter((x) => x > 0).length` counts the matches without a name for the result, and equals the same count in a contract. Other counting facts, such as the exact number of matches, need a loop or a fold invariant. Some false claims about filtered elements end as an inconclusive solver result instead of a counterexample.
- The result of `find` can be `undefined`. [Compare it or use `??`](../supported/values.md#values-that-can-be-null-or-undefined) before you use the value. `xs.find((x) => x > 0) ?? 1` returns a match that is `0`, as in JavaScript. Class methods cannot use `find`.
- `find`, `findIndex`, `findLast`, `findLastIndex`, `indexOf`, `map` and `filter` cannot stand inside another callback or a quantifier. Array methods that this guide does not list, function references, a `thisArg` and the trailing `array` callback parameter are also rejected.

## Flatten an array of parts

In executable code, `flatMap` accepts an inline arrow whose expression returns a nonempty array literal of scalars without spreads. For `xs.flatMap((x, i) => [x, i])`, VerifyScript checks both expressions at each input position and tracks the output order. The length is twice the input length up to JavaScript's maximum array length.

A callback can also split a string on a nonempty literal separator. Each output is a substring of an input and excludes the separator. The verifier does not know the exact count or order of these parts. Consecutive separators can produce empty strings, so the filter below matters.

```ts
/** @ensures result.every(part => part.length > 0 && !part.includes('.')) */
export function names(paths: string[]): string[] {
  return paths.flatMap((path) => path.split('.')).filter((part) => part !== '');
}
```

## Search, copy and join arrays

`includes`, `indexOf`, `slice` and spread work on every array of scalars. Nothing changes the original array.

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

- `xs.includes(x)` is true if an element equals `x`, and `xs.indexOf(x)` returns the first index of one or `-1`. As in JavaScript, both treat `0` and `-0` as equal, `includes` finds `NaN` and `indexOf` never does. A second argument is rejected.
- `xs.slice(start, end)` takes zero to two safe integers. A negative position counts from the end, and both positions clamp to the array, so `slice` never fails.
- `xs.join(separator)` works on an array of strings without `null` and `undefined`. It is exact for an array literal, for an array whose length is known to be at most 3, and for [the parts of a split with their own separator](../strings.md#join-the-parts-of-a-split). For a longer array the checker knows that the result contains each element, how it starts and ends, and that the same elements and separator give the same text. Convert the elements of a `bigint[]` or `int[]` first, as in `xs.map((x) => String(x)).join(', ')`.
- `[...xs, x]`, `[x, ...xs]` and `[...a, ...b]` copy each array in order. A spread can also be a `map`, `filter` or `slice` of a named array, an array-returning call or a local array that still changes. Every part needs the same element type, so an `int` array does not spread into a `number` array. Strings and a local `Map` or `Set` cannot be spread. [`[...map]`](#read-a-map-parameter) works only on its own.
- JavaScript throws a `RangeError` for an array of more than 2<sup>32</sup> - 1 elements, so a proof can use that the code after a spread runs only if the array is not longer. An assertion [cannot call a function with such a proof](../strings.md#the-longest-string).
- Bind the result of `slice` or a spread directly to a `const`, or return it. `filter`, `slice` and `map` can follow each other there, as in `return xs.filter((x) => x > 0).slice(0, 3)`. A local array that changes later must start as a literal without spreads.
- The result of `filter`, `slice`, `map` or a checked function needs no name in a `return`, an `if` condition, an assignment, the value of a local or `for (const x of xs.filter(...))`. Read it by index, with `length` or with a method such as `some` or `reduce`. It needs a `const` where the read may not run, as after `&&` or in `test ? xs.slice(1)[0] : 0`, in the condition of a loop, and in a method outside `for...of`. It also needs one if the array calls a function and something to its left has a call or a check of its own, as in `ys[0] === xs.slice(from(n)).slice(1).length`, because JavaScript evaluates that first. A contract or a callback can read only the length, as in `xs.filter(...).length`.
- A `const` can choose between two arrays with elements of the same type, as in `const shown = all ? xs : xs.filter((x) => x > 0)`. Either can be `[]`.

## Fold an array with reduce

`reduce((acc, x) => e, init)` and `reduce((acc, x, i) => e, init)` need an explicit initial value. Without one, JavaScript throws on an empty array. `reduceRight` is rejected. Write fold invariants at the start of a block body, before the single `return`:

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

An invariant can refer to the accumulator, the index and captured bindings, but not to the current element. It describes the state before the element at index `i` is visited. The checker proves it by induction, like a loop invariant: the initial value satisfies it at index 0, and one step from any accumulator that satisfies it at an index below the length produces a value that satisfies it at the next index. The result satisfies the invariant at the array length. The callback's own obligations, such as overflow, are checked in that arbitrary step state.

Without an invariant the accumulator is unconstrained in the step, so a sum that has to be an `int`, as here, is reported as `Unsafe integer arithmetic` or `Conversion to int requires a safe integer`. Bounds on the elements alone are not enough. The only fact known about the result is that it equals the initial value for an empty array. Invariants are erased from emitted JavaScript. In TypeScript and JavaScript, write them in a [comment before the callback](../jsdoc.md#loop-invariants-and-assertions) instead, as in `scores.reduce(/** @invariant 0 <= sum && sum <= 100 * i */ (sum, s, i) => sum + s, 0)`. A `reduce` inside a native contract cannot use a block body, so it has no invariants there. A caller sees a `reduce` in a callee's postcondition as an unconstrained value. State the facts it needs as separate guarantees.

## Read an array of records

The elements of an array parameter can be records, with the same types and the same assumptions as a [record parameter](records.md#pass-a-record):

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

The contract of a function that returns an element can read its fields too:

```ts
/** @ensures result === undefined ? items.every((item) => item.tag !== tag) : result.tag === tag */
export function byTag(items: readonly Item[], tag: string): Item | undefined {
  return items.find((item) => item.tag === tag);
}
```

- Read a field with `items[i].price` or `items[i].min.x`. The index must be valid, as for every array.
- An element can have a name in `const item = items[i]`, in `for (const item of items)`, in `for (const [i, item] of items.entries())` and as the parameter of a callback. A pattern works in the same places, as in `for (const { price, tag: name } of items)`, without defaults and rest elements.
- `let best = items[0]` keeps an element that an assignment can replace, as in `if (item.price < best.price) best = item`. The new value is another element, also of another array, a new object, `null` or `undefined`, and `let best: Item | null = null` starts without one. A name such as `const first = best` keeps the object that `best` had there. In a loop, an invariant can say that there is an element with `best !== undefined`. A loop needs none if all elements are from one array, each assignment gives `best` the element at its counter, or the one of `for...of`, and it started as `items[0]`. For an array in a field, give the array a name first, as in `const items = order.items`.
- `every`, `some`, `find`, `findIndex`, `findLast`, `findLastIndex`, `map` and `reduce` take callbacks over records. `items.at(i)` counts a negative `i` from the end and gives `undefined` outside the array.
- `const next = [...items, { price: 1, tag: '' }, other[0]]` makes a new array of new objects, elements and [record parameters](records.md#pass-a-record). `const kept: Item[] = []` starts an array that [`push`](#build-an-array-with-push) can add them to. An object literal can hold an element too, as in `{ item: items[0], count: 2 }`, and so can a new array of such literals. A literal lists its fields by name, without spread, getters and methods.
- `items.map((item) => ({ tag: item.tag, price: 0 }))` makes an array of new objects. The callback can also return an element, as in `item.price > 9 ? { tag: item.tag, price: 9 } : item`. A type for the result goes on the `const` or the function, not on the callback.
- A new object is not known to be the same as any other one, nor to be a different one. A proof can use its fields but not `next[0] !== items[0]`.
- `items.toSorted((a, b) => a.price - b.price)` sorts by one `number` field, and `b.price - a.price` sorts from high to low. The new array has the same objects, and those with equal prices keep their order. The order is known only if no price is `NaN`, so a precondition such as `items.every((item) => !Number.isNaN(item.price))` has to say so for a `number`. An `int` needs none. Every other comparison is rejected.
- `items.includes(e)` and `items.indexOf(e)` look for an element by identity, where `e` is an element such as `other[i]` or the result of `find`. `indexOf` gives the first position of an object that is there twice. An `e` that is `undefined` is never found. A new object such as `{ price: 1, tag: '' }` is rejected there, because it is never found either. Use `some` or `findIndex` to compare fields.
- `const cheap = items.filter((item) => item.price < 10)` and `const rest = items.slice(1)` make a new array of the same records, with all of these uses. So does a chain, as in `items.filter(...).slice(0, 3)`. The result needs no name where a statement always reads it, as in `return items.filter(...)[0]`.
- The result of `find` can be `undefined`. Test it as in `if (hit)` or `hit === undefined`, or read a scalar field with `hit?.price`. `items[i] === undefined` says whether the index is outside the array.
- Pass the array, or an element such as `items[i]`, to another checked function. For the array, both functions must declare each field with the same type.
- A function can return an element, as in `Item` or `Item | undefined`, or an array of elements, as in `readonly Item[]` or `Item[]`. An alias can name the type, and without a type the inferred one counts if an array parameter has these elements. The value is an element, a new object, a record parameter, `undefined`, an array of them, or a call of another such function, also in `test ? items[0] : undefined`. Bind the call to a `const`, or return it. Each field needs the same type in the result as in the array. A result that can be `null` follows [other rules](../supported/values.md#arrays-and-objects-that-can-be-missing).
- `===` between two elements, such as `items[0] === items[1]` or `items.some((item) => item === result)`, asks whether they are the same object, as in JavaScript. Equal fields do not prove that, and one object can be in an array twice or in two arrays. The same object has the same fields. A counterexample has a line such as `items[0] === items[1]: true` for elements that are one object.
- Changes to a new object, such as `next[0].price = 2`, are rejected, and so are changes to an array other than `push` to one that started as a literal without spreads. That array cannot get a second name while it can change, so copy it with `kept.slice()`. Comparing an element with a [record parameter](records.md#pass-a-record) or an object inside an element is rejected too.
- An element cannot be a condition if TypeScript accepts `''` or `0` for its type, as for `{ length: number }` or a type without a required field. Compare it with `undefined`.
- The elements can have a [tagged union](records.md#pass-a-tagged-union) as their type, as in `readonly Shape[]`. A field that only some members have is read where the tag of that element is known, as in `shapes.filter((s) => s.kind === 'square' && s.side > 3)`, and its range holds for the elements with that tag. A function can return such an element or an array of them. A field with different types in the members cannot be read. A field of the elements can have such a union as its type too, as in `orders[i].state.kind`.
- A [function of a package](../contracts.md#contracts-of-packages) can take a `readonly` array of objects whose fields are all `readonly`. A call proves the range of every field of every element.
- A function that [changes a record](records.md#change-a-record), or calls one that does, cannot take an array of records, because an element could be the object that changes.
- An element can have a field with an array. A function can read [only the length](records.md#read-an-array-in-a-field), as in `orders[i].items.length`. To read more, give the function the array as a parameter of its own.
- Elements can be [`null` or `undefined`](../supported/values.md#arrays-and-objects-that-can-be-missing), as in `readonly (Item | null)[]`.
- A class method can [read such an array](../classes/fields.md#read-an-array-of-objects-in-a-method) in a parameter or in a field, without elements that can be missing.

## Build an array with push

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

The checker treats the local as a fresh array with its own length. `push(a, b)` writes at the current length and grows it, and must not grow the array past 2^32 - 1 elements, so a loop without a bound on its iterations is reported. `r[i] = e` must write within the current length. In JavaScript, writing at or past the length grows the array or leaves holes. Like any other local, a loop forgets the array, so it needs invariants for the length and contents. VerifyScript [guesses them from the postconditions](loops.md#infer-invariants-for-sums-counts-maxima-and-searches), so write those that it does not find. Pushing to the array that a `for...of` loop is visiting makes the measure fail.

- Initialize the local with an array literal. Annotate an empty literal, as in `const r: int[] = []` or `const names: string[] = []`, unless the function returns it.
- The array cannot escape while it can still change. Read it with `.length`, indexing, array callbacks, `for...of` and specification or lemma calls, and return it. It can also be passed to a checked function that does not return an array, which reads its current state. Assigning it to another binding, passing it to a function that returns an array, reassigning it and using the result of `push` are rejected.
- Only `push` and `r[i] = e` change the array. Other methods such as `pop`, compound assignment to an element and spread arguments are rejected. Array parameters stay readonly because the caller could hold another reference.

## Return an array

A function can return `readonly number[]` or `number[]`. The type decides what code that is not checked can do with the result:

- With `readonly number[]`, the function can return any array, also a parameter. The result can also be [`null` or `undefined`](../supported/values.md#arrays-and-objects-that-can-be-missing).
- With `number[]` or `Array<number>`, the caller can change the array, so each `return` needs a new one: an array literal, `[...xs]`, `map`, `filter`, `slice`, `split`, a local array that the function made, or a call of another checked function with such a result. To return a parameter, copy it, as in `[...xs]`, or `xs.slice()` for an array of objects.

```ts
/** @ensures result.length <= xs.length */
export function tail<T>(xs: readonly T[]): T[] {
  return xs.slice(1);
}
```

Only the array is new. Objects in it are the same objects as in the array that they come from. Checked code can only read the result of a call, so `const r = tail(xs); r.push(1)` is rejected. A function with `@trusted` and a function that a class method calls need `readonly number[]`. A result can also be [an object that holds arrays](records.md#return-an-object-with-an-array).

## Use Map and Set

Read a `ReadonlyMap<K, V>` or `ReadonlySet<K>` parameter with `size`, `has` and `get`, or create an empty local with `new Map<K, V>()` or `new Set<K>()` and change it with `set`, `add`, `delete` and `clear`. Keys and values are `bigint`, `number`, `int`, `boolean` or `string`. A readonly parameter of a checked top-level function can also use a range such as `uint8`. In [inventory.vts](https://github.com/bhouston/verifyscript/blob/main/examples/native/inventory.vts), `stock` requires the item to be present and `distinct` counts different values.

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

The checker models a collection as the set of keys present, a value for each key and the size. Keys compare by SameValueZero like JavaScript: `NaN` matches `NaN`, and `0` matches `-0`. Setting a key that is already present keeps the size, and deleting a missing key does nothing. The size is zero exactly when no key is present. Other counting facts, such as two different present keys implying a size of at least two, are not known.

- `get` returns `undefined` for a missing key. [Compare it](../supported/values.md#values-that-can-be-null-or-undefined), write `m.get(k) ?? fallback`, or write `m.get(k)!`, which obliges the key to be present (`Map key may be missing`). JavaScript code has no `!`, but a contract in a comment can use it. Class methods need `??` or `!`.
- Keys and values in a function can include `null` and `undefined`, as in `Map<string | null, number>` and `Set<string | undefined>`. The two missing values are distinct keys. Class methods still require keys without either value.
- `for...of` and spreads read the entries of a [local](#visit-a-local-map-or-set), of a [`Set` parameter](#read-a-set-parameter) and of a [`Map` parameter](#read-a-map-parameter). `forEach` is rejected.
- A parameter of a method must be a `ReadonlyMap` or a `ReadonlySet`, because the caller may hold another reference. A local cannot be aliased, reassigned, or created from an iterable. It can be passed to a function with a readonly parameter, which reads its current state. `set`, `add`, `delete` and `clear` must be statements.
- Object keys are rejected because they compare by identity. Engine limits on the number of entries are outside the model.

### Return a collection or read one in a record

A synchronous top-level function can return an empty collection, a local or a parameter. The result type can be mutable or readonly and can include `null` or `undefined`. A postcondition describes the entries at return.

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

Read a collection field of a record parameter with `size`, `has` or, for a map, `get`. In an array of collections only the size is available, as in `sets[i].size`. To read entries, pass a collection separately.

A returned parameter still refers to the caller's collection. VerifyScript rejects calls returning collections because a caller could change the original through the result. Calls to functions that read a collection field and checked exports with these fields or results are also unsupported.

### Visit a local Map or Set

`for (const x of set)` visits each value of a local `Set` once, and `for (const [key, value] of map)` each entry of a local `Map`. Loops can also use `map.keys()`, `map.values()`, `map.entries()`, `set.values()` and `set.keys()`:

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

- The checker does not know the order of the entries. A claim that depends on insertion order, such as `[...set][0] === 'a'` for a set with two values, is not proved. Two visits without a change between them have the same order.
- The loop cannot change what it visits, because JavaScript would then also visit new entries and skip deleted ones. Visit a copy, as in `const copy = [...set]` or `const keys = [...map.keys()]`. The copy keeps its values when the collection changes later.
- To name the visited values in an invariant, make a copy and loop over `for (const [i, x] of copy.entries())`. Then `copy[k]` for `k < i` are the visited values, and `copy.length === set.size` holds.
- `[...set]`, `[...map.keys()]` and `[...map.values()]` are arrays. `[...map]` of a local is rejected, because an entry has no name.
- `forEach`, `set.entries()`, iterators in a variable and iterator methods such as `map.keys().next()` are rejected.

### Read a Set parameter

A function can also visit the values of a `Set<T>` or `ReadonlySet<T>` parameter with `for...of`. In a contract and in code, `[...set]` stands for these values in insertion order, so every array method that a contract supports works on it:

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

Write `return true` in the loop and the checker reports a set with a value that does not match.

- `T` can be a type parameter. The values differ from each other by SameValueZero, and none of them is `-0`, because a `Set` stores `0` instead.
- To name the visited values in an invariant, loop over `for (const [i, value] of [...set].entries())` and read `[...set][k]` for `k < i`.
- The function cannot change the set, also where its type is `Set<T>`. A function of a package or with `@trusted` needs a `ReadonlySet<T>`, because its body is not read. `set.add(x)`, `forEach`, `entries` and `const other = set` are rejected. `set.values()` and `set.keys()` work in a loop and in a spread.
- A function can pass its own local `Set`, and change it after the call. The order of its values is then unknown.
- A parameter of a class method, and every parameter in `--isolated` mode, supports only `size` and `has`.

### Read a Map parameter

The entries of a `Map<K, V>` or `ReadonlyMap<K, V>` parameter work in the same way. `for (const [key, value] of map)` visits them, and `[...map]` stands for them in insertion order:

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

- The keys differ from each other by SameValueZero, and none of them is `-0`. The values can be equal.
- `map.get(k)` is the value of the entry with that key, or `undefined` without one. A callback can use it too, as in `[...a].every(([k, v]) => b.get(k) === v)`.
- Name the key and the value where an entry is visited, or read `[...map][i][0]` and `[...map][i][1]`. An entry itself has no name, and two entries cannot be compared, because each visit makes a new array.
- To name the visited entries in an invariant, loop over `for (const [i, [key, value]] of [...map].entries())`.
- `map.keys()`, `map.values()` and `map.entries()` work in a loop and in a spread, as in `[...map.values()]`.
- `map.set(k, v)`, `forEach` and `const other = map` are rejected. The other rules are those of a `Set` parameter. A parameter of a class method, and every parameter in `--isolated` mode, supports only `size`, `has` and `get`.
