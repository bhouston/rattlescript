---
title: Records in VerifyScript modules
sidebar_label: Records
---

# Records in VerifyScript modules

The same rules for records apply to [`.vts` modules](../vts.md) and to JavaScript and TypeScript files with JSDoc contracts.

## Copy a record in a return statement

A reducer can return `{ ...state, count }`. The new count replaces the old one. A later spread replaces earlier fields. Each spread must name a parameter with all the required scalar fields of the result. Optional fields, arrays and nested records are outside this rule.

The proof assumes the copied fields are enumerable own data properties. Extra enumerable properties must also be data properties because copying can run a getter. Checked exports reject these spreads because they cannot guarantee this for extra fields.

## Merge options with defaults

A `const` can copy objects over defaults, and code can read the scalar fields of the result:

```ts
/** @ensures implies(options.min === undefined, result === 0) */
export function minimum(options: { min?: number; max?: number }): number {
  const merged = { min: 0, max: 10, ...options };
  return merged.min ?? 0;
}
```

- **A field with `undefined` replaces the default.** VerifyScript cannot tell it from a field that is not there. So where `options.min` is `undefined`, `merged.min` is the default or `undefined`, although TypeScript gives it the type `number`. Test the field, as here with `??`, before you calculate with it.
- **Missing objects.** `options` can be `null` or `undefined`, which copies nothing.
- **Hidden fields.** An object can have more fields than its type declares. So a field before a spread is known only if the type of the spread object declares it too. A field after the spread keeps its value.

