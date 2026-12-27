# RattleScript modules (.rts)

A `.rts` module uses TypeScript-style types and puts proof clauses directly before the body. Save this as `clamp.rts`. Callers must prove that the interval is valid. The implementation must establish all four guarantees and the assertion inside the function.

```text
export function clamp(x: bigint, low: bigint, high: bigint): bigint
  requires low <= high;
  ensures low <= result && result <= high;
  ensures x >= low || result === low;
  ensures x <= high || result === high;
  ensures x < low || x > high || result === x;
{
  if (x < low) return low;
  if (x > high) return high;
  assert low <= x && x <= high;
  return x;
}
```

```sh
rts check clamp.rts
rts build clamp.rts
node --input-type=module -e "import { clamp } from './build/clamp.js'; console.log(clamp(12n, 0n, 10n))"
```

`rts build` writes to a `build` folder in the current directory, or to the folder given with `--outDir`, and prints the path of each file it writes. The folder of a source does not matter: `rts build /tmp/e.rts` writes `build/e.js` here too. Two sources with the same name in one build are an error, but a later build replaces the files of an earlier one. The last command prints `10n`. Open `build/clamp.js` to see what ships. The contract is now a JSDoc comment, and the assertion is gone.

```js
/**
 * @param {bigint} x
 * @param {bigint} low
 * @param {bigint} high
 * @returns {bigint}
 * @requires low <= high
 * @ensures low <= result && result <= high
 * @ensures x >= low || result === low
 * @ensures x <= high || result === high
 * @ensures x < low || x > high || result === x
 */
export function clamp(x, low, high) {
  if (x < low) return low;
  if (x > high) return high;
  return x;
}
```

