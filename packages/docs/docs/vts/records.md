---
title: Records in VerifyScript modules
sidebar_label: Records
---

# Records in VerifyScript modules

A function can return a record, take one as a parameter and change its fields. The examples are [`.vts` modules](../vts.md) and TypeScript files with JSDoc contracts. The rules are the same in both.

## Verify a record result

In [halves.vts](https://github.com/bhouston/verifyscript/blob/main/examples/native/halves.vts), the caller can use both named guarantees from one call. Reversing the two fields violates only `ordered` on odd inputs. Removing either guarantee leaves the caller unable to prove its bound from the contract.

```ts
export function halves(n: bigint): { readonly low: bigint; readonly high: bigint }
  requires n >= 0n;
  ensures sum: result.low + result.high === n;
  ensures ordered: result.low <= result.high;
{
  const low = n / 2n;
  return { low, high: n - low };
}

export function largerHalf(n: bigint): bigint
  requires n >= 0n;
  ensures 2n * result >= n;
{
  const pair = halves(n);
  return pair.high;
}
```

Use a fresh object literal with inline `readonly` fields of type `bigint`, `boolean`, `string`, `number`, `int`, `float64` or `float32`. TypeScript can also use types such as [`uint8`](../numbers.md), whose range is checked when the record is returned. A tagged result can have the form `{ readonly ok: true; readonly value: bigint } | { readonly ok: false }`. Return literal tags and guard payload reads, for example with `!result.ok || result.value >= 0n`.

Bind a call directly to an inferred `const` and read fields by name. The verified subset excludes whole-record aliasing, writes, spreads, getters and nested records. A function that returns `null` beside an object follows [other rules](../supported/values.md#arrays-and-objects-that-can-be-missing), and so do [one with a named type](collections.md#read-an-array-of-records) and [one that holds an array](#return-an-object-with-an-array). All of them allow nested records. The emitted declarations retain `readonly`. JavaScript callers receive ordinary objects and can invalidate the guarantees by mutating them. Scalar replacement review skips record results.

## Pass a record

A parameter can be a record with fixed keys. In [points.vts](https://github.com/bhouston/verifyscript/blob/main/examples/native/points.vts), a box holds two points and a label.

```ts
interface Point {
  readonly x: int;
  readonly y: int;
}

type Box = { readonly min: Point; readonly max: Point; readonly label: string };

export function width(box: Box): int
  requires small(box.min) && small(box.max);
  requires box.min.x <= box.max.x;
  ensures result === box.max.x - box.min.x;
  ensures 0 <= result && result <= 2000;
{
  return box.max.x - box.min.x;
}

export function span(n: int): int
  requires 0 <= n && n <= 1000;
  ensures result === n;
{
  return width({ min: { x: 0, y: 0 }, max: { x: n, y: 0 }, label: "span" });
}
```

Each field path, such as `box.min.x`, is a separate input in proofs and counterexamples. Remove the ordering precondition and the checker reports a box with `box.min.x` greater than `box.max.x`. Declare the type inline, with an `interface` or a `type` alias, or with a JSDoc `@typedef {{ readonly x: number, readonly y: number }} Point`. The function can read fields of type `number`, `int`, `float64`, `float32`, `bigint`, `boolean`, `string`, a [union](../supported/values.md#unions-of-scalar-types) of such scalars or another such record. In JavaScript and TypeScript, a type such as [`uint8`](../numbers.md) adds its range as a precondition. A field with a scalar can be [optional, `null` or `undefined`](../supported/values.md#values-that-can-be-null-or-undefined).

In TypeScript, `Pick<License, 'name'>` can select an explicit field even when `License` is an intersection with an index signature for extension keys. Each selected field must have a single declaration. The checker uses its original type, including numeric refinements.

`Pick`, `Omit`, `Partial`, `Required` and `Readonly` of such a record type work as the type of a parameter or a field, also inside each other. The fields keep their numeric types and ranges:

```ts
import type { int, uint8 } from '@verifyscript/core';

type Layout = { size: int; red: uint8; gap?: int };
type State = { layout: Partial<Pick<Layout, 'red' | 'gap'>>; full: Required<Layout> };

/** @ensures 0 <= result && result <= 255 */
export function red(s: State): int {
  return s.layout.red ?? s.full.red;
}
```

Which fields there are, and which can be `undefined`, follows from TypeScript. So `Partial` of a type with a nested record makes that record [optional](#pass-a-record-that-can-be-missing). The keys must be known: `Pick<T, K>` with a type parameter for `T` or `K` is rejected.

`ReturnType<typeof f>` works in the same places if the result of `f` is such a record type, declared or inferred from one. It can also be the declared type of a constant `f`, such as `Reducer<Root>` in Redux. The fields keep their numeric types and ranges:

```ts
import type { int, uint8 } from '@verifyscript/core';

interface Root {
  gap: number;
  level: uint8;
}
declare const reducer: (state: Root | undefined, action: string) => Root;

/** @ensures 0 <= result && result <= 255 */
export function level(state: { root: ReturnType<typeof reducer> }): int {
  return state.root.level;
}
```

It is rejected if the result can be `null` or `undefined`, is a utility type or has type arguments, and if its type comes from an object literal. If the result is a numeric type such as `int`, write that type directly.

A field can also hold [an array](#read-an-array-in-a-field). The type can have other fields too, such as methods. Reading one of them is an error where the function does it. A parameter without any field that can be read is accepted if the function only passes it on or does not use it. Built-in objects are rejected, such as `Date`, whose properties can be getters, except those that a [contract pack](../contracts.md#contract-packs) describes. In TypeScript and JavaScript, the type can also be [a class](../classes/instances-in-functions.md#read-an-instance-in-a-function).

An interface can extend others and have several declarations, and the type can have type arguments:

```ts
interface Context<D extends Date = Date> {
  in?: (date: D) => D;
}
interface Options<T> extends Context {
  start?: T;
}

/** @ensures result === (options?.start ?? 0n) */
export function start(options?: Options<bigint>): bigint {
  return options?.start ?? 0n;
}
```

TypeScript says which members there are and which types they have. So a field that a child interface declares again has the type of the child, and `Options<T>` with a type parameter of the function has a field `start` that cannot be read. These are rejected where the function reads the field:

- a member of a built-in base type, as in `interface Fault extends Error`
- a field that two declarations of one interface repeat
- a numeric type such as `uint8` or `int` as the type argument that gives the field its type, because TypeScript only knows `number`. In `Box<uint8>`, declare the field with `uint8` instead of `T`
- a field of a numeric type such as `uint8` in a mapped type that can change it, such as `{ [K in keyof T]: number }`. `Pick`, `Omit`, `Partial`, `Required`, `Readonly` and `{ [K in keyof T]: T[K] }` keep the numeric type
- a key of a `Record` in a base type, or one whose type is a type argument, as in `interface Row<T> { cells: Record<'a', T> }`

An interface that shares its name with a class is rejected as a whole, also in a mapped type. A field cannot be read if its type is the one around it, also with other type arguments, as `v` in `Box<Box<bigint>>`. Class methods read only an interface without `extends` and type arguments.

Read fields by name, as in `box.min.x`, in code and contracts. Pass a record parameter, a nested record such as `box.min`, or a fresh object literal with the declared fields to another verified function or a specification. A literal can give a field that the function cannot read another object, an array literal, an arrow function, a parameter or a field of one, as in `total({ total: 1n, tags: order.tags })`. It can also pass a function declared at the top level of this module, a fresh empty `new Map()` or `new Set()`, or a copy `[...xs]` of a named array. The type of an argument must declare each field that the parameter declares, also one that is optional or cannot be read. Otherwise reading it could run a getter, which TypeScript accepts there. A fresh literal can leave out optional fields. A local pattern such as `const { x, y } = box.min` names fields, with renames and nesting. When destructuring a record parameter or a nested record, a scalar field can have a literal default, as in `const { z = 5n } = s`. The default replaces only `undefined` and leaves `null` alone. Rest elements are unsupported. The record itself cannot be stored in a local, returned or read with a computed key. A literal key works, as in `box['min']`.

The fields do not have to be `readonly`. A top-level function can [assign to the fields of a parameter](#change-a-record). `delete` and passing the record to a function that is not checked are errors. A package function with a contract needs `readonly` fields, because nothing else shows that it leaves them alone. Every field of its type must also be one that a checked function can read.

The proof assumes every field is an own data property whose value does not change during the call, so it ignores getters, proxies and inherited fields. The same object can be passed twice, as in `dot(p, p)`. A function that only reads its records gets the same answer either way. With `--checked-exports`, an exported function first checks that each record argument is a non-null object and that each field that a checked function can read is an own data property of the declared type, using `Object.getOwnPropertyDescriptor`. An optional field can be absent. Accessors, inherited fields and nested values that are not objects throw a `TypeError`. A proxy can still report one value to the guard and another to the function.

### Read an array in a field

A field of a record parameter, or of a record inside it, can hold an array of scalars or of records:

```ts
interface Item {
  price: number;
}
interface Order {
  id: number;
  items: Item[];
  tags: readonly string[];
}

/**
 * @requires order.items.length > 0
 * @ensures Object.is(result, order.items[0].price)
 */
export function first(order: Order): number {
  return order.items[0].price;
}

/** @ensures result === order.items.some((item) => item.price > limit) */
export function above(order: Order, limit: number): boolean {
  const { items } = order;
  for (const item of items) if (item.price > limit) return true;
  return false;
}
```

- `order.items` works like an array parameter, with the same rules for [scalars](collections.md#check-array-callbacks) and for [records](collections.md#read-an-array-of-records). `const items = order.items`, a local pattern and a pattern in the parameter give it a name.
- Pass `order.items` to a checked function with an array parameter, `order` to one that reads the field, or a literal such as `{ id: 1, items: xs, tags: order.tags }`, where `xs` is the name of an array. If the function reads the field, `items: []` and other array literals are rejected there. Give the array a name first, as in `const none: readonly Item[] = []`.
- The type of the elements can be a type argument, as in `page: Page<Item>` for `interface Page<T> { rows: T[]; total: number }`. The argument is a scalar or one plain object type. A numeric type such as `uint8`, a type parameter of the function, and a type with `null` or `undefined` are rejected there.
- The array can be `null` or `undefined`, as in `items?: Item[]` and `tags: string[] | null`. Test it before a read, as for [an array parameter that can be missing](../supported/values.md#arrays-and-objects-that-can-be-missing): `if (!order.items) return 0`, `order.items?.length` and `(order.items ?? []).length` work. A literal argument can leave out an optional array or pass `null` or `undefined` where the type has them. In an `async` function, test it again after each `await`, because other code can replace it.
- Of an array inside an element, only the length can be read, as in `orders[i].items.length` and `orders.filter((order) => order.items.length > 0)` for a parameter `orders: readonly Order[]`. The outer array is a parameter, or an array of its elements such as `orders.filter(...)`, `[...orders]` or `[orders[0]]`. A new array that starts with a spread of one can also have new objects, as in `[...orders, order, { id: 1, items: xs }]`. There, `order` is a parameter whose `items` the function reads or a result [whose arrays callers can read](#return-an-object-with-an-array), and `xs` is `[]` or the name of an array that does not change. An array built with `push`, the result of a function, an array in a field such as `shop.orders`, and an array that starts with a new object are rejected there, also as the argument of a function that reads such a length. `orders[i].items[j]` and a loop over `orders[i].items` are rejected everywhere.
- Two fields can hold the same array, and an object can be in several arrays, as for [elements of arrays](collections.md#read-an-array-of-records). Two arrays cannot be compared with `===`.
- These rules cover arrays that the function only reads. A function that [changes a record](#change-a-record) can read and write a dense array of scalars in a required field.
- A local array that `push` can still change cannot be passed in a literal if its elements are scalars or if the called function returns an array. Pass a copy with a name, as in `const copy = xs.slice()`.
- The elements of an array can have only arrays in their fields, as in `readonly { items: Item[] }[]`. The function can count, compare, pass on and return them.
- These are rejected: an array in a record that can be missing or in a tagged union, a tuple and an array of arrays. A [class method](../classes.md) cannot read an element of such an array. `--float64` rejects arrays.

### Return an object with an array

A function can return a new object that holds arrays of scalars or of records:

```ts
interface Item {
  readonly id: number;
}
interface Page<T> {
  readonly rows: readonly T[];
  readonly total: number;
}

/**
 * @requires Number.isSafeInteger(size) && size >= 0
 * @ensures result.rows.length <= size && result.total === rows.length
 * @ensures forall(0, result.rows.length, (i) => Object.is(result.rows[i].id, rows[i].id))
 */
export function page(rows: readonly Item[], size: number): Page<Item> {
  return { rows: rows.slice(0, size), total: rows.length };
}

/** @ensures result <= 10 */
export function shown(rows: readonly Item[]): number {
  const first = page(rows, 10);
  return first.rows.length;
}
```

- The contract of the function has to read an array of the result, as in `result.rows.length`. Without such a claim, callers cannot read the arrays, and the checker asks for one, such as `@ensures result.rows.length >= 0`. The other rules in this list are for a function with such a claim. A function without one follows the rules for [other objects](../supported/values.md#arrays-and-objects-that-can-be-missing), and in its object literal, a new array needs a name first, as in `const few = rows.slice(0, 2)`. A result type written in place, as in `{ readonly rows: readonly Item[]; readonly total: number }`, always needs the claim. A type with only arrays, also in the objects in it, never does, as in `{ readonly page: { readonly rows: readonly Item[] } }`.
- The result type is written in place, an interface or an alias, also with type arguments, as in `Page<Item>`. In JavaScript, `@returns {{ rows: Item[], total: number }}` and a `@typedef` work.
- Each `return` gives an object literal, an object parameter, a constant with the result of such a function, a call of one, or an object from a Zod parse with a separate result type. In a literal, an array can be a name, `[]` or another array literal, `map`, `filter`, `slice`, a spread, a choice such as `test ? xs : []`, or a local array built with `push`.
- The caller binds the call to a `const` or to a pattern, as in `const { rows, total } = page(xs, 10)`, or returns it. The caller can also read an array directly, as in `page(xs, 10).rows.length` or `make(x).items?.length`, where the call can run first. A `let` cannot hold the result. An array literal needs its name, as in `[...pages, p]` and not `[...pages, page(xs, 1)]`. Of the arrays in the elements, [only the length](#read-an-array-in-a-field) can be read. `p.rows` works like [an array in a field of a parameter](#read-an-array-in-a-field), and `p` can be passed to a function that takes such an object.
- An array in a field with a type such as `readonly Item[]` can be a parameter or an array in one. With `Item[]`, the caller can change the array, so it needs a new one, as for [an array result](collections.md#return-an-array). Checked code can only read it.
- A field can be `null` or `undefined` instead of an array, as in `{ readonly rows?: readonly Item[] }`. Test it before a read.
- A local array that `push` can still change cannot be passed to a function with such a result, because the result could hold it.
- These are rejected: such a result beside `null` or `undefined`, as in `Page<Item> | null`, a constant with an object literal that holds an array, and such a result of an `async` function, a function with `@trusted` or a [class method](../classes.md). `Page<T>` in a function with the type parameter `T` is rejected too.
- A function that can return an element of an array, as in `return pages[i]` and `return i < pages.length ? pages[i] : page(xs, 1)`, cannot give the arrays in its result. Without a claim about them, it can return both, if the type has other fields too.

### Change a record

A top-level function can assign to the fields of an object parameter. A top-level arrow can too, as in `const clear = (a: Account): void => { a["value"] = 0n; };`. Write the types on the arrow and use a block for the body. Move a nested function or function expression that writes to a top-level declaration. A contract reads a field as it is when the function returns, and `old(a.value)` is the value when the function was called:

```ts
type Account = { value: bigint };

/**
 * @requires a !== b
 * @ensures a.value === 1n
 * @ensures b.value === 2n
 */
export function reset(a: Account, b: Account): void {
  a.value = 1n;
  b.value = 2n;
}

/** @ensures a.value === old(a.value) + 1n */
export function bump(a: Account): void {
  a.value += 1n;
}
```

Two parameters can be the same object, even when their types list different fields. If TypeScript reports TS2367 for a comparison of two such parameters, use `!Object.is(a, b)` to test that they differ. Without `@requires a !== b`, the check of `reset` fails for the call `reset(x, x)`, and the counterexample says `alias.a.b = true`. This goes for every two objects that have a field of the same name, also for objects in fields, such as `a.owner` and `b.owner`.

A caller sees what the function does, also through a namespace import as in `accounts.bump(a)`. After `bump(a)`, the caller knows what the `@ensures` clauses say and that no other field of any object changed, because the check runs the body of `bump` in the caller. A value that the caller read before the call stays what it was, so `const before = a.value; bump(a); return before === a.value;` returns `false`.

These rules apply to a function that assigns to a field of a parameter, and to every function that passes an object to one:

- The contract is in JSDoc tags, or in `requires` and `ensures` clauses of a `.vts` file. `old` works only in `@ensures`.
- A field is a `number`, `int`, `float64`, `bigint`, `boolean` or `string`, a numeric type such as `uint8`, or an object with such fields. A write to a `uint8` field has to prove the range. A scalar field can also be optional, `null` or `undefined`, as in `count?: bigint` or `name: string | null`. For example, `if (a.count === undefined) a.count = 0n;` makes it safe to write `a.count++`. A call can change a field through another argument, so check it again after the call. A nullable field cannot have a refined type such as `uint8` or a literal type.
- Declare every field of a parameter in its argument type too, including optional fields. An omitted declaration could hide a getter. Objects in fields, such as `a.child` and `b.child`, need the same fields when they can be replaced through another alias. For a mutable object, replace index signatures with named fields. Pass the tag and the values you need from a tagged union as separate scalars.
- An array in a required field can hold `number`, `bigint`, `boolean` or `string` values. It must be a dense, extensible array with ordinary elements and methods. Read its length with `a.items.length`. Prove `0 <= i && i < a.items.length` to read or assign `a.items[i]`. Use `a.items.push(x)` to append one value after proving the length is below `4294967295`. Replacing the whole array is unsupported.
- The checker tracks each array by identity. Even if `a !== b`, a write can change both `a.items` and `b.items`. To rule that out, require `a.items !== b.items`. A separate array parameter can point to the same array too. Use one element type for all arrays that can change in a group of modules.
- A field name has one type in all these objects, also when no function reads the field. `{ value: bigint }` and `{ value: int }` in two such functions of a program is an error, because the two could be one object. So is `{ value: number }` next to `{ value: int }`: TypeScript lets an object of the second type be passed or stored as the first, where a write of `0.5` would break the `int`.
- Write `a.x = v`, `a["x"] = v`, a compound assignment such as `a.x += v`, or `a.x++`, as a statement of its own. A synchronous function can return an assignment, as in `return a.x = v` or `return a.x += v`. This returns the scalar that it wrote. Replace destructuring assignments and `Object.assign` with individual writes. A `const` can name a parameter or an object in a field, as in `const owner = a.owner`.
- The other parameters are numbers, bigints, booleans, strings, or arrays of those. An [async function](../supported/async.md) can also change an array parameter directly. The result is one of the scalars or nothing. Type parameters, default values, optional and rest parameters are rejected.
- An argument is a parameter, a `const` for one, or an object in a field. An object literal, a module constant and an instance of a class are rejected. A class changes its instances in its [methods](../classes.md).
- The functions cannot call themselves or each other in a cycle. Use a loop or move the recursion to a function that computes a new value.
- A loop needs an `@invariant` for each field that code after it relies on. When a loop writes a scalar field directly through a parameter such as `a.value`, the caller keeps the value of `b.value` if it knows that `a !== b`. The two objects may still be aliases without that condition. A loop with calls, an `await` or writes through changing references can forget the field in all objects. State what the loop leaves unchanged in its invariant. If the loop is in a callee that only gets `a`, move the calculation into a helper that takes and returns the field value, and assign the result to `a.value`.
- `--checked-exports` rejects these functions, because a guard cannot show that two arguments are different objects with plain fields.

As for a record that is only read, the proof assumes that every field is an own data property. It also assumes that the object can be written: a frozen object throws in a module, and no object is the prototype of another. A `readonly` field and a `Readonly<T>` parameter cannot be assigned, which TypeScript reports.

### Pass a record that can be missing

A record parameter can be `null` or `undefined`, as in `View | null`, `View | undefined` and `view?: View`. So can a record in a field, as in `{ margin?: Margin | null }`. In JavaScript, `{?View}`, `{View | null}` and `[view]` in a `@param` tag work too. Test the object before a read of a field:

```ts
interface View {
  width: bigint;
  margin: { left: bigint };
}

/** @ensures view === null ? result === 0n : result === view.width - view.margin.left */
export function inner(view: View | null): bigint {
  return view === null ? 0n : view.width - view.margin.left;
}

/** @ensures view === undefined || result === view.width */
export function width(view?: View): bigint | undefined {
  return view?.width;
}

/** @ensures result === 0n */
export function none(): bigint {
  return inner(null);
}
```

- Every read is proved to happen only where there is an object. `view!.width` without a test reports `view can be null`, and so does a contract that reads a field without a test.
- `view?.width`, `view?.margin.left` and `view?.margin?.left` give `undefined` for a missing object, also for one that is `null`. `view && view.width` gives the `null` or `undefined`.
- Compare the object with `null` or `undefined`, or use it as a condition, as in `if (view)`. As a condition, its type needs a required field that strings and numbers do not have, because TypeScript accepts `''` for a type such as `{ length: number }` or `{ width?: bigint }`. Compare such an object with `null` instead.
- A `const` can give the object another name, as in `const margin = view?.margin`. Test the new name before a read.
- The object has no other value. Comparing it with another object, `typeof view`, `view ?? other` outside an argument and storing it in a `let` are rejected.
- An argument must have a type that declares a nested record which the called function reads and which can be missing. `{ k: 1n }` as a literal is accepted, and an object of the type `{ k: bigint }` is not, because it can have the field.
- A call can pass `null`, `undefined`, a record, a fresh literal, another parameter that can be missing, or an element of an array, such as `views[0]` or `views.find(...)`, which is `undefined` if there is none. A parameter without `null` needs a proof that the object is there, and so does one without `undefined`. The only default is `null`, as in `view: View | null = null`. It also replaces the argument `undefined`.
- An argument can choose between such objects, as in `label(c ? views[0] : undefined)`, `label(view ?? fallback)` and `draw({ view: c ? a : b })`. VerifyScript checks the call once for each choice. To the left of `??` it needs the name of an object or an element of an array. A call whose result is an object or an array does not take such an argument. Use `if` and `else` with a call in each. If the test calls a function and something to its left in the call has a check, such as `pay(at(i), valid(i) ? a : b)`, store the test in a `const` first.
- A counterexample shows `view = null`, or `view = {…}` with the fields.
- An [element of an array and a result](../supported/values.md#arrays-and-objects-that-can-be-missing) can be missing too. This includes [tagged unions](#pass-a-tagged-union). A record that is changed, a parameter of a package function and a field of such a parameter cannot be missing.

### Read the length of an array-like value

A top-level function can read `length` on a parameter typed `ArrayLike<T>`. Its length is a number and can be negative, fractional or `NaN`. The type does not guarantee elements at any index. For indexed reads, use a readonly array parameter.

```ts
/** @ensures Object.is(result, xs.length) */
export function size(xs: ArrayLike<number>): number {
  return xs.length;
}
```

### Read a key of an index signature

`Record<string, T>`, an index signature such as `{ [key: string]: T }` and `Object<string, T>` in JSDoc can be the type of a parameter or of a field. A function can read a key by its name:

```ts
interface Link {
  text: string;
  attributes: Record<string, string>;
}

/** @ensures link.attributes.title !== undefined || result === link.text */
export function title(link: Link): string {
  return link.attributes.title ?? link.text;
}

/** @ensures result === 'Home' */
export function home(): string {
  return title({ text: 'Home', attributes: { rel: 'next' } });
}
```

- A missing key gives `undefined`, although TypeScript says `T`. So `return link.attributes.rel` reports `link.attributes.rel can be undefined`. Test the value, as in `typeof r.a === 'string'`, use `??`, store it in a local of type `T | undefined`, or pass it to a checked function whose parameter can be `undefined`. The same holds for a branch of a conditional, as in `(c ? r.a : r.b) ?? ''`. The keys of `Record<'a' | 'b', T>` are always there, also in `Pick`, `Omit` and `Required` of one.
- `r.a`, `r['a']`, `const { a } = r` and a pattern such as `{ a = 'x' }: Record<string, string>` read the same key. Only a plain name works as the key: `r['data-id']` and a calculated key such as `r[k]` are rejected. For a table that never changes, use a [lookup table](../supported/arrays.md#lookup-tables).
- Every object has members such as `toString` and `constructor`, which a read gives if the key is missing. Reading one of these names is an error. Declare it as a field if you need it.
- `T` is a scalar or a [union of scalar types](../supported/values.md#unions-of-scalar-types), also with `null` or `undefined`. If `T` is `unknown` or `any`, the value of a key is an [unknown value](../supported/values.md#values-of-any-type), so test its type first. If `T` is a record type, a key can be [a missing record](#pass-a-record-that-can-be-missing). Test it, or read `r.a?.x`. If `T` is an array type, a key can be [a missing array](#read-an-array-in-a-field), as in `r.a?.length`.
- Fields that the type declares beside the index signature are read as in any record.
- A key that is missing and one that holds `undefined` are the same in a proof. `'a' in r`, `Object.hasOwn(r, 'a')` and `for...in`, which tell them apart, are rejected. [`Object.keys(r)`](#visit-the-keys-of-an-object) gives the names, about which a proof knows nothing.
- A call can pass a fresh literal, where a key that is left out is missing, or an object whose type also has the key. The type `{ text: string }` does not say whether there is a key `rel`, so such an object is rejected for a function that reads it.
- Arrays of such objects, tagged unions with an index signature and the parameters of package functions are rejected.
- With `--checked-exports`, an exported function checks the keys that a checked function reads. Each has to be an own data property of type `T`, or be absent.

### Visit the keys of an object

`Object.keys(o)` gives a new array of strings. Visit it with `for...of`, read its length or give it a name:

```ts
/** @ensures result.length > 1 */
export function longKey(settings: Record<string, number>): string {
  for (const key of Object.keys(settings)) if (key.length > 1) return key;
  return 'none';
}

/** @ensures result >= 0 */
export function size<T extends object>(o: T): number {
  return Object.keys(o).length;
}
```

- The proof knows only that there are 0 or more strings. An object can have more keys than its type lists, and an object that fits the type can lack one of them: `Object.keys` of an array has no `length`, although the array fits `{ length: number }`. So `Object.keys(p).length >= 2` is not proved for `p: { x: number; y: number }`, and neither are the order of the keys and that they differ.
- `o` is a parameter with a record type or a type parameter that extends `object`, a field of such a record, or an element of an array of records. If it can be `null` or `undefined`, test it first. The keys of an array, a string, a value of type `unknown` or `any`, and an object in a class are rejected, and so is a parameter with a field that the function changes.
- The array works like the result of `filter`. In a contract, a loop condition or a callback, it is rejected. For a loop condition, store it first, as in `const keys = Object.keys(o)`.
- To visit values directly, use `for (const v of Object.values(o))` or `for (const [k, v] of Object.entries(o))`. The key is a string. The value is unknown, even if every field in the type is a number. Check it before using it. A read with a calculated key such as `o[k]` is still rejected.
- The proof assumes every enumerable field, including extra fields, is a plain data property. `--checked-exports` rejects these loops because a getter on an extra field could run code.

```ts
/** @ensures result >= 0 */
export function positive(o: Record<string, number>): number {
  for (const [key, value] of Object.entries(o))
    if (key.length > 0 && typeof value === 'number' && value > 0) return value;
  return 0;
}
```

### Pass a tagged union

A parameter can be a union of object types if a field with literal types, the tag, says which one the value is. The other fields can be read where the tag is known:

```ts
import type { uint8 } from '@verifyscript/core';

type Shape = { kind: 'square'; side: uint8 } | { kind: 'box'; width: uint8; height: uint8 } | { kind: 'none' };

/**
 * @ensures 0 <= result && result <= 65025
 * @ensures s.kind !== 'square' || result === s.side * s.side
 */
export function area(s: Shape): number {
  switch (s.kind) {
    case 'square':
      return s.side * s.side;
    case 'box':
      return s.width * s.height;
    default:
      return 0;
  }
}

/** @ensures result === 9 */
export function nine(): number {
  return area({ kind: 'square', side: 3 });
}
```

- Every read of a field that some members lack is proved to happen only where the tag allows it. TypeScript's narrowing is not enough for the proof. A `@requires` for the tag counts in the proof, but TypeScript still wants an `if` or `switch` before the read.
- A caller proves that the tag has one of the listed values, and that the fields of that member are there and in their range. An argument can be an object literal, a parameter with the same type, or one with only some of the members, also after a test of its tag.
- The tag is a string, number, bigint or boolean. A member can list several values, as in `kind: 'dot' | 'point'`, but no value can belong to two members. An alias, a nested union, an `interface` and a JSDoc `@typedef` work too. You can wrap the union in `Readonly<Shape>`. A generic alias such as `Option<bigint>` works when its members are explicit object types, as in `type Option<T> = { kind: 'some'; value: T } | { kind: 'none' }`.
- The other fields need a scalar type, which can be optional or `null`, or the type of a plain object, as in `{ kind: 'line'; from: Point | null }`. An object needs the same type in each member that has the field. An array, a `Map` or another tagged union in a field of a member cannot be read. If several members have a field with different types, as in `{ kind: 'n'; value: number } | { kind: 's'; value: string }`, a test of the tag gives it the type of that member, and before one it is a [union](../supported/values.md#unions-of-scalar-types). Some members can have only `null` or `undefined` there, as in `{ ok: true; err: null } | { ok: false; err: string }` or with `err?: undefined`. A name such as `int` or `uint8` must be the same in all of the members that have the field, apart from those with only `null` or `undefined`, and then the field can be read only where the tag gives it that type. A function that does not read such a field can still take the union.
- `const { side } = s` works after a test of the tag. The tag must allow the field wherever `side` is used.
- A [check that every member is handled](../supported/statements.md#a-check-that-every-case-is-handled), such as `assertNever(s)`, is proved.
- An object can have more fields than its type says, so nothing is known about `side` if `kind` is `'none'`. For the same reason, `'side' in s` is rejected. Compare the tag.
- The union can be the type of a named parameter, of the [elements of an array](collections.md#read-an-array-of-records), or of a field in such an object, as in `{ id: number; shape: Shape }`. Then `order.shape.kind` and `orders[i].shape.kind` are the tags. You can pass `order.shape` to a function that takes a `Shape`, and return `{ id: 1, shape: { kind: 'none' } }`.
- The parameter, array element or field can also be `null` or `undefined`, as in `s?: Shape`, `(Shape | null)[]` and `{ shape?: Shape | null }`. Check the field before reading the tag, as in `order.shape?.kind === 'square'`.
- A function can return an array element or declare a result such as `Shape | null`, `Shape | undefined` or `Shape | null | undefined`. Check that the result exists before reading the tag, as in `result == null || result.kind !== 'square' || result.side >= 0`. A local can start as `let s: Shape | null = null` or `let s: Shape | undefined` and receive different members of the union.
- A field of an object in an array field such as `shop.orders`, a destructured parameter and the parameters of package functions and [class methods](../classes.md) cannot have a tagged union type.
- With `--checked-exports`, an exported function tests the tag first and then the fields of that member.

### Destructure a parameter

A top-level function can take the fields out in its parameter list. Contracts use the bound names. This works in JavaScript, TypeScript and `.vts` files.

```ts
/** @ensures result === (left + right) * scale */
export function sum({ a: left, b: right, scale = 1n }: { a: bigint; b: bigint; scale?: bigint }): bigint {
  return (left + right) * scale;
}
```

- Fields can be renamed, and patterns can nest, as in `{ min: { x } }`. Empty patterns can repeat. Each argument must meet its own type, including the fields a package function leaves out of the pattern.
- A field with a constant default can be left out, or be optional in the type. The default replaces `undefined`, but not `null`. Without a default, an optional field can be `undefined`. A default must fit the type of its field. The whole parameter can have a constant default too, as in `{ scale = 1n } = {}`.
- Rest elements, computed and quoted keys, array patterns, a default for a nested pattern and defaults that are not constant are rejected.
- A package function can destructure too. A call must meet the types of all fields, also those that the pattern leaves out. It must also give a value to every optional field and parameter, because a declaration does not show the defaults. A `@param` tag for a pattern is matched by its position, so write one for each parameter, in order.
- Name the parameter instead in methods, in callbacks and in functions that `--checked-exports` guards.