**Limits.** Spread an object parameter or a `const` with an object by its name. Fields that hold objects or arrays cannot be read from the result, and class methods cannot make one. The assumption about [copied fields](#copy-a-record-in-a-return-statement) applies, and checked exports reject the function.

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

`largerHalf` needs both guarantees of `halves` to prove its bound. Reversing the two fields violates only `ordered`, on odd inputs.

**Limits.**

- Declare the result in place, as here, or with the name of an interface or an alias. A field can have the type `bigint`, `boolean`, `string`, `number`, `int`, `float64` or `float32`, with or without `readonly`. In JavaScript, write `@returns {{ low: bigint, high: bigint }}` or name the type with `@typedef`. TypeScript can also use types such as [`uint8`](../numbers.md), whose range is checked when the record is returned.
- A tagged result has the form `{ readonly ok: true; readonly value: bigint } | { readonly ok: false }`. Return literal tags and guard payload reads, as in `!result.ok || result.value >= 0n`.
- Return the call from a function with such a result, or bind it directly to an inferred `const` and read fields by name. Whole-record aliasing, writes, spreads, getters and nested records are excluded.
- Nested records are allowed in a result [beside `null`](../supported/values.md#arrays-and-objects-that-can-be-missing), one [with a named type](collections.md#read-an-array-of-records) and one [that holds an array](#return-an-object-with-an-array), which follow their own rules.
- The emitted declarations retain `readonly`. JavaScript callers receive ordinary objects and can invalidate the guarantees by mutating them.
- Scalar replacement review skips record results.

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

Declare the type inline, with an `interface` or a `type` alias, or with a JSDoc `@typedef {{ readonly x: number, readonly y: number }} Point`. A `@typedef {object} Point` with a tag such as `@property {number} x` or `@property {number} [x]` for each field works too. A field that the function reads is a `number`, `int`, `float64`, `float32`, `bigint`, `boolean` or `string`, a [union](../supported/values.md#unions-of-scalar-types) of such scalars, or another such record. A type such as [`uint8`](../numbers.md) adds its range as a precondition. A scalar field can be [optional, `null` or `undefined`](../supported/values.md#values-that-can-be-null-or-undefined). A field can also hold [an array](#read-an-array-in-a-field), and the type can be [a class](../classes/instances-in-functions.md#read-an-instance-in-a-function).

Read fields by name, as in `box.min.x` or `box['min']`, or name them with a local pattern such as `const { x, y } = box.min`. Pass the parameter, a nested record such as `box.min`, or a fresh object literal to another verified function or a specification. The fields do not have to be `readonly`: a function can also [assign to them](#change-a-record).

A key with a [literal type](../supported/values.md#literal-types), as in `item[axis]` with `axis: 'x' | 'y'`, reads one of the listed fields. They have to be scalars. The key must name one of them, so a key of type `string` needs a precondition such as `@requires axis === 'x' || axis === 'y'`.

**Limits.**

- The record itself cannot be stored in a local, returned, read with a computed key that can have any value, used with `delete` or passed to a function that is not checked.
- The parameter can have a constant object as its default, as in `options: { final?: boolean } = {}`. A function that [assigns to the fields](#change-a-record) and a class method cannot have such a default.
- `'min' in range` is true if the type has the field `min` and its value is not `undefined`. Otherwise either result is possible, because an object can have a field that its type leaves out, and a field can hold `undefined`. For `range.hasOwnProperty('min')` either result is always possible, because the object can inherit the field.
- The name in such a test is a literal. The proof assumes that `range` is an object, and `in` is rejected for a type for which TypeScript accepts a scalar, such as `{ length: number }`. The test works in the code of a function, but not in a contract, a loop condition or a callback. `Object.hasOwn(range, 'min')` is rejected.
- In a local pattern, a scalar field can have a literal default, as in `const { z = 5n } = s`, which replaces only `undefined`. Rest elements are unsupported.
- The type of an argument must declare each field that the parameter declares, also one that is optional or cannot be read. A fresh literal can leave out optional fields.
- The type can have fields that the function cannot read, such as methods. Reading one is an error. A literal argument can give such a field an object, an array literal, a function, a fresh empty `new Map()` or `new Set()`, or a copy `[...xs]` of a named array.
- Built-in objects such as `Date` are rejected, except those that a [contract pack](../contracts.md#contract-packs) describes.
- A package function with a contract needs `readonly` fields, and every field of its type must be one that a checked function can read.
- The proof assumes every field is an own data property whose value does not change during the call. The same object can be passed twice, as in `dot(p, p)`.
- With `--checked-exports`, an exported function first checks that each record argument is a non-null object and that its fields are own data properties of the declared types, and throws a `TypeError` otherwise. It checks each field of a supported type. This includes arrays and optional or nullable records even when the function never reads them. The guard scans every element of each such array on every call. A proxy can still report one value to the guard and another to the function.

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

The fields keep their numeric types and ranges. TypeScript decides which fields there are and which can be `undefined`, so `Partial` of a type with a nested record makes that record [optional](#pass-a-record-that-can-be-missing).

`ReturnType<typeof f>` works in the same places if the result of `f` is such a record type, declared or inferred from one. `f` can also be a constant with a declared type, such as `Reducer<Root>` in Redux:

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

**Limits.**

- The keys must be known: `Pick<T, K>` with a type parameter for `T` or `K` is rejected.
- `Pick` can select a field of an intersection with an index signature if the field has a single declaration.
- `ReturnType` is rejected if the result can be `null` or `undefined`, is a utility type or has type arguments, or if its type comes from an object literal. If the result is a numeric type such as `int`, write that type directly.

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

TypeScript decides which members there are and which types they have. A field that a child interface declares again has the type of the child, and `Options<T>` with a type parameter of the function has a field `start` that cannot be read.

**Limits.** These are rejected where the function reads the field:

- A member of a built-in base type, as in `interface Fault extends Error`.
- A numeric type such as `uint8` or `int` as the type argument that gives the field its type, because TypeScript only knows `number`. In `Box<uint8>`, declare the field with `uint8` instead of `T`.
- A field of a numeric type in a mapped type that can change it, such as `{ [K in keyof T]: number }`. The five utility types above and `{ [K in keyof T]: T[K] }` keep the numeric type.

An interface that shares its name with a class is rejected as a whole. Class methods read only an interface without `extends` and type arguments.

## Write a dictionary entry

Use a string key and rule out the inherited `__proto__` setter. The proof assumes an extensible plain dictionary with ordinary writable data properties and no custom setters.

```ts
/** @requires key !== '__proto__'
 * @ensures obj[key] === 1 */
export function set(obj: Record<string, number>, key: string): void {
  obj[key] = 1;
}
```

The key must have been written on every path that reaches a read. You can use `number`, `string`, `boolean` or `bigint` values. Pass dictionaries of one value type and scalar parameters to a synchronous function. Two parameters may name the same dictionary.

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

A scalar field can also take its value from a chained assignment. The function below reads the default once and gives both coordinates the same value.

```ts
type Point = { x: bigint; y: bigint };

/** @ensures point.x === value && point.y === value */
export function setBoth(point: Point, value: bigint = 0n): void {
  point.x = point.y = value;
}
```

A missing argument or an explicit `undefined` selects the default. In the contract, `value` already has that value. For an optional scalar field, `state.count ??= 0` writes only when the field is `null` or `undefined`. A count of zero skips evaluation of the right side.

Two parameters can be the same object, even when their types list different fields. Without `@requires a !== b`, the check of `reset` fails for the call `reset(x, x)`, and the counterexample says `alias.a.b = true`. The same goes for objects in fields, such as `a.owner` and `b.owner`.

A caller knows what the `@ensures` clauses say and that no other field of any object changed, because the check runs the body of `bump` in the caller.

**Limits.** These apply to a function that assigns to a field of a parameter, and to each function that passes an object to one:

- **Where.** A top-level function, or a top-level arrow with written types and a block body, as in `const clear = (a: Account): void => { a["value"] = 0n; };`.
- **Recursion.** A function that calls itself, also through others, needs a `@decreases` measure and cannot throw or be `async`. A call of it relies on its contract, not on its body. After the call, the caller knows nothing of a field that the function writes, in any object, except what `@ensures` says. So write `@ensures p.y === old(p.y)` for what stays the same.
- **Writes.** Write `a.x = v`, `a["x"] = v`, `a.x += v` or `a.x++` as a statement of its own. A synchronous function can also return an assignment, as in `return a.x = v`. A statement such as `[a.x, b.x] = [b.x, a.x]` writes several fields, with one value on the right for each field on the left. Replace other destructuring assignments and `Object.assign` with individual writes. A `const` can name a parameter or an object in a field, as in `const owner = a.owner`.
- **Fields.** A field is a `number`, `int`, `float64`, `bigint`, `boolean` or `string`, a numeric type such as `uint8`, whose range each write has to prove, or an object with such fields.
- **Nullable fields.** A scalar field can be optional, `null` or `undefined`, as in `count?: bigint`, but not with a refined type such as `uint8` or a literal type. Test it again after a call, which can change it through another argument.
- **Arrays.** A dense array in a required field can hold `number`, `bigint`, `boolean` or `string` values. Prove `0 <= i && i < a.items.length` to read or assign `a.items[i]`, and that the length is below `4294967295` to call `a.items.push(x)`. `a.items.reverse()` and `a.items.splice(start, count)` work as statements. Replacing the whole array is unsupported.
- **Tuples.** `range[0] = 0` works for a parameter such as `range: [number, number]`, and so does `range[i] = 0` if all elements have one type and the proof shows that `i` is one of the indices. A function that writes to such an [array with a fixed length](../supported/arrays.md#arrays-with-a-fixed-length) takes no other array, because both could be the same one.
- **Array identity.** Even if `a !== b`, a write can change both `a.items` and `b.items`, or a separate array parameter. To rule that out, require `a.items !== b.items`. Use one element type for all arrays that can change in a group of modules.
- **One type per field name.** A field name has one type in all these objects, also when no function reads the field. `{ value: bigint }` next to `{ value: int }`, or `{ value: number }` next to `{ value: int }`, in two such functions of a program is an error, because the two could be one object.
- **Argument types.** Declare every field of a parameter in its argument type too, including optional fields. Objects in fields, such as `a.child` and `b.child`, need the same fields when they can be replaced through another alias. Replace index signatures with named fields, and pass the tag and values of a tagged union as separate scalars.
- **Arguments.** An argument is a parameter, a `const` for one, or an object in a field. An object literal and a module constant are rejected. An instance of a class is accepted if the class has [only public fields](../classes/instances-in-functions.md#change-an-instance-in-a-function). Any other class changes its instances in its [methods](../classes.md).
- **Other parameters and result.** The other parameters are numbers, bigints, booleans, strings, arrays of those, or a `ReadonlyMap` or `ReadonlySet` of those. An async function cannot take a Map or a Set. An [async function](../supported/async.md) can also change an array parameter directly. The result is one of the scalars or nothing. A synchronous function that takes no array that can change, also not in a field, can return an array of scalars too. Another function cannot call it then. A scalar parameter can have a literal default. For a parameter such as `anchor: Point | undefined`, test `anchor !== undefined` before reading its fields. Type parameters, parameters marked with `?` and rest parameters are unsupported.
- **Comparisons.** If TypeScript reports TS2367 for a comparison of two parameters, use `!Object.is(a, b)` to test that they differ.
- **Loops.** A loop needs an `@invariant` for each field that code after it relies on. A loop with calls, an `await` or writes through changing references can forget the field in all objects, so state what the loop leaves unchanged in its invariant, or move the calculation into a helper that takes and returns the field value.
- **With `--isolated`.** The rules are the same, but the parameter could be an instance of a class in the files of the run. If such a class has an `@invariant`, the function cannot change a field that the invariant reads, or any array. If a class declares a field with a narrower type, such as `uint8` for `{ x: number }`, or `number` for `{ x: number | null }`, the function can only store a constant that fits. Give the parameter the narrower type, which makes each write prove it, or declare the parameter [with the class](../classes/isolated.md#check-a-function-with-a-class-argument).
- **Contracts.** `old` works only in `@ensures`, or in an `ensures` clause of a `.vts` file.
- **Assumptions.** The proof assumes that every field is an own data property, that the object is not frozen and that no object is the prototype of another.
- `--checked-exports` rejects these functions, because a guard cannot show that two arguments are different objects with plain fields.

## Pass a record that can be missing

A record parameter can be `null` or `undefined`, as in `View | null`, `View | undefined` and `view?: View`, and so can a record in a field, as in `{ margin?: Margin | null }`. Test the object before a read of a field:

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

Every read is proved to happen only where there is an object. `view!.width` without a test reports `view can be null`, and so does a contract that reads a field without a test. `view?.width` and `view?.margin?.left` give `undefined` for a missing object, also for one that is `null`.

**Limits.**

- In JavaScript, write `{?View}`, `{View | null}` or `[view]` in a `@param` tag.
- To use the object as a condition, as in `if (view)` or `view && view.width`, its type needs a required field that strings and numbers do not have. Compare an object of a type such as `{ length: number }` or `{ width?: bigint }` with `null` instead.
- A `const` can give the object another name, as in `const margin = view?.margin`. Test the new name before a read.
- `const { width = 0n } = view ?? DEFAULTS` reads the fields of a [constant object](../supported/arrays.md#lookup-tables) where the record is missing.
- Comparing the object with another object, `typeof view`, any other `view ?? other` outside an argument and storing it in a `let` are rejected.
- A call can pass `null`, `undefined`, a record, a fresh literal, another parameter that can be missing, or an element of an array, such as `views[0]` or `views.find(...)`. A parameter without `null` needs a proof that the object is there, and so does one without `undefined`.
- The only default is `null`, as in `view: View | null = null`. It also replaces the argument `undefined`.
- An argument can choose between such objects, as in `label(c ? views[0] : undefined)`, `label(view ?? fallback)` and `draw({ view: c ? a : b })`. To the left of `??` it needs the name of an object or an element of an array.
- A call whose result is an object or an array does not take such a choice. Use `if` and `else` with a call in each.
- An argument must have a type that declares each nested record which the called function reads and which can be missing.
- An [element of an array and a result](../supported/values.md#arrays-and-objects-that-can-be-missing) can be missing too, also a [tagged union](#pass-a-tagged-union). A record that is changed, a parameter of a package function and a field of such a parameter cannot be missing.

## Destructure a parameter

A top-level function can take the fields out in its parameter list, and its contracts use the bound names:

```ts
/** @ensures result === (left + right) * scale */
export function sum({ a: left, b: right, scale = 1n }: { a: bigint; b: bigint; scale?: bigint }): bigint {
  return (left + right) * scale;
}
```

Fields can be renamed, and patterns can nest, as in `{ min: { x } }`. A field with a constant default can be left out, or be optional in the type. The default replaces `undefined`, but not `null`.

**Limits.**

- Without a default, an optional field can be `undefined`. A default must fit the type of its field. The whole parameter can have a constant default too, as in `{ scale = 1n } = {}`.
- Rest elements, computed and quoted keys, array patterns, a default for a nested pattern and defaults that are not constant are rejected.
- Each argument must meet the type of every field, including those that the pattern leaves out.
- A call of a package function that destructures must also give a value to every optional field and parameter, because a declaration does not show the defaults. A `@param` tag for a pattern is matched by its position, so write one for each parameter, in order.
- Name the parameter instead in methods, in callbacks and in functions that `--checked-exports` guards.

## Pass a tagged union

In a union of object types, a field with literal types, the tag, can say which one the value is. The other fields can be read where the tag is known:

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

Every read of a field that some members lack is proved to happen only where the tag allows it. A caller proves that the tag has one of the listed values, and that the fields of that member are there and in their range. An argument can be an object literal, a parameter with the same type, or one with only some of the members.

**Limits.**

- A `@requires` for the tag counts in the proof, but TypeScript still wants an `if` or `switch` before the read.
- The tag is a string, number, bigint or boolean. A member can list several values, as in `kind: 'dot' | 'point'`, but no value can belong to two members.
- The union can be an alias, a nested union, an `interface`, a JSDoc `@typedef` or `Readonly<Shape>`. A generic alias such as `Option<bigint>` works when its members are explicit object types, as in `type Option<T> = { kind: 'some'; value: T } | { kind: 'none' }`.
- The other fields need a scalar type, which can be optional or `null`, or the type of a plain object, the same in each member that has the field, as in `{ kind: 'line'; from: Point | null }`. An array, a `Map` or another tagged union in a field of a member cannot be read.
- If several members have a field with different types, as in `{ kind: 'n'; value: number } | { kind: 's'; value: string }`, a test of the tag gives it the type of that member, and before one it is a [union](../supported/values.md#unions-of-scalar-types). Some members can have only `null` or `undefined` there, as in `{ ok: true; err: null } | { ok: false; err: string }`.
- A name such as `int` or `uint8` must be the same in all of the members that have the field, apart from those with only `null` or `undefined`.
- `const { side } = s` works after a test of the tag.
- A [check that every member is handled](../supported/statements.md#a-check-that-every-case-is-handled), such as `assertNever(s)`, is proved.
- `'side' in s` does not say which member it is, because an object can have more fields than its type says. Compare the tag.
- Without a tag, as in `{ x: number; native: boolean } | { x: number }`, a field that every member has with one type can be read at once. A field that some members lack can have [any value](../supported/values.md#values-of-any-type) or be missing, also after `'native' in event`. Test its type before a use, as in `event.native === true`.
- The union can be the type of a named parameter, of the [elements of an array](collections.md#read-an-array-of-records), or of a field in such an object, as in `{ id: number; shape: Shape }`, where `order.shape.kind` is the tag.
- The parameter, array element or field can also be `null` or `undefined`, as in `s?: Shape`, `(Shape | null)[]` and `{ shape?: Shape | null }`. Check the field before reading the tag, as in `order.shape?.kind === 'square'`.
- A function can return an array element or declare a result such as `Shape | null` or `Shape | undefined`. Check that the result exists before reading the tag, as in `result == null || result.kind !== 'square' || result.side >= 0`.
- A field of an object in an array field such as `shop.orders`, a destructured parameter and the parameters of package functions and [class methods](../classes.md) cannot have a tagged union type.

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

`order.items` works like an array parameter, with the same rules for [scalars](collections.md#check-array-callbacks) and for [records](collections.md#read-an-array-of-records). `const items = order.items`, a local pattern and a pattern in the parameter give it a name.

**Limits.** These cover arrays that the function only reads. A function that [changes a record](#change-a-record) can read and write a dense array of scalars in a required field.

- **Arguments.** Pass `order.items` to a checked function with an array parameter, `order` to one that reads the field, or a literal such as `{ id: 1, items: xs, tags: order.tags }`, where `xs` is the name of an array. If the function reads the field, give an array literal a name first, as in `const none: readonly Item[] = []`.
- **Arrays that `push` can change.** A local array that `push` can still change cannot be passed in a literal if its elements are scalars or if the called function returns an array. Pass a copy with a name, as in `const copy = xs.slice()`.
- **Type arguments.** The type of the elements can be a type argument, as in `page: Page<Item>` for `interface Page<T> { rows: T[]; total: number }`. The argument is a scalar or one plain object type, not a numeric type such as `uint8`, a type parameter of the function, or a type with `null` or `undefined`.
- **Missing objects.** The parameter can be `null` or `undefined`, as in `order?: Order`. Test it before a read of the array, as in `order !== undefined && order.items.length > 0`. An array in a nested record that can be missing, `order?.items` and a call that passes on such a parameter are rejected.
- **Missing arrays.** The array can be `null` or `undefined`, as in `items?: Item[]` and `tags: string[] | null`. Test it before a read, as for [an array parameter that can be missing](../supported/values.md#arrays-and-objects-that-can-be-missing). In an `async` function, test it again after each `await`.
- **Arrays inside elements.** Of an array inside an element, only the length can be read, as in `orders[i].items.length` and `orders.filter((order) => order.items.length > 0)` for a parameter `orders: readonly Order[]`. `orders[i].items[j]` and a loop over `orders[i].items` are rejected everywhere.
- **Outer array of such a read.** The outer array is a parameter, or an array of its elements such as `orders.filter(...)`, `[...orders]` or `[orders[0]]`. An array built with `push`, the result of a function and an array in a field such as `shop.orders` are rejected.
- **Elements with only arrays.** The elements of an array can have only arrays in their fields, as in `readonly { items: Item[] }[]`.
- **Arrays of browser objects.** Of an array such as `items: Array<HTMLElement | null>`, only the length can be read.
- **Identity.** Two fields can hold the same array. Two arrays cannot be compared with `===`.
- **Rejected.** An array in a tagged union, and an array of arrays, which only a [parameter](../supported/arrays.md#arrays-of-arrays) can be. An [array with a fixed length](../supported/arrays.md#arrays-with-a-fixed-length) works. A [class method](../classes.md) cannot read an element of such an array. `--float64` rejects arrays.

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

**Limits.** These are for a function with such a claim, unless the first bullet says otherwise:

- **Without a claim.** The function follows the rules for [other objects](../supported/values.md#arrays-and-objects-that-can-be-missing), and in its object literal a new array needs a name first, as in `const few = rows.slice(0, 2)`. A result type written in place always needs the claim. A type with only arrays, as in `{ readonly page: { readonly rows: readonly Item[] } }`, never does.
- **Result type.** Written in place, an interface or an alias, also with type arguments, as in `Page<Item>`. In JavaScript, `@returns {{ rows: Item[], total: number }}` and a `@typedef` work.
- **Returns.** Each `return` gives an object literal, an object parameter, a constant with the result of such a function, a call of one, or an object from a Zod parse with a separate result type. In a literal, an array can be a name, an array literal, `map`, `filter`, `slice`, a spread, a choice such as `test ? xs : []`, or a local array built with `push`.
- **Callers.** Bind the call to a `const` or to a pattern, as in `const { rows, total } = page(xs, 10)`, return it, or read an array directly, as in `page(xs, 10).rows.length`. A `let` cannot hold the result. An array literal needs its name, as in `[...pages, p]` and not `[...pages, page(xs, 1)]`.
- **Reads.** `p.rows` works like [an array in a field of a parameter](#read-an-array-in-a-field), and `p` can be passed to a function that takes such an object. Of the arrays in the elements, [only the length](#read-an-array-in-a-field) can be read.
- **Shared arrays.** An array in a field with a type such as `readonly Item[]` can be a parameter or an array in one. With `Item[]`, the caller can change the array, so it needs a new one, as for [an array result](collections.md#return-an-array).
- **Missing arrays.** A field can be `null` or `undefined` instead of an array, as in `{ readonly rows?: readonly Item[] }`. Test it before a read.
- **Arrays that `push` can change.** Such a local array cannot be passed to a function with such a result, because the result could hold it.
- **Elements.** A function that can return an element of an array, as in `return pages[i]`, cannot give the arrays in its result.
- **Rejected.** Such a result beside `null` or `undefined`, as in `Page<Item> | null`, a constant with an object literal that holds an array, and such a result of an `async` function, a function with `@trusted` or a [class method](../classes.md). `Page<T>` in a function with the type parameter `T` is rejected too.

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

A missing key gives `undefined`, although TypeScript says `T`, so `return link.attributes.rel` reports `link.attributes.rel can be undefined`. Test the value, as in `typeof r.a === 'string'`, use `??`, store it in a local of type `T | undefined`, or pass it to a checked function whose parameter can be `undefined`.

**Limits.**

- `r.a`, `r['a']`, `const { a } = r` and a pattern such as `{ a = 'x' }: Record<string, string>` read the same key. Only a plain name works as the key: `r['data-id']` and a calculated key such as `r[k]` are rejected for read-only records. For a write followed by a read, see [dictionary entries](#write-a-dictionary-entry). For a table that never changes, use a [lookup table](../supported/arrays.md#lookup-tables).
- The keys of `Record<'a' | 'b', T>` and of a mapped type such as `{ [key in 'a' | 'b']: T }` are always there, also in `Pick`, `Omit` and `Required` of one. A mapped type needs the same type for each key, and its keys cannot be written as `keyof T`. Fields that the type declares beside the index signature are read as in any record.
- Reading a member that every object has, such as `toString` or `constructor`, is an error. Declare it as a field if you need it.
- `T` is a scalar or a [union of scalar types](../supported/values.md#unions-of-scalar-types), also with `null` or `undefined`. If `T` is `unknown` or `any`, the value of a key is an [unknown value](../supported/values.md#values-of-any-type). If `T` is a record or array type, a key can be [a missing record](#pass-a-record-that-can-be-missing) or [a missing array](#read-an-array-in-a-field), as in `r.a?.x` and `r.a?.length`.
- A key that is missing and one that holds `undefined` are the same in a proof, so [`'a' in r`](#pass-a-record) can be true or false if `r.a` is `undefined`. `Object.hasOwn(r, 'a')` and `for...in` are rejected.
- A call can pass a fresh literal, where a key that is left out is missing, or an object whose type also has the key.
- Arrays of such objects, tagged unions with an index signature and the parameters of package functions are rejected.
- With `--checked-exports`, an exported function checks the keys that a checked function reads. Each has to be an own data property of type `T`, or be absent.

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

The proof knows only that there are 0 or more strings, because an object can have more keys than its type lists and can lack one of them. So `Object.keys(p).length >= 2` is not proved for `p: { x: number; y: number }`, and neither are the order of the keys and that they differ.

To visit values, use `for (const v of Object.values(o))` or `for (const [k, v] of Object.entries(o))`. The key is a string. The value is unknown, even if every field in the type is a number, so check it before using it:

```ts
/** @ensures result >= 0 */
export function positive(o: Record<string, number>): number {
  for (const [key, value] of Object.entries(o))
    if (key.length > 0 && typeof value === 'number' && value > 0) return value;
  return 0;
}
```

**Limits.**

- `o` is a parameter with a record type or a type parameter that extends `object`, a field of such a record, or an element of an array of records. If it can be `null` or `undefined`, test it first.
- The keys of an array, a string, a value of type `unknown` or `any`, and an object in a class are rejected, and so is a parameter with a field that the function changes.
- The array works like the result of `filter`. In a contract, a loop condition or a callback, it is rejected. For a loop condition, store it first, as in `const keys = Object.keys(o)`.
- A read with a key from this list, as in `o[k]`, is rejected.
- The proof assumes every enumerable field, including extra fields, is a plain data property. `--checked-exports` rejects these loops because a getter on an extra field could run code.

## Read the length of an array-like value

A top-level function can read `length` on a parameter typed `ArrayLike<T>`:

```ts
/** @ensures Object.is(result, xs.length) */
export function size(xs: ArrayLike<number>): number {
  return xs.length;
}
```

The length is a number and can be negative, fractional or `NaN`. A function can return a literal-index read of an `ArrayLike<number>` parameter as `number | undefined`. Even a positive length does not guarantee that any particular index exists. Unions of `ArrayLike` types share a numeric length after checking for null or undefined.