`ensures` reads parameters at entry, even when the body reassigns them. Top-level `const` values and parameter defaults must be closed constant expressions, and `build` needs explicit types on exported ones. A default can also [read the parameters before it](supported.md#parameter-defaults). See [what is checked](verification.md#what-is-checked) for the full subset.

## Publish the contracts of a module

`rts build` writes the contract of each function into both the `.js` and the `.d.ts` file. A project that installs the result gets [checked calls](contracts.md#contracts-of-packages) with no further setup.

- Each function has one JSDoc comment. It has the text and tags you wrote above the function, the types, and one tag for each `requires`, `ensures` and `decreases` clause.
- Types such as `int` stay in the comment, because the emitted type is `number`. With `--safe-integer`, a plain `number` becomes `int` there.
- Calls to `spec` functions are replaced by their definitions. A refined type becomes a `@requires` or `@ensures` tag.
- An exported function without `requires` and `ensures` gets `@requires true` in the `.d.ts` file. The build has verified it, so callers may use it.
- `assert`, loop invariants, lemmas and ghost variables do not appear in the output.

The build stops with an error if a clause has no JSDoc form that means the same, such as one with a multi-line template literal.

You can also run `rts check` on the emitted `.js` file. It fails if the proof needs something that JavaScript does not keep: a loop invariant, the numeric type of a local variable, a record result or a callback type.

A module can call functions of a package too. Import them by name, as in `import { boxes } from 'acme';`. The import stays in the output.

## Verify a record result

In [halves.rts](https://github.com/bhouston/rattlescript/blob/main/examples/native/halves.rts), the caller can use both named guarantees from one call. Reversing the two fields violates only `ordered` on odd inputs. Removing either guarantee leaves the caller unable to prove its bound from the contract.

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

Use a fresh object literal with inline `readonly` fields of type `bigint`, `boolean`, `number`, `int`, `float64` or `float32`. TypeScript can also use types such as [`uint8`](numbers.md), whose range is checked when the record is returned. A tagged result can have the form `{ readonly ok: true; readonly value: bigint } | { readonly ok: false }`. Return literal tags and guard payload reads, for example with `!result.ok || result.value >= 0n`.

Bind a call directly to an inferred `const` and read fields by name. The verified subset excludes whole-record aliasing, writes, spreads, getters and nested records. A function that returns `null` beside an object follows [other rules](supported.md#arrays-and-objects-that-can-be-missing), and so does [one with a named type](#read-an-array-of-records). Both allow nested records. The emitted declarations retain `readonly`. JavaScript callers receive ordinary objects and can invalidate the guarantees by mutating them. Scalar replacement review skips record results.

## Pass a record

A parameter can be a record with fixed keys. In [points.rts](https://github.com/bhouston/rattlescript/blob/main/examples/native/points.rts), a box holds two points and a label.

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

Each field path, such as `box.min.x`, is a separate input in proofs and counterexamples. Remove the ordering precondition and the checker reports a box with `box.min.x` greater than `box.max.x`. Declare the type inline, with an `interface` or a `type` alias, or with a JSDoc `@typedef {{ readonly x: number, readonly y: number }} Point`. The function can read fields of type `number`, `int`, `float64`, `float32`, `bigint`, `boolean`, `string`, a [union](supported.md#unions-of-scalar-types) of such scalars or another such record. In JavaScript and TypeScript, a type such as [`uint8`](numbers.md) adds its range as a precondition. A field with a scalar can be [optional, `null` or `undefined`](supported.md#values-that-can-be-null-or-undefined).

`Pick`, `Omit`, `Partial`, `Required` and `Readonly` of such a record type work as the type of a parameter or a field, also inside each other. The fields keep their numeric types and ranges:

```ts
import type { int, uint8 } from '@rattlescript/core';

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
import type { int, uint8 } from '@rattlescript/core';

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

A field can also hold [an array](#read-an-array-in-a-field). The type can have other fields too, such as methods. Reading one of them is an error where the function does it. A parameter without any field that can be read is accepted if the function only passes it on or does not use it. Built-in objects are rejected, such as `Date`, whose properties can be getters, except those that a [contract pack](contracts.md#contract-packs) describes. In TypeScript and JavaScript, the type can also be [a class](classes.md#read-an-instance-in-a-function).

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

Read fields by name, as in `box.min.x`, in code and contracts. Pass a record parameter, a nested record such as `box.min`, or a fresh object literal with the declared fields to another verified function or a specification. A literal can give a field that the function cannot read another object, an array literal, an arrow function, a parameter or a field of one, as in `total({ total: 1n, tags: order.tags })`. The type of an argument must declare each field that the parameter declares, also one that is optional or cannot be read. Otherwise reading it could run a getter, which TypeScript accepts there. A fresh literal can leave out optional fields. A local pattern such as `const { x, y } = box.min` names fields, with renames and nesting but without defaults and rest elements. The record itself cannot be stored in a local, returned or read with a computed key. A literal key works, as in `box['min']`.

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

- `order.items` works like an array parameter, with the same rules for [scalars](#check-array-callbacks) and for [records](#read-an-array-of-records). `const items = order.items`, a local pattern and a pattern in the parameter give it a name.
- Pass `order.items` to a checked function with an array parameter, `order` to one that reads the field, or a literal such as `{ id: 1, items: xs, tags: order.tags }`, where `xs` is the name of an array. If the function reads the field, `items: []` and other array literals are rejected there. Give the array a name first, as in `const none: readonly Item[] = []`.
- The type of the elements can be a type argument, as in `page: Page<Item>` for `interface Page<T> { rows: T[]; total: number }`. The argument is a scalar or one plain object type. A numeric type such as `uint8`, a type parameter of the function, and a type with `null` or `undefined` are rejected there.
- The array can be `null` or `undefined`, as in `items?: Item[]` and `tags: string[] | null`. Test it before a read, as for [an array parameter that can be missing](supported.md#arrays-and-objects-that-can-be-missing): `if (!order.items) return 0`, `order.items?.length` and `(order.items ?? []).length` work. A literal argument can leave out an optional array or pass `null` or `undefined` where the type has them. In an `async` function, test it again after each `await`, because other code can replace it.
- Of an array inside an element, only the length can be read, as in `orders[i].items.length` and `orders.filter((order) => order.items.length > 0)` for a parameter `orders: readonly Order[]`. The outer array is a parameter, or an array of its elements such as `orders.filter(...)`, `[...orders]` or `[orders[0]]`. An array built with `push`, the result of a function, an array in a field such as `shop.orders`, and an array with a new object are rejected there, also as the argument of a function that reads such a length. `orders[i].items[j]` and a loop over `orders[i].items` are rejected everywhere.
- Two fields can hold the same array, and an object can be in several arrays, as for [elements of arrays](#read-an-array-of-records). Two arrays cannot be compared with `===`.
- The function cannot change the array or its elements, and a function that [changes a record](#change-a-record) cannot read an array in a field.
- A local array that `push` can still change cannot be passed in a literal if its elements are scalars or if the called function returns an array. Pass a copy with a name, as in `const copy = xs.slice()`.
- These are rejected: an array in a record that can be missing or in a tagged union, a tuple, an array of arrays, and a result with an array in a field. A [class method](classes.md) cannot read an element of such an array. `--float64` rejects arrays.

### Change a record

A top-level function can assign to the fields of an object parameter. A contract reads a field as it is when the function returns, and `old(a.value)` is the value when the function was called:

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

Two parameters can be the same object. Without `@requires a !== b`, the check of `reset` fails for the call `reset(x, x)`, and the counterexample says `alias.a.b = true`. This goes for every two objects that have a field of the same name, also for objects in fields, such as `a.owner` and `b.owner`.

A caller sees what the function does. After `bump(a)`, the caller knows what the `@ensures` clauses say and that no other field of any object changed, because the check runs the body of `bump` in the caller. A value that the caller read before the call stays what it was, so `const before = a.value; bump(a); return before === a.value;` returns `false`.

These rules apply to a function that assigns to a field of a parameter, and to every function that passes an object to one:

- The contract is in JSDoc tags, or in `requires` and `ensures` clauses of a `.rts` file. `old` works only in `@ensures`.
- A field is a `number`, `int`, `float64`, `bigint`, `boolean` or `string`, a numeric type such as `uint8`, or an object with such fields. A write to a `uint8` field has to prove the range. An object can have optional fields, fields that can be `null`, arrays in fields, index signatures and tagged unions, but these functions cannot read or write them.
- A field name has one type in all these objects, also when no function reads the field. `{ value: bigint }` and `{ value: int }` in two such functions of a program is an error, because the two could be one object. So is `{ value: number }` next to `{ value: int }`: TypeScript lets an object of the second type be passed or stored as the first, where a write of `0.5` would break the `int`.
- Write `a.x = v`, a compound assignment such as `a.x += v`, or `a.x++`, as a statement of its own. A `const` can name a parameter or an object in a field, as in `const owner = a.owner`.
- The other parameters are numbers, bigints, booleans, strings, or arrays of those that the function only reads. The result is one of the scalars or nothing. Type parameters, default values, optional and rest parameters are rejected.
- An argument is a parameter, a `const` for one, or an object in a field. An object literal, a module constant and an instance of a class are rejected. A class changes its instances in its [methods](classes.md).
- The functions cannot call themselves or each other in a cycle.
- A loop needs an `@invariant` for each field that code after it relies on. A loop that writes `a.value` forgets `value` in every object, so say `b.value === old(b.value)` in the invariant if the loop leaves `b` alone.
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
- An argument can choose between such objects, as in `label(c ? views[0] : undefined)`, `label(view ?? fallback)` and `draw({ view: c ? a : b })`. RattleScript checks the call once for each choice. To the left of `??` it needs the name of an object or an element of an array. A call whose result is an object or an array does not take such an argument. Use `if` and `else` with a call in each. If the test calls a function and something to its left in the call has a check, such as `pay(at(i), valid(i) ? a : b)`, store the test in a `const` first.
- A counterexample shows `view = null`, or `view = {…}` with the fields.
- An [element of an array and a result](supported.md#arrays-and-objects-that-can-be-missing) can be missing too. A tagged union, a record that is changed, and a parameter of a package function or a field of one cannot.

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
- `r.a`, `r['a']`, `const { a } = r` and a pattern such as `{ a = 'x' }: Record<string, string>` read the same key. Only a plain name works as the key: `r['data-id']` and a calculated key such as `r[k]` are rejected. For a table that never changes, use a [lookup table](supported.md#lookup-tables).
- Every object has members such as `toString` and `constructor`, which a read gives if the key is missing. Reading one of these names is an error. Declare it as a field if you need it.
- `T` is a scalar or a [union of scalar types](supported.md#unions-of-scalar-types), also with `null` or `undefined`. If `T` is `unknown` or `any`, the value of a key is an [unknown value](supported.md#values-of-any-type), so test its type first. If `T` is a record type, a key can be [a missing record](#pass-a-record-that-can-be-missing). Test it, or read `r.a?.x`. If `T` is an array type, a key can be [a missing array](#read-an-array-in-a-field), as in `r.a?.length`.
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
- `Object.values(o)` and `Object.entries(o)` are rejected, because a field that the type does not list can have a value of any type. A read with a calculated key, such as `o[key]`, is rejected too.

### Pass a tagged union

A parameter can be a union of object types if a field with literal types, the tag, says which one the value is. The other fields can be read where the tag is known:

```ts
import type { uint8 } from '@rattlescript/core';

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
- The tag is a string, number, bigint or boolean. A member can list several values, as in `kind: 'dot' | 'point'`, but no value can belong to two members. An alias, a nested union, an `interface` and a JSDoc `@typedef` work too. For the whole union, a type with type arguments, such as `Option<bigint>` or `Readonly<Shape>`, does not.
- The other fields need a scalar type, which can be optional or `null`, or the type of a plain object, as in `{ kind: 'line'; from: Point | null }`. An object needs the same type in each member that has the field. An array, a `Map` or another tagged union in a field cannot be read. If several members have a field with different types, as in `{ kind: 'n'; value: number } | { kind: 's'; value: string }`, a test of the tag gives it the type of that member, and before one it is a [union](supported.md#unions-of-scalar-types). Some members can have only `null` or `undefined` there, as in `{ ok: true; err: null } | { ok: false; err: string }` or with `err?: undefined`. A name such as `int` or `uint8` must be the same in all of the members that have the field, apart from those with only `null` or `undefined`, and then the field can be read only where the tag gives it that type. A function that does not read such a field can still take the union.
- `const { side } = s` works after a test of the tag. The tag must allow the field wherever `side` is used.
- A [check that every member is handled](supported.md#a-check-that-every-case-is-handled), such as `assertNever(s)`, is proved.
- An object can have more fields than its type says, so nothing is known about `side` if `kind` is `'none'`. For the same reason, `'side' in s` is rejected. Compare the tag.
- The union must be the type of a named parameter, or of the [elements of an array](#read-an-array-of-records). The parameter and the elements can also be `null` or `undefined`, as in `s?: Shape` and `(Shape | null)[]`. Fields and destructured parameters cannot have such a type, and neither can the parameters of package functions. A result can have it only if the function returns an element of such an array.
- With `--checked-exports`, an exported function tests the tag first and then the fields of that member.

### Destructure a parameter

A top-level function can take the fields out in its parameter list. Contracts use the bound names. This works in JavaScript, TypeScript and `.rts` files.

```ts
/** @ensures result === (left + right) * scale */
export function sum({ a: left, b: right, scale = 1n }: { a: bigint; b: bigint; scale?: bigint }): bigint {
  return (left + right) * scale;
}
```

- Fields can be renamed, and patterns can nest, as in `{ min: { x } }`.
- A field with a constant default can be left out, or be optional in the type. The default replaces `undefined`, but not `null`. Without a default, an optional field can be `undefined`. A default must fit the type of its field. The whole parameter can have a constant default too, as in `{ scale = 1n } = {}`.
- Rest elements, computed and quoted keys, array patterns, a default for a nested pattern and defaults that are not constant are rejected.
- A package function can destructure too. A call must meet the types of all fields, also those that the pattern leaves out. It must also give a value to every optional field and parameter, because a declaration does not show the defaults. A `@param` tag for a pattern is matched by its position, so write one for each parameter, in order.
- Name the parameter instead in methods, in callbacks and in functions that `--checked-exports` guards.

## Read an array of records

The elements of an array parameter can be records, with the same types and the same assumptions as a [record parameter](#pass-a-record):

```ts
import type { int } from '@rattlescript/core';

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
- `const next = [...items, { price: 1, tag: '' }, other[0]]` makes a new array of new objects, elements and [record parameters](#pass-a-record). `const kept: Item[] = []` starts an array that [`push`](#build-an-array-with-push) can add them to. An object literal can hold an element too, as in `{ item: items[0], count: 2 }`, and so can a new array of such literals. A literal lists its fields by name, without spread, getters and methods.
- `items.map((item) => ({ tag: item.tag, price: 0 }))` makes an array of new objects. The callback can also return an element, as in `item.price > 9 ? { tag: item.tag, price: 9 } : item`. A type for the result goes on the `const` or the function, not on the callback.
- A new object is not known to be the same as any other one, nor to be a different one. A proof can use its fields but not `next[0] !== items[0]`.
- `items.toSorted((a, b) => a.price - b.price)` sorts by one `number` field, and `b.price - a.price` sorts from high to low. The new array has the same objects, and those with equal prices keep their order. The order is known only if no price is `NaN`, so a precondition such as `items.every((item) => !Number.isNaN(item.price))` has to say so for a `number`. An `int` needs none. Every other comparison is rejected.
- `items.includes(e)` and `items.indexOf(e)` look for an element by identity, where `e` is an element such as `other[i]` or the result of `find`. `indexOf` gives the first position of an object that is there twice. An `e` that is `undefined` is never found. A new object such as `{ price: 1, tag: '' }` is rejected there, because it is never found either. Use `some` or `findIndex` to compare fields.
- `const cheap = items.filter((item) => item.price < 10)` and `const rest = items.slice(1)` make a new array of the same records, with all of these uses. So does a chain, as in `items.filter(...).slice(0, 3)`. The result needs no name where a statement always reads it, as in `return items.filter(...)[0]`.
- The result of `find` can be `undefined`. Test it as in `if (hit)` or `hit === undefined`, or read a scalar field with `hit?.price`. `items[i] === undefined` says whether the index is outside the array.
- Pass the array, or an element such as `items[i]`, to another checked function. For the array, both functions must declare each field with the same type.
- A function can return an element, as in `Item` or `Item | undefined`, or an array of elements, as in `readonly Item[]` or `Item[]`. An alias can name the type, and without a type the inferred one counts if an array parameter has these elements. The value is an element, a new object, a record parameter, `undefined`, an array of them, or a call of another such function, also in `test ? items[0] : undefined`. Bind the call to a `const`, or return it. Each field needs the same type in the result as in the array. A result that can be `null` follows [other rules](supported.md#arrays-and-objects-that-can-be-missing).
- `===` between two elements, such as `items[0] === items[1]` or `items.some((item) => item === result)`, asks whether they are the same object, as in JavaScript. Equal fields do not prove that, and one object can be in an array twice or in two arrays. The same object has the same fields. A counterexample has a line such as `items[0] === items[1]: true` for elements that are one object.
- Changes to a new object, such as `next[0].price = 2`, are rejected, and so are changes to an array other than `push` to one that started as a literal without spreads. That array cannot get a second name while it can change, so copy it with `kept.slice()`. Comparing an element with a [record parameter](#pass-a-record) or an object inside an element is rejected too.
- An element cannot be a condition if TypeScript accepts `''` or `0` for its type, as for `{ length: number }` or a type without a required field. Compare it with `undefined`.
- The elements can have a [tagged union](#pass-a-tagged-union) as their type, as in `readonly Shape[]`. A field that only some members have is read where the tag of that element is known, as in `shapes.filter((s) => s.kind === 'square' && s.side > 3)`, and its range holds for the elements with that tag. A function can return such an element or an array of them. A field with different types in the members cannot be read.
- A [function of a package](contracts.md#contracts-of-packages) can take a `readonly` array of objects whose fields are all `readonly`. A call proves the range of every field of every element.
- A function that [changes a record](#change-a-record), or calls one that does, cannot take an array of records, because an element could be the object that changes.
- An element can have a field with an array, but no function can read that field, as in `orders[i].items`. Give the function the array as a parameter of its own.
- Elements can be [`null` or `undefined`](supported.md#arrays-and-objects-that-can-be-missing), as in `readonly (Item | null)[]`.
- A class method can [read such an array](classes.md#read-an-array-of-objects-in-a-method) in a parameter or in a field, without elements that can be missing.

## Check array callbacks

Array parameters may contain numeric, bigint, boolean or string elements, which can also be [`null` or `undefined`](supported.md#values-that-can-be-null-or-undefined). The type can be `readonly number[]`, `ReadonlyArray<number>`, `Readonly<number[]>`, `number[]` or `Array<number>`. With the last two, the function can only read the array or pass it directly to another checked function. An alias, such as `type Row = readonly number[]`, is the same as the type that it names, also if another file declares it. An alias with type parameters is rejected. An element can have an alias of `number`, `bigint`, `boolean` or `string`, such as `type Id = number`. Elements can also be [records](#read-an-array-of-records) or [values of any type](supported.md#arrays-of-any-values). String and boolean arrays support length, indexed reads, `for...of`, bounded quantifiers and predicate callbacks; mapped array results and mutable local arrays require numeric or bigint elements or records.

In [arrays.rts](https://github.com/bhouston/rattlescript/blob/main/examples/native/arrays.rts), `every`, `findIndex` and `map` take inline arrow callbacks over a readonly dense array. The checker models them exactly: `every` is true and `some` is false on an empty array, `findIndex` returns the least matching index or `-1`, `find` returns the element there or `undefined`, `findLastIndex` and `findLast` do the same for the greatest one, and `map` returns a fresh array of the same length whose element `i` is the callback applied to `xs[i]` and `i`.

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

- A callback is an arrow with one or two simple parameters and either an expression body or a block with scalar `const` locals, `if` statements and returns on every path. In TypeScript and JavaScript files it can also be the name of a `const` with such an arrow, [declared in the function](supported.md#functions-inside-functions). Its parameters and locals can shadow outer names. It can read captured bindings, other arrays and call specification functions inside contracts. It cannot call executable functions or library methods.
- Callback obligations are checked for every index. This is stricter than JavaScript, which stops `some`, `find` and `findIndex` at the first match, and `findLast` and `findLastIndex` at the last one.
- A [numeric type](numbers.md) on a parameter or the result, as in `bytes.map((x: uint8) => x + 1)`, `xs.map((x): uint8 => 1)` and `forall(0, n, (i: uint8) => ...)`, is an obligation. The proof has to show that every value fits, in code and in contracts, and also for elements after the one where `some`, `find` or `findIndex` stops. In a contract, an earlier clause can give the facts for it. Behind `&&` or `||`, only the cases that reach the callback count. In JavaScript, write `(/** @type {uint8} */ x) => ...`, or `@param` and `@returns` in a comment directly before the arrow. The contract of a package cannot have such a type, because nothing proves it there. An alias of a numeric type is rejected, and so is an object type with such a field unless it is the type that the array gives its elements.
- Bind a `map` result or an array-returning call directly to a `const`, or return it. Contracts and callers can use `result.length`, `result[i]`, quantifiers and callbacks on the result. A literal such as `[a, b]` is also an array value. The emitted JavaScript keeps the original call.
- `filter` returns the matching elements in their original order. Contracts can use that every kept element matches, that the result is no longer than the source, that it has the same length exactly when every element matches, and the order of kept elements. `xs.filter((x) => x > 0).length` counts the matches without a name for the result, and equals the same count in a contract. Other counting facts, such as the exact number of matches, need a loop or a fold invariant. Some false claims about filtered elements end as an inconclusive solver result instead of a counterexample.
- The result of `find` can be `undefined`. [Compare it or use `??`](supported.md#values-that-can-be-null-or-undefined) before you use the value. `xs.find((x) => x > 0) ?? 1` returns a match that is `0`, as in JavaScript. Class methods cannot use `find`.
- `find`, `findIndex`, `findLast`, `findLastIndex`, `indexOf`, `map` and `filter` cannot stand inside another callback or a quantifier. Array methods that this guide does not list, function references, a `thisArg` and the trailing `array` callback parameter are also rejected.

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
- `xs.join(separator)` works on an array of strings without `null` and `undefined`. It is exact for an array literal, for an array whose length is known to be at most 3, and for [the parts of a split with their own separator](strings.md#join-the-parts-of-a-split). For a longer array the checker knows that the result contains each element, how it starts and ends, and that the same elements and separator give the same text. Convert the elements of a `bigint[]` or `int[]` first, as in `xs.map((x) => String(x)).join(', ')`.
- `[...xs, x]`, `[x, ...xs]` and `[...a, ...b]` copy each array in order. A spread can also be a `map`, `filter` or `slice` of a named array, an array-returning call or a local array that still changes. Every part needs the same element type, so an `int` array does not spread into a `number` array. Strings and a local `Map` or `Set` cannot be spread. [`[...map]`](#read-a-map-parameter) works only on its own.
- JavaScript throws a `RangeError` for an array of more than 2<sup>32</sup> - 1 elements, so a proof can use that the code after a spread runs only if the array is not longer. An assertion [cannot call a function with such a proof](strings.md#the-longest-string).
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

Without an invariant the accumulator is unconstrained in the step, so a sum that has to be an `int`, as here, is reported as `Unsafe integer arithmetic` or `Conversion to int requires a safe integer`. Bounds on the elements alone are not enough. The only fact known about the result is that it equals the initial value for an empty array. Invariants are erased from emitted JavaScript. In TypeScript and JavaScript, write them in a [comment before the callback](jsdoc.md#loop-invariants-and-assertions) instead, as in `scores.reduce(/** @invariant 0 <= sum && sum <= 100 * i */ (sum, s, i) => sum + s, 0)`. A `reduce` inside a native contract cannot use a block body, so it has no invariants there. A caller sees a `reduce` in a callee's postcondition as an unconstrained value. State the facts it needs as separate guarantees.

## Specify an algorithm

A search can return a matching index and still skip the first match. The [first-match example](https://github.com/bhouston/rattlescript/blob/main/examples/native/first.rts) proves a stronger guarantee by describing the entire prefix before the result.

```text
// The prefix before the result contains no matches.
spec function allZero(items: readonly bigint[], end: int): boolean {
  return end <= items.length && forall(0, end, i => items[i] === 0n);
}

export function firstNonzero(items: readonly bigint[]): int
  ensures 0 <= result && result <= items.length;
  ensures allZero(items, result);
  ensures result === items.length || items[result] !== 0n;
  ensures (result < items.length) === exists(0, items.length, i => items[i] !== 0n);
{
  let index = 0;
  while (index < items.length && items[index] === 0n)
    invariant 0 <= index && index <= items.length;
    invariant allZero(items, index);
    decreases items.length - index;
  {
    ghost const before = index;
    index = index + 1;
    assert before < index;
  }
  return index;
}
```

- `forall(lo, hi, i => ...)` checks every integer in the half-open interval. `exists` requires at least one witness. On an empty interval, `forall` is true and `exists` is false. Even an existential predicate must be defined at every candidate index.
- A `spec function` names a pure expression. It must contain one return statement and be defined on all its inputs. Specifications can compose earlier specifications.
- A `ghost const` records a proof-only value. The compiler rejects references to it in executable conditions or results. Neither the snapshot nor the specification function appears in emitted code.
- Once a callee is proven, callers can rely on its declared postconditions. If those guarantees are too weak, strengthen the contract. The verifier still expands functions without postconditions.

### Reuse a proof in a native module

A private `lemma function` proves a property of its inputs. For example, [stride.rts](https://github.com/bhouston/rattlescript/blob/main/examples/native/stride.rts) checks that the last component of an interleaved attribute lies within a vertex stride.

```text
lemma function fits(stride: bigint, offset: bigint, width: bigint): void
  requires 0n <= offset && 0n < width && offset + width <= stride;
  ensures offset + width - 1n < stride;
{
  assert offset + width <= stride;
}
```

Write `fits(stride, offset, width);` as a standalone statement. The verifier checks the precondition at that point and makes the proven guarantee available on that path. RattleScript checks the lemma independently, even if nobody calls it. The compiler erases both the lemma and its calls.

Lemmas take scalar or read-only array parameters, return `void` and need at least one `ensures` clause. They can use local reasoning, specifications and other lemmas. Library effects, calls to executable functions and using a lemma as a value are unsupported.

A TypeScript or JavaScript file states a lemma as a [function with `@lemma`](jsdoc.md#state-and-use-a-lemma) and uses it in a comment before a statement.

### Share proofs between native modules

Mark a proof with `export spec function` or `export lemma function`. For example, save these declarations in `prefix.rts`.

```ts
export spec function zeroPrefix(a: readonly bigint[], end: int): boolean {
  return end <= a.length && forall(0, end, i => a[i] === 0n);
}

export lemma function extend(a: readonly bigint[], i: int): void
  requires 0 <= i && i < a.length;
  requires zeroPrefix(a, i) && a[i] === 0n;
  ensures zeroPrefix(a, i + 1);
{}
```

A neighboring module can import both names.

```ts
import { extend, zeroPrefix } from './prefix.rts';

export function advance(a: readonly bigint[], i: int): int
  requires 0 <= i && i < a.length;
  requires zeroPrefix(a, i) && a[i] === 0n;
  ensures zeroPrefix(a, result);
{
  extend(a, i);
  return i + 1;
}
```

Pass the caller to `check` or `build`. RattleScript follows relative `.rts` imports, checks each dependency once and emits only the requested modules and those whose [types they import](#share-types-between-native-modules). The imports, proof declarations and lemma calls disappear from JavaScript and declaration files. A verification session rechecks dependent callers after a proof changes.

Files can [repeat function names](tsconfig.md), and an import can rename a function. Cycles, default and namespace imports, re-exports and importing executable functions are unsupported.

### Share types between native modules

A module can import a record type, an interface or an alias from another `.rts` file.

```ts
import type { Point } from './point.rts';

export function next(p: Point): int
  requires p.x < 9;
  ensures result === p.x + 1;
{
  return p.x + 1;
}
```

`import { type Point }` and `import type { Point as P }` work too. The import disappears from the JavaScript and stays in the `.d.ts` file, where it reads `import type { Point } from './point.js'`. `rts build` therefore also writes `point.js` and `point.d.ts`, even if you name only the module that uses the type. All outputs go to the same folder, so two modules in one build need different names. The JSDoc comments contain the definition of the type, with names such as `int`.

A type cannot come from a `.ts` file. To give an imported type to the users of a module, declare an alias, as in `export type Position = Point`. A type that contains itself cannot be built.

### Prove mutually recursive calls

A group of mutually recursive functions or lemmas uses simultaneous induction. Give every member a nonnegative integer `decreases` expression. Each call within the group must establish the target preconditions and a strictly smaller measure than the caller had at entry. For example, `even(n)` and `odd(n)` on nonnegative bigints can both decrease `n` and call each other on `n - 1n` when `n > 0n`. Each member may use the smaller call's declared postconditions. The verifier publishes the group only after every proof succeeds. Editing one body invalidates the group and its transitive callers. This proof does not bound JavaScript stack use.

### Prove a lemma by induction

A lemma can call itself with an explicit integer measure. In [monotone.rts](https://github.com/bhouston/rattlescript/blob/main/examples/native/monotone.rts), the lemma proves that the product of two consecutive nonnegative integers grows with the starting value.

```text
lemma function monotone(i: bigint, j: bigint): void
  requires 0n <= i && i <= j;
  ensures i * (i + 1n) <= j * (j + 1n);
  decreases j;
{
  if (i < j) monotone(i, j - 1n);
}
```

When `i === j`, the two products are equal. On the other path the verifier checks the recursive precondition and proves that the new measure is nonnegative and strictly smaller. Only then can it use the guarantee for `j - 1n`. The induction adds no recursive calls to the emitted JavaScript.

### Infer bounds and progress for an integer scan

In a native module, TypeScript or JavaScript, a simple scan can omit both loop annotations.

```ts
let i = 0;
while (i < items.length && items[i] === 0n) {
  i = i + 1;
}
```

For an integer guard `i < limit`, RattleScript tries `0 <= i && i <= limit` as the invariant and `limit - i` as the decreasing measure. The limit can be an integer variable, literal or array length. The comparison can be any operand of a conjunction, as in `xs && i < xs.length`, because the loop body runs only when each operand holds. If several operands compare integers, the first one with a counter or a limit that the body changes gives the bounds. A disjunction needs explicit annotations.

The scan can start anywhere. Unless a declaration such as `let i = 0` directly shows a start of zero, the invariant also admits a start outside the bounds, and `start` in the evidence stands for the value of `i` before the loop. The invariant is then `(0 <= i || start < 0) && (i <= limit || i === start)`, which allows a loop that starts past the limit and runs no iteration. A scan from zero to a variable, which can be negative, gets `0 <= i && (i <= limit || i === 0)`. RattleScript also guesses `start <= i`, which proves that a search from a parameter returns nothing before it:

```ts
export function search(xs: readonly number[], v: number, from: int): int {
  requires(0 <= from && from <= xs.length);
  ensures((r: int) => r === -1 || (from <= r && r < xs.length));
  for (let i = from; i < xs.length; i++) {
    if (xs[i] === v) return i;
  }
  return -1;
}
```

A final update such as `i += 3` or `i = i + 3` (or `i++` for a step of one) lets a zero-based scan infer `i % 3 === 0` and `i - 2 <= limit` under `i < limit`. A scan with another start guesses `i % 3 === start % 3`. The guard `i + 2 < limit` strengthens the upper bound to `i <= limit`. Indexing all three coordinates requires that stronger guard or a separate fact such as `limit % 3 === 0`. Safe-integer remainder accepts a variable divisor when it can prove the divisor is nonzero. A return inside a loop must satisfy the function postconditions. Only paths continuing to the next iteration must preserve invariants and decrease the measure.

A guard `i >= 0` with a final `i--` also needs no annotations. The invariant is `-1 <= i || i === start` and the measure is `i`. The [guessed invariants](#infer-invariants-for-sums-counts-maxima-and-searches) include `i <= start`, bound counters by the distance `start - i` and describe the elements after `i`.

Other guards that compare an integer counter with a limit need no annotations either: `i > limit` and `i >= limit` for a counter that goes down, `i <= limit` for one that goes up, `i !== limit` for a step of one, and each of them with the limit on the left, as in `0n < i`. The body must change the counter in one place, outside any branch, by adding or subtracting an integer literal. The limit is an integer literal or a variable that the body does not assign. Counter and limit are both `bigint` or both safe integers such as `int`. For `while (i > 0n)` with `i = i - 1n`, the invariant is `0n <= i || i === start` and the measure is `i - 0n`. A larger step moves the bound, so `i -= 2n` gives `-1n <= i || i === start`. A guard `i !== limit` gets no way out for another start: `limit <= i` for a counter that goes down, which must hold before the loop, because a counter that starts past the limit never reaches it. RattleScript also guesses the bound without the start, here `0n <= i`, and `i <= start`.

Any other comparison of such a counter is enough too, if the body changes no other variable in it, or only by adding or subtracting an integer literal in one place. Examples are a limit of type `number`, `i < xs.length - 1`, `i < Math.min(n, 100)`, and `x < y` with `x++` and `y--`. The invariant is that the loop is at its start, or that the comparison held before the last step. For `i < n` and `i++` from zero, that is `start <= i && (i === start || i - 1 < n)`:

```js
/**
 * @param {number} n
 * @returns {number}
 * @requires n <= 1000000
 * @ensures result >= n || Number.isNaN(n)
 */
export function roundUp(n) {
  let i = 0;
  while (i < n) i++;
  return i;
}
```

This is the comparison that the loop makes, so it is exact for a limit that is NaN, infinite or a fraction. In a test with `&&`, each comparison of the counter gives such a guess, as in `i < n && i < 10`. The limit needs an upper bound, or a lower one for a counter that goes down. Without it, the loop may not end: from `2 ** 53`, `i++` does not change a `number`. The checker then reports `Unsafe integer arithmetic` at the step.

The verifier checks the inferred clauses on entry and across an arbitrary iteration. For example, incrementing by two can overshoot an odd length. Leaving `i` unchanged fails the progress check. Successful proof evidence includes the inferred clauses. When inference fails, the diagnostic points to the guard and requests an explicit annotation. An explicit measure overrides the inferred measure, and any explicit invariants replace the inferred bounds. The first-match example also verifies without its loop annotations, because the [guessed invariants](#infer-invariants-for-sums-counts-maxima-and-searches) include `allZero(items, index)`. Inferred clauses add no runtime checks.

### Update the counter in the condition

A `while` condition can start with `++i`, `--i`, `i++` or `i--` on a numeric `let` local or parameter. This search needs only its contract:

```js
/**
 * @param {readonly number[]} array
 * @param {number} value
 * @param {int} fromIndex
 * @returns {int}
 * @requires 0 <= fromIndex && fromIndex <= array.length
 * @ensures result === -1 || (fromIndex <= result && result < array.length && array[result] === value)
 */
export function strictIndexOf(array, value, fromIndex) {
  let index = fromIndex - 1;
  const length = array.length;
  while (++index < length) {
    if (array[index] === value) return index;
  }
  return -1;
}
```

`while (++i < n) body` is checked as `i = i + 1; while (i < n) { body; i = i + 1 }`. The update runs before each evaluation of the condition, including the last one, so `i` is `n` after the loop and `while (n--) {}` leaves `n` at `-1`. `continue` runs it and `break` does not. The rest of the condition reads the new value, as in `while (++i < xs.length && xs[i] > 0)`. Invariants and the measure describe the state after the update.

- `i++` and `i--` have the value before the update, which requires an integer or a `bigint` counter.
- `while (n--)` runs until `n` was zero, and `while (n-- && ok)` also stops when `ok` is false. Such a loop is accepted only for an integer that starts at zero or above, so a function that takes any `n` needs `@requires n >= 0`. Every other condition must be a boolean.
- Bounds and progress are inferred for `++i < limit`, `i++ < limit`, `--i >= 0`, `i-- > 0` and `i--`, alone or before `&&`. Other conditions need annotations.
- Elsewhere, only an [index](#update-a-counter-in-an-index) can have a `++` or `--` that is used as a value. The right side of `&&`, `||` or a comparison, the branches of `?:`, the condition of a `for` loop and contracts cannot. Update the variable in its own statement.

### Update a counter in an index

An index can update a numeric `let` local or parameter, as in `result[count++] = value`, `const last = xs[--i]` or `return xs[i++]`:

```js
/**
 * @param {readonly number[]} xs
 * @returns {readonly number[]}
 * @ensures result.length <= xs.length && forall(0, result.length, (k) => result[k] > 0)
 */
export function positives(xs) {
  let count = 0;
  /** @type {number[]} */
  const result = [];
  /**
   * @invariant count === result.length && count <= i && i <= xs.length
   * @invariant forall(0, count, (k) => result[k] > 0)
   * @decreases xs.length - i
   */
  for (let i = 0; i < xs.length; i++) {
    const value = xs[i];
    if (value > 0) result[count++] = value;
  }
  return result;
}
```

`xs[++i]` is checked as `i = i + 1` before the statement, and `xs[i++]` as `i = i + 1` after it. So the statement has to be an assignment, a declaration or a `return` that always evaluates the update and does not use the variable anywhere else. It cannot be in an argument of a call or in a `try` statement.

A store in a local array has to be inside the array. `result[count++] = value` and `result[result.length] = value` can also add an element at the end, so `count` can be the length, but no more than that.

### Infer invariants for sums, counts, maxima and searches

A loop without explicit invariants also gets a small set of guessed invariants. RattleScript keeps only the guesses it can prove inductive, so these loops verify with just the function contract:

```ts
export function allPositive(xs: readonly number[]): boolean {
  ensures((r: boolean) => r === forall(0, xs.length, (j) => xs[j] > 0));
  let ok = true;
  for (let i = 0; i < xs.length; i++) {
    if (!(xs[i] > 0)) {
      ok = false;
      break;
    }
  }
  return ok;
}
```

The guesses come from the loop index `i`, its limit, the locals the body assigns and the function contract:

- Each postcondition conjunct, and each `forall`, `exists`, `every` or `some` inside it, with the limit (such as `xs.length`) replaced by `i` and the result replaced by an assigned local or the index itself, when its type matches. A weakened `forall` or `exists` is also guessed negated. Here this yields `ok === forall(0, i, (j) => xs[j] > 0)`. The same rule covers a running maximum (`forall(0, i, (j) => xs[j] <= m)`), a find-first search and a `return false` inside the loop. A NaN element fails every comparison, so over binary64 data these postconditions can be false. Use `int` elements or account for NaN in the contract.
- `0 <= v`, `v === -1`, `v <= k * i` and `-(k * i) <= v` for each assigned integer `v`, where `k` is 1 or one of the first few integer constants in the contract. For `xs: readonly int[]` with `requires(forall(0, xs.length, (j) => 0 <= xs[j] && xs[j] <= 100))`, the guess `s <= 100 * i` proves that `s += xs[i]` cannot overflow.
- `v <= k * (start - i)` and `-(k * (start - i)) <= v` as well in a loop that counts down, such as `for (let i = xs.length - 1; i >= 0; i--)` or `while (i--)`. Here `start` is the value of `i` on entry to the loop, after the first update in a condition such as `i--`. For a counter `r` that starts at zero and grows by at most one per iteration, this proves `r <= xs.length` after the loop.
- For a loop that fills the array that the function returns, the postconditions about the array so far. `result.length === xs.length` gives `r.length === i`, and `forall(0, result.length, (k) => result[k] > 0)` gives the same fact about `r`.
- `count === r.length` for `r[count++] = e`. A loop with its own invariants gets this guess too.
- `r.length <= i` for `r.push(e)`, or `r.length <= k * i` with `k` pushed values.
- `v` and `!v` for each assigned boolean.
- The declared type of each assigned local or parameter that has a range or [lists its values](supported.md#literal-types), such as `uint8` or `'up' | 'down'`.
- The [bounds from the start of the scan](#infer-bounds-and-progress-for-an-integer-scan), such as `start <= i`.
- A linear relation between the counter and each other integer that the body changes in one place, outside any branch, by adding or subtracting an integer literal or a variable that the body does not assign. For `s = s + 3n` and `i = i - 1n` the guess is `-(s - s0) === 3n * (i - i0)`, where `s0` and `i0` are the values before the loop. For `r = r + a` it is `r - r0 === a * (i - i0)`. The counter must step by a literal.

This is the Houdini algorithm. The verifier assumes every remaining guess, checks each one on entry and across an iteration, and drops every guess that fails or is inconclusive. It repeats until a round drops nothing, then that final round checks every survivor exactly like an explicit invariant. A guess is never trusted unchecked, so a wrong guess costs time, not soundness. A loop gets at most 24 guesses, apart from at most four linear relations, and a function at most 8 rounds; over budget, all guesses are dropped. Inference is deterministic apart from the solver's limit on processor time.

With a linear relation, a loop that the contract describes only by its result verifies as it is:

```ts
export function triple(n: bigint): bigint {
  requires(n >= 0n);
  ensures((r: bigint) => r === 3n * n);
  let i = n;
  let s = 0n;
  while (i > 0n) {
    s = s + 3n;
    i = i - 1n;
  }
  return s;
}
```

The relation `-(s - 0n) === 3n * (i - n)` and the bound `0n <= i` give `s === 3n * n` when the loop ends with `i === 0n`. With `s = s + 2n` the relation still holds for the step of two, and the postcondition fails. Relations are guessed only for `bigint` and for safe integers such as `int`. A plain `number` gets none, because a sum of binary64 values is rounded. A local with two writes, a write in a branch or in an inner loop, or a step that changes, as in `s += i`, gets none either, so such a loop needs an explicit invariant.

The exact value of a sum of array elements needs a recursive specification, which RattleScript cannot guess. Use [`reduce` with an invariant](#fold-an-array-with-reduce) or write the loop invariant. Apart from `count === r.length`, these guesses are only made for loops that have no explicit `invariant`. When a proof still fails after inference dropped guesses, the diagnostic says that no inferred invariant proves it and names the loop to annotate.

### Loop with for and for...of

A counted `for` loop is checked as the `while` loop it abbreviates. `for (let i = a; test; update) body` means `let i = a; while (test) { body; update }`. The update runs after the body, also where a `continue` ends it and after any `finally` block. Use `i++`, `i--`, `i += c` or `i -= c` (or any assignment to a `let` local). Clauses go between `)` and the body exactly as for `while`, or as [`@invariant` and `@decreases`](jsdoc.md#loop-invariants-and-assertions) in a comment before the loop in TypeScript and JavaScript. `for (let i = 0; i < xs.length; i++)` infers its bounds and progress like the [integer scan](#infer-bounds-and-progress-for-an-integer-scan). A loop without an update fails the progress check.

`for (const x of xs)` visits each element of a readonly array parameter, a [local `Map` or `Set`](#visit-a-local-map-or-set), a [`Set` or `Map` parameter](#read-a-set-parameter) or a `const` array local (such as a `map` result) with a hidden index from `0` to `xs.length`. RattleScript always adds the index bounds and uses `xs.length` minus the index as the measure, so invariants only describe your own state. The element is bound after the invariants, so invariants cannot mention `x`. To refer to how many elements were already processed, destructure the index:

```text
for (const [i, x] of xs.entries())
  invariant 0 <= total && total <= 100 * i;
{
  total += x;
}
```

Here `i` is that hidden index. On entry to each iteration it equals the number of processed elements, and after the loop it equals `xs.length`. It cannot be assigned. Both forms assume the standard array iterator, like the dense array assumption. The array can also be [`Object.keys(o)`](#visit-the-keys-of-an-object). `for...of` over strings, array literals or other iterables, `for...in` and `for await` are rejected. Diagnostics point at the original loop. The compiler emits the loop unchanged.

### Build an array with push

A function can create a local array from a literal, fill it with `push` or `r[i] = e` and return it. In [build.rts](https://github.com/bhouston/rattlescript/blob/main/examples/native/build.rts), `range` states the length and contents built so far as loop invariants.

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

The checker treats the local as a fresh array with its own length. `push(a, b)` writes at the current length and grows it, and must not grow the array past 2^32 - 1 elements, so a loop without a bound on its iterations is reported. `r[i] = e` must write within the current length. In JavaScript, writing at or past the length grows the array or leaves holes. Like any other local, a loop forgets the array, so it needs invariants for the length and contents. RattleScript [guesses them from the postconditions](#infer-invariants-for-sums-counts-maxima-and-searches), so write those that it does not find. Pushing to the array that a `for...of` loop is visiting makes the measure fail.

- Initialize the local with an array literal. Annotate an empty literal, as in `const r: int[] = []`, unless the function returns it.
- The array cannot escape while it can still change. Read it with `.length`, indexing, array callbacks, `for...of` and specification or lemma calls, and return it. It can also be passed to a checked function that does not return an array, which reads its current state. Assigning it to another binding, passing it to a function that returns an array, reassigning it and using the result of `push` are rejected.
- Only `push` and `r[i] = e` change the array. Other methods such as `pop`, compound assignment to an element and spread arguments are rejected. Array parameters stay readonly because the caller could hold another reference.

### Return an array

A function can return `readonly number[]` or `number[]`. The type decides what code that is not checked can do with the result:

- With `readonly number[]`, the function can return any array, also a parameter. The result can also be [`null` or `undefined`](supported.md#arrays-and-objects-that-can-be-missing).
- With `number[]` or `Array<number>`, the caller can change the array, so each `return` needs a new one: an array literal, `[...xs]`, `map`, `filter`, `slice`, `split`, a local array that the function made, or a call of another checked function with such a result. To return a parameter, copy it, as in `[...xs]`, or `xs.slice()` for an array of objects.

```ts
/** @ensures result.length <= xs.length */
export function tail<T>(xs: readonly T[]): T[] {
  return xs.slice(1);
}
```

Only the array is new. Objects in it are the same objects as in the array that they come from. Checked code can only read the result of a call, so `const r = tail(xs); r.push(1)` is rejected. A function with `@trusted` and a function that a class method calls need `readonly number[]`.

### Use Map and Set

Read a `ReadonlyMap<K, V>` or `ReadonlySet<K>` parameter with `size`, `has` and `get`, or create an empty local with `new Map<K, V>()` or `new Set<K>()` and change it with `set`, `add`, `delete` and `clear`. Keys and values are `bigint`, `number`, `int`, `boolean` or `string`, not types with a range such as `uint8`. In [inventory.rts](https://github.com/bhouston/rattlescript/blob/main/examples/native/inventory.rts), `stock` requires the item to be present and `distinct` counts different values.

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

- `get` returns `undefined` for a missing key. [Compare it](supported.md#values-that-can-be-null-or-undefined), write `m.get(k) ?? fallback`, or write `m.get(k)!`, which obliges the key to be present (`Map key may be missing`). JavaScript code has no `!`, but a contract in a comment can use it. Class methods need `??` or `!`.
- Values can be `null` or `undefined`, but keys cannot.
- `for...of` and spreads read the entries of a [local](#visit-a-local-map-or-set), of a [`Set` parameter](#read-a-set-parameter) and of a [`Map` parameter](#read-a-map-parameter). `forEach` is rejected.
- A parameter of a method must be a `ReadonlyMap` or a `ReadonlySet`, because the caller may hold another reference. A local cannot be aliased, reassigned, created from an iterable or returned. It can be passed to a function with a readonly parameter, which reads its current state. `set`, `add`, `delete` and `clear` must be statements.
- Object keys are rejected because they compare by identity. Engine limits on the number of entries are outside the model.

#### Visit a local Map or Set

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

#### Read a Set parameter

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

#### Read a Map parameter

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

### Leave or skip an iteration with break and continue

An unlabeled `break` or `continue` applies to the innermost `while`, counted `for` or `for...of` loop. A `break` in a [`switch`](supported.md#switch) leaves only the `switch`.

```text
let found = -1;
for (let i = 0; i < xs.length; i++)
  invariant 0 <= i && i <= xs.length && found === -1;
{
  if (xs[i] === v) {
    found = i;
    break;
  }
}
```

A `break` leaves the loop with the state at the `break`. The invariants need not hold there, and the code after the loop cannot assume the loop test is false on that path. Here the postcondition can rely on `found === -1` only when the loop ran to completion.

A `continue` starts the next iteration, so like the end of the body it must preserve every invariant, including inferred bounds, and strictly decrease the measure. In a counted `for` loop the update runs first, and in `for...of` the hidden index advances first. A `continue` in a `while` loop that skips the increment fails the progress check. Failures on that path point at the `continue`.

Labeled statements and jumps out of callbacks are rejected.

### Give a scalar type an invariant

[byte.rts](https://github.com/bhouston/rattlescript/blob/main/examples/native/byte.rts) defines a byte as a number that satisfies a named predicate.

```text
/** @numeric int */
spec function isByte(value: number): boolean {
  return 0 <= value && value <= 255;
}

export type Byte = number where isByte;
```

RattleScript checks the predicate on arguments, return values, and writes to explicitly typed locals. This works for direct annotations such as `Byte`, also beside `null` or `undefined` as in `Byte | null`, in the file of the type and in files that import it. Any other use is an error, such as a second name in `type Small = Byte` or an array element. The generated declaration exposes `Byte` as a TypeScript alias for `number`. An external TypeScript caller still has to enforce the range.

### Verify a callback once for all valid implementations

In [callbacks.rts](https://github.com/bhouston/rattlescript/blob/main/examples/native/callbacks.rts), each call to `step` returns a `bigint` strictly greater than its argument. Two calls guarantee growth by at least two. Even with `--inline-calls`, the proof of `twice` cannot assume a fixed step size.

```text
function twice(step: IncreasingBigInt, n: bigint): bigint
  ensures result > n + 1n;
{
  return step(step(n));
}
```

Pass a named function such as `increment` or `addTen` as the first argument. RattleScript checks growth on every bigint input and points to the argument if that proof fails. An identity function fails with a counterexample. The callback body must be one return expression using the bigint parameter, bigint literals, parentheses, and `+`, `-` or `*`. Optional `ensures` clauses are allowed. Preconditions, captures, writes, calls, recursion and throws are unsupported.

The receiving function must be private, with one callback as its first parameter. Invoke it directly in executable code. The concrete callback must be declared in the same module. This keeps every argument site visible to the verifier. In TypeScript, use `import type { IncreasingBigInt } from '@rattlescript/core'`. The type alone checks only the function signature. Run RattleScript to check the contract.

### Pass a read-only context to a generic callback

[GrowingStep<T>](https://github.com/bhouston/rattlescript/blob/main/examples/native/growing-step.rts) adds a second argument to the callback. The same helper works with a bigint context and a fresh record containing one readonly bigint property.

```text
function twiceWith<T>(step: GrowingStep<T>, n: bigint, context: T): bigint
  ensures result > n + 1n;
{
  return step(step(n, context), context);
}

function advance(n: bigint, options: { readonly delta: bigint }): bigint {
  return n + options.delta * options.delta + 1n;
}
```

Call `twiceWith(advance, n, { delta: d })` with a bigint literal or binding for `d`. The verifier checks growth for **every** context. Removing `+ 1n` fails for zero even if all current calls supply positive values. The context is opaque to the generic helper, which can only forward it unchanged. A callback can read the context and has an empty write set. Captures, mutation, arbitrary objects, preconditions and effectful context expressions are rejected. In TypeScript, import `GrowingStep` as a type from `@rattlescript/core`.

### Use a helper's implementation in a proof

Suppose `next(n)` returns `n + 1n` but promises only `result > n`. By default, a caller can prove that the result increases, but cannot prove the exact increment. For a proof that depends on the implementation, pass `--inline-calls` to `check` or `build`, or set `{ inlineCalls: true }` in `verify` or `compile`. Emitted JavaScript is unchanged.

Inspired by [esverify](https://github.com/levjj/esverify#supported-features), this option expands one level of direct calls to verified functions with postconditions. Calls inside the expanded body use the usual rules. Functions with a `decreases` clause keep their summaries, and functions without postconditions are expanded as usual. Preconditions still apply. Expansion shares the caller's expression budget and can make verification more expensive.

### Validate callers of a native module

Use `rts build --checked-exports clamp.rts` or `compile(paths, { checkedExports: true })` when unchecked JavaScript calls a verified library. Each exported function validates its arguments and then evaluates its preconditions in order. For example, `clamp(1n, 3n, 0n)` throws a `TypeError` identifying the file, line, column and function. Default builds do not check contracts at runtime. Checked builds keep the same declaration files and need no runtime package.

Guards distinguish safe integers, binary64 numbers, already rounded binary32 numbers, booleans and bigints. [Record parameters](#pass-a-record) must have the fields that a checked function can read as own data properties. Readonly array guards inspect every index for an own data property of the expected type, and the fields of an element that is a record. They reject holes and accessors. The CLI lists each exported parameter requiring a full scan and the API returns those names in each output’s `arrayScans`. Every entry into an exported function pays that cost, including internal calls. A private helper inside a loop adds no further scan.

Checked exports support scalar expressions, short-circuit conditions, array reads and supported numeric intrinsics. External objects, calls to erased specifications (including parameter refinements), quantifiers and shadowing of `globalThis` at entry block a checked build. The guards assume ordinary stable arrays and standard built-ins. Proxies and changes after validation remain outside the guarantee. Postconditions of `.rts` modules stay static.

The option also adds checks to [TypeScript and JavaScript files](jsdoc.md#check-calls-at-run-time).
