---
title: Records in VerifyScript modules
sidebar_label: Records
---

# Records in VerifyScript modules

A record is a plain object with fixed fields. A function can take one as a parameter, read its fields in code and in contracts, and return a new one. The same rules apply to [`.vts` modules](../vts.md) and to JavaScript and TypeScript files with JSDoc contracts.

Start with [pass a record](#pass-a-record). The later sections each cover one further use, and you can skip to the one you need.

## Pass a record

A parameter can be a record with fixed keys. In [points.vts](https://github.com/bhouston/verifyscript/blob/main/examples/native/points.vts), a box holds two points and a label:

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

Each field path, such as `box.min.x`, is a separate input in proofs and counterexamples. Remove the ordering precondition and the checker reports a box with `box.min.x` greater than `box.max.x`.

- **Declare the type** in place, with an `interface` or a `type` alias, or in JavaScript with `@typedef {{ readonly x: number, readonly y: number }} Point`.
- **A field that the function reads** is a number, bigint, boolean or string, a [union](../supported/values.md#unions-of-scalar-types) of those, or another such record. It can be [optional, `null` or `undefined`](../supported/values.md#values-that-can-be-null-or-undefined). A numeric type such as [`uint8`](../numbers.md) adds its range as a precondition. A field can also hold [an array](#read-an-array-in-a-field), and the type can be [a class](../classes/instances-in-functions.md#read-an-instance-in-a-function).
- **Read fields by name**, as in `box.min.x` or `box['min']`, or with a local pattern such as `const { x, y } = box.min`. A key with a [literal type](../supported/values.md#literal-types), as in `item[axis]` with `axis: 'x' | 'y'`, reads one of the listed scalar fields.
- **Pass** the parameter, a nested record such as `box.min` or a fresh object literal to another verified function or a specification.

The fields do not have to be `readonly`. A function can also [assign to them](#change-a-record).

**Limits.**

- The record cannot be stored in a local, returned, read with a key that can have any value, used with `delete` or passed to a function that is not checked.
- The type of an argument must declare each field that the parameter declares, including optional ones. A fresh literal can leave out optional fields.
- The type can have fields that the function cannot read, such as methods. Reading one is an error.
- `'min' in range` is true if the type has the field `min` and its value is not `undefined`. Otherwise either result is possible, because an object can have a field that its type leaves out. `Object.hasOwn(range, 'min')` is rejected.
- Built-in objects such as `Date` are rejected, except those that a [contract pack](../contracts.md#contract-packs) describes.
- The proof assumes that every field is an own data property whose value does not change during the call. The same object can be passed twice, as in `dot(p, p)`.
- With `--checked-exports`, an exported function first checks that each record argument is an object whose fields are own data properties of the declared types, and throws a `TypeError` otherwise. A proxy can still report one value to the guard and another to the function.

### Use a utility type

In TypeScript, `Pick`, `Omit`, `Partial`, `Required` and `Readonly` of a record type work as the type of a parameter or a field, also inside each other:

```ts
import type { int, uint8 } from '@verifyscript/core';

type Layout = { size: int; red: uint8; gap?: int };
type State = { layout: Partial<Pick<Layout, 'red' | 'gap'>>; full: Required<Layout> };

/** @ensures 0 <= result && result <= 255 */
export function red(s: State): int {
  return s.layout.red ?? s.full.red;
}
```

The fields keep their numeric types and ranges. TypeScript decides which fields there are and which can be `undefined`. `ReturnType<typeof f>` works in the same places if the result of `f` is such a record type.

**Limits.**

- The keys must be known: `Pick<T, K>` with a type parameter for `T` or `K` is rejected.
- `ReturnType` is rejected if the result can be `null` or `undefined`, is a utility type, has type arguments or comes from an object literal.

### Extend an interface or pass type arguments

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

TypeScript decides which members there are and which types they have.

**Limits.** These are rejected where the function reads the field:

- A member of a built-in base type, as in `interface Fault extends Error`.
- A field whose type is a type parameter of the function, as in `Options<T>`.
- A numeric type such as `uint8` as the type argument that gives the field its type, because TypeScript only knows `number`. In `Box<uint8>`, declare the field with `uint8` instead of `T`.
- An interface that shares its name with a class.

## Verify a record result

A function can return a fresh object literal, and a caller can use each guarantee about its fields. This is [halves.vts](https://github.com/bhouston/verifyscript/blob/main/examples/native/halves.vts):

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

`largerHalf` needs both guarantees of `halves` to prove its bound.

**Limits.**

- Declare the result in place, as here, or with the name of an interface or an alias. In JavaScript, write `@returns {{ low: bigint, high: bigint }}` or name the type with `@typedef`. A field is a `bigint`, `boolean`, `string` or `number`, or a [numeric type](../numbers.md) such as `int` or `uint8`.
- A caller returns the call or binds it to a `const` and reads fields by name. It cannot give the record a second name, write to it or spread it.
- A tagged result has the form `{ readonly ok: true; readonly value: bigint } | { readonly ok: false }`. Guard the read of the payload, as in `!result.ok || result.value >= 0n`.
- A nested record is allowed only in a result that [can be `null`](../supported/values.md#arrays-and-objects-that-can-be-missing), that has [a named type](collections.md#read-an-array-of-records) or that [holds an array](#return-an-object-with-an-array).
- The emitted declarations keep `readonly`, but JavaScript callers receive ordinary objects and can break the guarantees by changing them.

## Copy a record in a return statement

A reducer can return `{ ...state, count }`. The new count replaces the old one, and a later spread replaces earlier fields. Each spread must name a parameter with all the required scalar fields of the result. Optional fields, arrays and nested records are not copied this way.

The proof assumes that every enumerable property of the copied object is an own data property, because copying can run a getter. Checked exports reject these spreads, because a guard cannot confirm that for extra fields.

## Merge options with defaults

A `const` can copy objects over defaults, and code can read the scalar fields of the result:

```ts
/** @ensures implies(options.min === undefined, result === 0) */
export function minimum(options: { min?: number; max?: number }): number {
  const merged = { min: 0, max: 10, ...options };
  return merged.min ?? 0;
}
```

A field that holds `undefined` replaces the default, because VerifyScript cannot tell it from a field that is not there. So `merged.min` can be `undefined` although TypeScript gives it the type `number`. Test the field, as here with `??`, before you calculate with it.

**Limits.**

- Spread an object parameter or a `const` with an object by its name. `options` can be `null` or `undefined`, which copies nothing.
- An object can have more fields than its type declares. A field before a spread is known only if the type of the spread object declares it too.
- Fields that hold objects or arrays cannot be read from the result, and class methods cannot make one.
- The assumption about [copied fields](#copy-a-record-in-a-return-statement) applies, and checked exports reject the function.

## Write a dictionary entry

A function can write a key of a `Record<string, T>` parameter and read it back. Rule out the inherited `__proto__` setter in a precondition:

```ts
/** @requires key !== '__proto__'
 * @ensures obj[key] === 1 */
export function set(obj: Record<string, number>, key: string): void {
  obj[key] = 1;
}
```

The values are numbers, strings, booleans or bigints. A read needs a write of the same key on every path that reaches it. Two parameters may name the same dictionary.

The proof assumes a plain, extensible dictionary with ordinary writable data properties and no setters.

## Change a record

A top-level function can assign to the fields of an object parameter. In a contract, a field reads as it is when the function returns, and `old(a.value)` is its value when the function was called:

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

Two parameters can be the same object, even when their types list different fields. Without `@requires a !== b`, the check of `reset` fails for the call `reset(x, x)`, and the counterexample says `alias.a.b = true`.

A caller knows what the `@ensures` clauses say and that no other field of any object changed, because the check runs the body of `bump` in the caller.

For a tagged union, a synchronous function with one parameter can write a required scalar field shared by every member. Here both variants have the same boolean field.

```ts
interface ObjectState {
  type: 0;
  finalized: boolean;
}
interface ArrayState {
  type: 1;
  finalized: boolean;
}

/** @ensures state.finalized */
export function finalize(state: ObjectState | ArrayState): void {
  state.finalized = true;
}
```

Keep the tag fixed. Changing it could make a field appear to exist when the object lacks it. This check excludes fields specific to one variant, fields with a refined range and calls that require expanding another function's body.

**Limits.** These apply to a function that assigns to a field of a parameter, and to each function that passes an object to one:

- **Where.** A top-level function, or a top-level arrow with written types and a block body.
- **Writes.** Write `a.x = v`, `a["x"] = v`, `a.x += v` or `a.x++` as a statement of its own. `[a.x, b.x] = [b.x, a.x]` writes several fields. Replace other destructuring assignments and `Object.assign` with individual writes.
- **Fields.** A field is a number, bigint, boolean or string, a numeric type such as `uint8`, whose range each write has to prove, or an object with such fields. A scalar field can be optional, `null` or `undefined`. Test it again after a call, which can change it through another argument.
- **One type for each field name.** A field name has one type in all the objects that these functions take. `{ value: bigint }` in one function and `{ value: int }` in another is an error, because the two could be one object.
- **Arrays.** A dense array of scalars in a required field can be read and written. Prove `0 <= i && i < a.items.length` to read or assign `a.items[i]`. `push`, `reverse()` and `splice(start, count)` work as statements. The whole array cannot be replaced. Even if `a !== b`, `a.items` and `b.items` can be the same array, so require `a.items !== b.items` to rule that out.
- **Arguments.** An argument is a parameter, a `const` for one, or an object in a field. An object literal and a module constant are rejected. The type of the argument must declare every field of the parameter. See [which public fields a function can change](../classes/instances-in-functions.md#change-an-instance-in-a-function) on an instance of a class.
- **Other parameters and result.** The other parameters are scalars, arrays of scalars, or a `ReadonlyMap` or `ReadonlySet` of scalars. The result is a scalar or nothing. Type parameters, parameters marked with `?` and rest parameters are unsupported.
- **Recursion.** A function that calls itself needs a `@decreases` measure and cannot throw or be `async`. A call of it relies on its contract alone, so write `@ensures p.y === old(p.y)` for each field that stays the same.
- **Loops.** A loop needs an `@invariant` for each field that code after it relies on.
- **With `--isolated`.** The parameter could be an instance of a class in the files of the run. If that class has an `@invariant` or declares the field with a narrower type, declare the parameter [with the class](../classes/isolated.md#check-a-function-with-a-class-argument).
- **Contracts.** `old` works only in `@ensures`, or in an `ensures` clause of a `.vts` file.
- **Assumptions.** The proof assumes that every field is an own data property, that the object is not frozen and that no object is the prototype of another.
- `--checked-exports` rejects these functions, because a guard cannot show that two arguments are different objects with plain fields.

## Pass a record that can be missing

A record parameter can be `null` or `undefined`, as in `View | null` and `view?: View`, and so can a record in a field. Test the object before a read of a field:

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

Every read is proved to happen only where there is an object. `view!.width` without a test reports `view can be null`. `view?.width` gives `undefined` for a missing object.

**Limits.**

- In JavaScript, write `{?View}`, `{View | null}` or `[view]` in a `@param` tag.
- To use the object as a condition, as in `if (view)`, its type needs a required field that strings and numbers do not have. Compare an object of a type such as `{ length: number }` with `null` instead.
- A `const` can give the object another name, as in `const margin = view?.margin`. Test the new name before a read. Storing the object in a `let`, `typeof view` and comparing it with another object are rejected.
- A call can pass `null`, `undefined`, a record, a fresh literal, another parameter that can be missing or an element of an array. A parameter without `null` or `undefined` needs a proof that the object is there.
- The only default is `null`, as in `view: View | null = null`.
- A record that is [changed](#change-a-record) and a parameter of a package function cannot be missing.

## Destructure a parameter

A top-level function can take the fields out in its parameter list, and its contracts use the bound names:

```ts
/** @ensures result === (left + right) * scale */
export function sum({ a: left, b: right, scale = 1n }: { a: bigint; b: bigint; scale?: bigint }): bigint {
  return (left + right) * scale;
}
```

Fields can be renamed, and patterns can nest, as in `{ min: { x } }`. A constant default replaces `undefined`, but not `null`. Without a default, an optional field can be `undefined`.

**Limits.**

- Rest elements, computed and quoted keys, array patterns, a default for a nested pattern and defaults that are not constant are rejected.
- Each argument must meet the type of every field, including those that the pattern leaves out.
- A call of a package function that destructures must give a value to every optional field, because a declaration does not show the defaults.
- Name the parameter instead in methods, in callbacks and in functions that `--checked-exports` guards.

## Pass a tagged union

In a union of object types, a field with literal types, the tag, says which member the value is. The other fields can be read where the tag is known:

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

Every read of a field that some members lack is proved to happen only where the tag allows it. A caller proves that the tag has one of the listed values, and that the fields of that member are there and in their range.

**Limits.**

- The tag is a string, number, bigint or boolean. No value can belong to two members.
- The union can be an alias, an `interface`, a JSDoc `@typedef` or `Readonly<Shape>`.
- The other fields need a scalar type, which can be optional or `null`, or the type of a plain object. An array, a `Map` or another tagged union in a field of a member cannot be read.
- If members give a field different types, a test of the tag gives it the type of that member. Before the test it is a [union](../supported/values.md#unions-of-scalar-types).
- A `@requires` for the tag counts in the proof, but TypeScript still wants an `if` or `switch` before the read.
- `'side' in s` does not say which member it is, because an object can have more fields than its type says. Compare the tag.
- Without a tag, as in `{ x: number; native: boolean } | { x: number }`, a field that some members lack can have [any value](../supported/values.md#values-of-any-type) or be missing. Test its type before a use, as in `event.native === true`.
- The union can be the type of a named parameter, of the [elements of an array](collections.md#read-an-array-of-records) or of a field in such an object. Each can also be `null` or `undefined`: check that the object exists before you read the tag, as in `order.shape?.kind === 'square'`.
- A destructured parameter and the parameters of package functions and [class methods](../classes.md) cannot have a tagged union type.
- A [check that every member is handled](../supported/statements.md#a-check-that-every-case-is-handled), such as `assertNever(s)`, is proved.

## Read an array in a field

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

`order.items` works like an array parameter, with the same rules for [scalars](collections.md#check-array-callbacks) and for [records](collections.md#read-an-array-of-records). `const items = order.items` or a pattern gives it a name.

**Limits.** These cover arrays that the function only reads. A function that [changes a record](#change-a-record) can read and write a dense array of scalars in a required field.

- **Arguments.** Pass `order.items` to a checked function with an array parameter, `order` to one that reads the field, or a literal such as `{ id: 1, items: xs, tags: order.tags }`, where `xs` is the name of an array.
- **Missing values.** The parameter or the array can be `null` or `undefined`, as in `order?: Order` and `items?: Item[]`. Test it before a read, as for [an array parameter that can be missing](../supported/values.md#arrays-and-objects-that-can-be-missing). In an `async` function, test it again after each `await`.
- **Arrays inside elements.** Read the length as in `orders[i].items.length`. For an array parameter of records in a synchronous function, a required field of type `string[]`, `boolean[]`, `bigint[]` or `number[]` also supports an indexed read such as `orders[i].tags[j]`. Check both lengths first. Pass an inner array of objects as a parameter of its own to read those objects.
- **Identity.** Two fields can hold the same array. Two arrays cannot be compared with `===`.
- **Rejected.** An array in a tagged union, and an array of arrays, which only a [parameter](../supported/arrays.md#arrays-of-arrays) can be. A [class method](../classes.md) cannot read an element of such an array. `--float64` rejects arrays.

## Return an object with an array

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

The contract of the function has to read an array of the result, as in `result.rows.length`. Without such a claim, callers cannot read the arrays, and the checker asks for one, such as `@ensures result.rows.length >= 0`.

**Limits.**

- **Result type.** Written in place, an interface or an alias, also with type arguments, as in `Page<Item>`. In JavaScript, `@returns {{ rows: Item[], total: number }}` and a `@typedef` work.
- **Returns.** Each `return` gives an object literal, an object parameter, or the result of another such function. In a literal, an array can be a name, an array literal, `map`, `filter`, `slice`, a spread or a local array built with `push`.
- **Callers.** Bind the call to a `const` or to a pattern, as in `const { rows, total } = page(xs, 10)`, return it, or read an array directly, as in `page(xs, 10).rows.length`. Then `p.rows` works like [an array in a field of a parameter](#read-an-array-in-a-field).
- **Shared arrays.** An array in a field with a type such as `readonly Item[]` can be a parameter. With `Item[]`, the caller can change the array, so it needs a new one, as for [an array result](collections.md#return-an-array).
- **Rejected.** Such a result beside `null` or `undefined`, as in `Page<Item> | null`, and such a result of an `async` function, a function with `@trusted` or a [class method](../classes.md).

## Read a key of an index signature

`Record<string, T>`, an index signature such as `{ [key: string]: T }` and `Object<string, T>` in JSDoc can be the type of a parameter or of a field, and a function can read a key by its name:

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

A missing key gives `undefined`, although TypeScript says `T`, so `return link.attributes.rel` reports `link.attributes.rel can be undefined`. Test the value, use `??` or store it in a local of type `T | undefined`.

**Limits.**

- Only a plain name works as the key, as in `r.a`, `r['a']` and `const { a } = r`. `r['data-id']` and a calculated key such as `r[k]` are rejected. For a write followed by a read, see [dictionary entries](#write-a-dictionary-entry). For a table that never changes, use a [lookup table](../supported/arrays.md#lookup-tables).
- The keys of `Record<'a' | 'b', T>` are always there.
- `T` is a scalar or a [union of scalar types](../supported/values.md#unions-of-scalar-types), also with `null` or `undefined`. With `unknown` or `any`, the value of a key is an [unknown value](../supported/values.md#values-of-any-type). If `T` is a record or array type, a key can be [a missing record](#pass-a-record-that-can-be-missing) or [a missing array](#read-an-array-in-a-field).
- A key that is missing and one that holds `undefined` are the same in a proof, so [`'a' in r`](#pass-a-record) can be true or false if `r.a` is `undefined`.
- Reading a member that every object has, such as `toString` or `constructor`, is an error. Declare it as a field if you need it.
- Arrays of such objects, tagged unions with an index signature and the parameters of package functions are rejected.

## Visit the keys of an object

`Object.keys(o)` gives a new array of strings that you can visit with `for...of`, measure or name:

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

The proof knows only that there are 0 or more strings, because an object can have more keys than its type lists and can lack one of them. So `Object.keys(p).length >= 2` is not proved for `p: { x: number; y: number }`, and neither is the order of the keys.

To visit values, use `for (const v of Object.values(o))` or `for (const [k, v] of Object.entries(o))`. The key is a string. The value is unknown, even if every field in the type is a number, so test it before you use it, as in `typeof value === 'number'`.

**Limits.**

- `o` is a parameter with a record type or a type parameter that extends `object`, a field of such a record, or an element of an array of records. If it can be `null` or `undefined`, test it first.
- The keys of an array, a string, a value of type `unknown` or `any` and an object in a class are rejected, and so is a read with a key from this list, as in `o[k]`.
- In a contract, a loop condition or a callback, the call is rejected. For a loop condition, store it first, as in `const keys = Object.keys(o)`.
- The proof assumes that every enumerable field, including extra fields, is a plain data property. `--checked-exports` rejects these loops, because a getter on an extra field could run code.

## Read the length of an array-like value

A top-level function can read `length` on a parameter typed `ArrayLike<T>`:

```ts
/** @ensures Object.is(result, xs.length) */
export function size(xs: ArrayLike<number>): number {
  return xs.length;
}
```

The length is a number and can be negative, fractional or `NaN`. A function can return a literal-index read of an `ArrayLike<number>` parameter as `number | undefined`. Even a positive length does not guarantee that any particular index exists. Unions of `ArrayLike` types share a numeric length after checking for null or undefined.
