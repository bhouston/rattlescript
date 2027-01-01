---
title: Values and types
sidebar_label: Values and types
---

# Values and types

| Feature                       | Status      | Notes                                                                                                                                                |
| ----------------------------- | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `number`                      | Supported   | Real JavaScript numbers, with fractions, NaN and infinities                                                                                          |
| `int` (safe integers)         | Supported   | A [type name](../numbers.md) for contracts                                                                                                           |
| `bigint`                      | Supported   | Exact. Division needs a divisor that is not zero. [Conversions](../numbers.md#bigint-shifts-and-conversions) work where they are exact.              |
| `boolean`                     | Supported   | `Boolean(x)` is true where `if (x)` is. With `<`, `<=`, `>` and `>=` between two booleans, `false` is 0 and `true` is 1.                             |
| `string`                      | Partial     | [Supported operations](../strings.md#supported-operations)                                                                                           |
| Regular expressions           | Partial     | A [subset of patterns](../strings.md#regular-expressions)                                                                                            |
| `null` and `undefined`        | Partial     | [Beside a scalar](#values-that-can-be-null-or-undefined), and for [arrays and objects](#arrays-and-objects-that-can-be-missing)                      |
| Optional parameters           | Partial     | Scalars, [defaults](functions.md#parameter-defaults) and [records](../vts/records.md#pass-a-record-that-can-be-missing)                              |
| Records                       | Partial     | [Object parameters](../vts/records.md#pass-a-record) and [instances of a class](../classes/instances-in-functions.md#read-an-instance-in-a-function) |
| Changing an object parameter  | Partial     | [Assign to fields](../vts/records.md#change-a-record) in a top-level function                                                                        |
| Unions of object types        | Partial     | [Parameters, elements and fields with a tag](../vts/records.md#pass-a-tagged-union) such as `kind`                                                   |
| Literal unions                | Partial     | [Literal types](#literal-types)                                                                                                                      |
| `string \| number`            | Partial     | [Unions of scalar types](#unions-of-scalar-types)                                                                                                    |
| `string \| readonly string[]` | Partial     | [A scalar or an array](#a-scalar-or-an-array) in a parameter or result                                                                               |
| `{ x: number } \| number`     | Partial     | [A scalar or an object](#a-scalar-or-an-object) in a parameter or result                                                                             |
| Functions as values           | Partial     | [Beside `undefined`, `null` or scalars](#a-function-as-a-value)                                                                                      |
| `object`                      | Partial     | [Compare it, test it and pass it on](#an-object-without-declared-fields)                                                                             |
| Properties of `window`        | Partial     | [Properties that the project declares](#properties-of-a-global-object)                                                                               |
| Generic functions             | Partial     | [Type parameters](generics.md)                                                                                                                       |
| `unknown` and `any`           | Partial     | [Test the value first](#values-of-any-type), as in `typeof x === 'number'`.                                                                          |
| Zod schemas                   | Partial     | [`parse`, `safeParse` and `z.infer`](../contracts.md#zod-schemas)                                                                                    |
| Effect 3 schemas              | Partial     | [`Schema.decodeUnknownSync` and `typeof S.Type`](../contracts.md#effect-schemas)                                                                     |
| Type assertions               | Partial     | Prove `x as number` or `<number>x` with `x: unknown`, or a cast to a [list of literals](#literal-types). On a literal, `as const`.                   |
| Enums                         | Unsupported | [On purpose](../unsupported.md#enums). Write a union of the values, such as `0 \| 1`.                                                                |

## Values that can be `null` or `undefined`

A parameter, result, local, record field, array element or `Map` value of a function can be a scalar or a missing value. `null` and `undefined` are different values, and `void` beside a scalar means `undefined`:

```ts
import type { int } from '@verifyscript/core';

/** @ensures result === null || result < 0 */
export function firstNegative(xs: readonly int[]): int | null {
  for (let i = 0; i < xs.length; i++) if (xs[i] < 0) return xs[i];
  return null;
}

/** @ensures result <= 0 */
export function negativeOrZero(xs: readonly int[]): int {
  return firstNegative(xs) ?? 0;
}
```

- **Tests.** Compare with `===`, `!==`, `==` or `!=`, or use `??`. `void 0` means `undefined`, and `void` before anything but a number is unsupported. After a comparison, an early return, a ternary, `&&` or `||`, use the value like any other scalar, in code and in contracts.
- **Optional chaining.** `s?.length`, `s?.trim().length` and other reads of a string that can be missing give `undefined` without one. `?.` also reads a [record that can be missing](../vts/records.md#pass-a-record-that-can-be-missing).
- **Optional parameters.** A caller can omit the argument, and a default also replaces the argument `undefined`. A function whose result type includes `undefined` can end without a `return`.
- **Locals.** Give a local that starts as `null` a type, as in `let best: int | null = null`. A local [without an initial value](statements.md#locals-without-an-initial-value) is `undefined` at first.
- **Searches.** `xs.find((x) => x > 0)` gives an element or `undefined`, and `m.get(k)` gives a value or `undefined`. If the elements or values can be `undefined` themselves, ask `findIndex` or `m.has(k)` whether there was a match. `xs.includes(null)` and `xs.indexOf(undefined)` tell the two missing values apart.
- **Contracts.** A contract is about the value that is really there, also where TypeScript has narrowed the type. `===`, `!==`, `??` and a condition take a missing value as JavaScript does. Any other use, such as `x >= 1`, also claims that `x` is there. If a loop assigns `let x: int | undefined = 1`, write `@invariant x >= 1` or `@invariant x !== undefined` to use `x` in the loop and after it.

**Limits.**

- Arithmetic needs a value: `x + 1` with `x: number | null` reports `Compare it with null or undefined first`. A [condition](statements.md#values-as-conditions) takes a missing value as false.
- `x!` is an obligation. If `x` can be missing, the check reports `x can be null` or `x can be undefined`. A contract in a comment of a `.js` file can use `!` too. A [type predicate](#type-predicates) such as `x is number` is proved.
- A predicate such as `x is 0 | 1` is an error. So is a cast such as `/** @type {0 | 1} */ (x)`. Test the value with `x === 0 || x === 1` instead.
- `f?.()`, `s.trim?.()` and `as` for these values are unsupported.
- For a function of a package, pass a value that is not `undefined`, because its declaration does not show whether the parameter has a default.
- VerifyScript rejects [a promise that can be `null`](async.md#promises-and-await).

### Missing elements and fields

An array element and a record field can be missing too:

```ts
import type { int } from '@verifyscript/core';

type Options = { readonly limit?: int; readonly fallback: int | null };

/** @ensures result === null || result === options.fallback || options.limit === undefined || result <= options.limit */
export function firstWithin(xs: readonly (int | null)[], options: Options): int | null {
  for (const x of xs) if (x !== null && (options.limit === undefined || x <= options.limit)) return x;
  return options.fallback;
}
```

- Write `(int | null)[]` or use a local or imported alias such as `type Maybe = int | null` and `Maybe[]`. The same works with `undefined`. A local array that starts with `null` needs a type too.
- `xs.filter((x) => x !== null)` gives an array without `null`. For a test with more conditions, write the type, as in `xs.filter((x): x is int => x !== null && x > 0)`. The check proves the claim, and otherwise reports `An element can be null where this filter keeps it`.
- For `xs: readonly (bigint | null | undefined)[]`, filtering out one missing value keeps the other. `xs.filter((x) => x !== undefined)` gives `(bigint | null)[]`, and `xs.filter((x) => x !== null)` gives `(bigint | undefined)[]`.
- An `int[]` can stand for a `readonly (int | null)[]`, as an argument, as a result and in a `const` with that type.
- A field that is absent and one that holds `undefined` are the same in a proof, with or without `exactOptionalPropertyTypes`, so handle both.

**Limits.**

- An array has no [holes](older-javascript.md#arrays-with-holes). The proof assumes that callers pass none, and [runtime checks](../jsdoc.md#check-calls-at-run-time) reject one.
- In `xs.reduce((n: int, x) => ..., 0)` give the first parameter a type. TypeScript would give it the type of the elements.
- An argument with another record type must declare the optional field. Otherwise the check reports `The type of the argument needs a field ... of a supported type`.
- A function of a package needs a value that is not `undefined` for an optional field too. To pass a record `o` by name, prove that the field is there, with a test such as `if (o.b === undefined) return 0n` or with `@requires o.b !== undefined`. Otherwise the check reports `o.b can be undefined`.

## Arrays and objects that can be missing

An array can be `null` or `undefined` as a parameter, a result or a local, and a `Map` or `Set` as a parameter, a result or a record field. An object can be missing as a parameter, a result, a `const`, a field and an element of an array:

```ts
interface Item {
  readonly id: bigint;
  readonly name?: string;
}

/** @ensures items != null || result === 0 */
export function present(items?: readonly (Item | null)[] | null): number {
  return items ? items.filter((item) => item !== null).length : 0;
}

/** @ensures result === null || result.id === id */
export function byId(items: readonly (Item | null)[], id: bigint): Item | null {
  return items.find((item) => item?.id === id) ?? null;
}

/** @ensures n > 0n ? result !== null && result.length === 1 : result === null */
export function single(n: bigint): bigint[] | null {
  return n > 0n ? [n] : null;
}

/** @ensures result === (ages?.get(name) ?? 0n) */
export function age(name: string, ages?: ReadonlyMap<string, bigint>): bigint {
  return ages?.get(name) ?? 0n;
}
```

- **Reads.** `items?.length`, `items?.some(...)`, `items?.[0]?.id`, `items?.find(...)`, `items ?? []` and `items && items.length` work as in JavaScript. So do `const kept = items?.filter(...)` and `items?.map(...) ?? []`, and `?.` on a `Map` or `Set`. The loop `for (const x of set ?? [])` skips every iteration when the set is missing. An empty array is a true condition.
- **Elements.** Read an element that can be missing as `items[i]?.id`, or after a test of `const item = items[i]`. Use `===`, `includes` or `indexOf` to compare elements by identity, and `some` to compare their fields.
- **Calls.** A call can pass the value on to a parameter that can be missing, or to any other one after a test. Use `items ?? null` to pass a missing scalar array as `null`. `null` works as the default of a parameter, as in `items: readonly bigint[] | null = null`, and a later parameter can default to `items?.length ?? 0`.
- **Locals.** Give a `const` for a new array or object a type, as in `const kept: readonly bigint[] | null = ok ? [1n] : null`. A `let` can hold such an object or a scalar array, and start as `null` or without a value, as in `let best: Item | null = null` and `let ids: readonly bigint[] | undefined`.
- **Results.** A result that is an object can be `null`, `undefined`, a parameter, an element of an array, a new object literal or a call that returns one, also in `found ?? { id: 0n }`. A contract can read its fields. Pass an optional object result directly to another function, or bind it to a `const` before reading its fields.
- **Fields.** [An array in a field](../vts/records.md#read-an-array-in-a-field) of an object parameter works in the same way, as in `{ items?: Item[] }`. A field of a [platform object](https://github.com/bhouston/verifyscript/blob/main/packages/core/contracts/README.md#add-a-local-pack), such as `element.parentElement`, can be null.
- **Methods.** A method can take an [object of a class](../classes.md) that can be missing. A standalone synchronous method can also take an optional array, `ReadonlyMap` or `ReadonlySet`.

**Limits.**

- Every read is proved to happen only where there is an array or an object. `items!.length` without a test reports `items can be null or undefined`.
- Checked code cannot change the object or the array, and a parameter cannot be assigned. Direct assignments to a `let` outside loops replace both the array and its presence flag.
- A contract can compare `result === item` when every return gives that same required, nonnullable parameter directly or gives `null` or `undefined`, as in `return found ? item : null`. Reassignment, a `finally` block, a new object and a choice between different parameters rule out this comparison.
- If the result type has no `null`, the result is an [element of an array](../vts/collections.md#read-an-array-of-records) or a new object, which a contract can compare with an element. A contract that reads [an array in the result](../vts/records.md#return-an-object-with-an-array) has rules of its own.

### Optional dictionaries

When the keys are known, list them in the parameter type. The optional read skips the lookup if the dictionary is missing. The fallback also handles a missing entry in a dictionary that was supplied.

```ts
/** @ensures implies(types === undefined, result === '') */
export const typeOf = (name: 'js' | 'ts', types?: Record<string, string>): string => types?.[name] ?? '';
```

An unrestricted `string` could name an inherited property. For example, `{}['toString']` is a function, so `?? ''` would leave that function in the result. For arbitrary keys, use a `ReadonlyMap` and `types?.get(name) ?? ''`.

## Literal types

A type that lists strings, numbers, bigints or booleans, such as `'up' | 'down'`, `0 | 1` or `true`, is a precondition of a parameter. A caller proves it, and the body can rely on it:

```ts
type Dir = 'up' | 'down';

/** @ensures result === 1 || result === -1 */
export function step(d: Dir): number {
  if (d === 'up') return 1;
  if (d === 'down') return -1;
  return 0;
}
```

- The same holds for an alias, a JSDoc type, `keyof typeof table`, the constraint of a type parameter, a field of a record parameter and the elements of an array parameter. `null` and `undefined` can join the union.
- A result with such a type, a declared local and each assignment to one are proved too. A caller can rely on the result.
- For a package function, a call proves the types of the parameters and assumes the type of the result.
- A cast such as `s as 'up' | 'down'` is proved where it runs: `s` must be one of the values there, for example because of a `@requires`.
- A [type predicate](#type-predicates) can list strings, as in `(value: string | undefined): value is 'start' | 'end'`.
- With [`--checked-exports`](../jsdoc.md#check-calls-at-run-time), an exported function tests the values.

**Limits.**

- `-0` has the type `0`, and `NaN` has no literal type.
- A cast to a literal type is unsupported in a contract or a callback, with `null` or `undefined` in the type or the value, and as a comment such as `/** @type {0 | 1} */ (x)`.
- The proof knows nothing about the keys and values of a `Map` or `Set` with a literal type. Test a value before you pass it on, as in `v === 0 || v === 1`.
- A type predicate cannot list numbers or bigints. On an overload or on a function inside another one, it cannot list strings either.
- Enums and template literal types such as `` `#${string}` `` are not included. Neither are the parameters of `spec` functions, which are defined for every value of `string` or `number`.

## Pass a tagged union

The `kind` field tells TypeScript and VerifyScript which fields are available. The postconditions describe what each variant returns.

```ts
type Payment = { kind: 'paid'; amount: bigint } | { kind: 'pending' };

/**
 * @ensures payment.kind !== 'paid' || result === payment.amount
 * @ensures payment.kind !== 'pending' || result === 0n
 */
export function received(payment: Payment): bigint {
  return payment.kind === 'paid' ? payment.amount : 0n;
}
```

## Unions of scalar types

A parameter, result, local or record field can have one of several scalar types, as in `string | number`. Literals, `null` and `undefined` can be part of the union:

```ts
type Gap = 'auto' | number;
interface Props {
  readonly gap?: string | number;
  readonly size: number;
}

/** @ensures typeof props.gap === 'number' || Object.is(result, props.size) */
export function gapOf(props: Props): number {
  return typeof props.gap === 'number' ? props.gap : props.size;
}

/** @ensures gap !== 'auto' || result === 0 */
export function pixels(gap: Gap): number {
  return gap === 'auto' ? 0 : gap;
}

/** @ensures typeof value !== 'string' || result === value + 'px' */
export function css(value: string | bigint): string {
  return `${value}px`;
}
```

- **Precondition.** The type is a precondition, like a [literal type](#literal-types). A result, a declared local, each assignment to one and an argument for a record field are proved too.
- **Uses.** `typeof`, `===`, `??`, conditions and text need no test, as for a value [of any type](#values-of-any-type). For arithmetic, `<`, properties and methods, test the type first. A test can also leave some of the types, as in ``if (typeof x === 'number') return 'n'; return `${x}`;`` with `x: string | number | null`. `x!` proves that `x` is neither `null` nor `undefined`.
- **Mixed operands.** `c ? 'auto' : 1`, `s || n`, `x ?? 'none'` and `m.get(k) ?? 'none'` can have operands of different types. The result is such a union. If TypeScript finds one type for the result of `||`, as in `(s && parseFloat(s)) || 0`, where only `''` could be a string, the check proves that type.
- **Same value.** `result === x` is false for `NaN`. Write `Object.is(result, x)` to say that a function returns the same value.
- **Loops.** For a local such as `let v: string | number = 0`, the verifier tries to prove that the type stays the same on every iteration. If it needs help, write an invariant such as `@invariant typeof v === 'number'`.
- **Symbol fields.** A required object parameter can have fields such as `{ readonly [kLimit]: number }` when each key is a constant declared earlier in the module with `const kLimit = Symbol("limit")`. Read a field as `context[kLimit]`. This assumes stable scalar data fields. Aliases, writes, checked calls and runtime export guards are unsupported for these parameters.
- **Keys.** `PropertyKey` means `string | number | symbol`. Test `typeof key === 'symbol'` before converting the other keys to text. A symbol compares by identity. A union such as `string | symbol` works too.
- **Dates.** [`Date`](dates.md) can be part of the union in a parameter of a top-level function.
- With [`--checked-exports`](../jsdoc.md#check-calls-at-run-time), an exported function tests the type of the value.

**Limits.**

- A default value works only if the union has no `undefined`, as in `gap: string | number = 4`. The parameters of package functions cannot be `undefined` either.
- A `spec` function is defined for every value, so test each type that it uses, as in `typeof x === 'number' && x > 0`.
- Unsupported members are objects other than `Date` and [an array](#a-scalar-or-an-array) or [an object](#a-scalar-or-an-object) in a parameter or result, a standalone `symbol` annotation, `unique symbol`, enums, template literal types, type parameters, [refinements](../vts/proofs.md#give-a-scalar-type-an-invariant) and names such as `int` and `uint8`.
- The elements of arrays, the keys and values of a `Map` or `Set` and the fields of a record result cannot have such a union.
- A function can read a class field with such a union. The methods of the class can use only a [union of booleans and string literals](../classes/fields.md#combine-booleans-with-listed-strings). A field with one, or with only `null` or `undefined`, cannot be read in an array of records.

### A scalar or an array

A parameter of a function can be a scalar or an array of scalars. Literals, `null` and `undefined` can be part of the union:

```ts
/**
 * @ensures typeof command === 'string' ? result === command : true
 * @ensures Array.isArray(command) && command.length > 0 ? result === command[0] : true
 */
export function first(command: string | readonly string[] | undefined): string {
  if (!command) return '';
  const cmd = Array.isArray(command) ? command[0] : command;
  return typeof cmd === 'string' ? cmd : '';
}
```

- **Tests.** Use `Array.isArray(x)`, `typeof x` or a comparison. Where TypeScript then finds an array, the parameter works like [any other array that a function only reads](arrays.md). The check proves that the value is the array, and reports `x can be a value that is not an array` otherwise.
- **Empty arrays.** An empty array is true as a condition, so its first read needs a [test for a missing element](arrays.md#element-reads) of its own.
- **Calls.** A checked function can pass a value of one scalar type, or a parameter of its own with the same array type.

**Limits.**

- **Results.** A synchronous function can return a string or an array of scalars, as in `return split ? text.split(',') : text`. The contract can check `Array.isArray(result) === split` and `split || result === text`. The elements of an array returned through this union are opaque.

- The union can have one array type. Its elements are strings, numbers, bigints or booleans, which `null` or `undefined` can join. Literal types and names such as `int` are unsupported as elements.
- After `Array.isArray`, TypeScript gives the elements of a `readonly` array the type `any`. Test an element, or test the parameter with `typeof x === 'string'` instead.
- The parameter cannot have a default or be assigned, and it cannot be in an async function or in a function that changes an object or an array parameter.
- A checked function cannot pass an array literal or another array for such a parameter. Locals, fields and parameters of methods cannot have such a type.

### A scalar or an object

A parameter or a result of a function can be a scalar or one plain object, also beside `null` and `undefined`:

```ts
/**
 * @ensures typeof range !== 'number' || result === (n >= range)
 * @ensures typeof range === 'number' || result === (n >= range.min)
 */
export function isAtLeast(n: number, range: { min: number } | number): boolean {
  const min = typeof range === 'number' ? range : range.min;
  return n >= min;
}

/** @ensures n !== 0 || result === false */
export function pointFor(n: number): { x: number } | false {
  return n === 0 ? false : { x: n };
}
```

- **A function or a record.** A required parameter can have a type such as `{ readonly context?: number } | (() => void)`. Test `typeof options === 'function'` and read the record in the other branch. The record needs scalar fields and must exclude primitive values. Calling the function is unsupported.
- **Functions.** TypeScript also accepts a function or a class that has the fields. So test for the scalars, as in `typeof range === 'number'`. After `typeof range !== 'object'` the value can still be a function, unless a precondition such as `@requires typeof range !== 'function'` excludes it.
- **Tests.** Use `typeof x`, a comparison or `if (x)`. Each read of a field needs a proof that there is an object, and reports `range.min can be read only if range is an object` otherwise.
- **Calls.** A checked function can pass a scalar, a record, a fresh literal or a parameter of its own with such a type.

**Limits.**

- The union has one object type, whose fields follow the rules for [records](../vts/records.md#pass-a-record). TypeScript must accept no scalar for it. For example, a string fits `{ length: number }`, which rules that type out. The record needs a required field except in an optional parameter such as `options?: boolean | { interactive?: boolean }`.
- The parameter cannot have a default or be assigned, and it cannot be in an async function or in a function that changes an object.
- Fields, elements of an array, parameters of methods, functions with `@trusted` and [runtime checks](../jsdoc.md#check-calls-at-run-time) do not support such a type.

### A function as a value

A parameter, result or local can be a function beside `undefined`, `null` or scalars. The function can test it with `typeof` or a comparison, pass it on and return it:

```ts
type Listener = (name: string) => void;

/** @ensures result === (own ?? fallback) */
export function pick(own: Listener | undefined, fallback: Listener | undefined): Listener | undefined {
  return own ?? fallback;
}
```

The proof knows that the value is a function, and whether two values are the same one. It knows nothing about a call. A result can also have the function type alone, as in `(): Listener`. A cast such as `x as Listener` proves nothing, so test a value of type `unknown` or `any` first.

**Limits.**

- The function cannot call such a value. A parameter that it calls needs a function type alone and [`@pure`](functions.md#function-parameters).
- A type with properties of its own, such as `{ (): void; count: number }`, and classes are unsupported.

### An object without declared fields

A parameter, result or local can have the type `object`, also beside `undefined`, `null` or scalars. In a comment this is `{object}`. The function can compare the value, test it with `typeof`, `||` or `??`, pass it on and return it:

```js
/**
 * @param {object} defaults
 * @param {object} [options]
 * @returns {object}
 * @ensures options === undefined ? result === defaults : result === options
 */
export function pick(defaults, options) {
  return options || defaults;
}
```

As in TypeScript, an `object` can be an array or a function, so `typeof options === 'object'` is not proved. It is never `null`.

A call can pass a new object or array, as in `pick(options, { limit: 10 })`, and the name of an array or of an object with declared fields. This also works for a parameter of the type `unknown` or `any`. Each member of the new object is checked.

**Limits.**

- Reading a field needs a type with that field, such as `{{ readonly limit: number }}`.
- The proof does not know that a new object differs from every other one, or that two uses of a name such as `defaults` pass the same object if its type declares fields. A parameter of the type `object` keeps its identity.
- A new object in a call cannot have a spread, a method, a getter, a computed name or a function in it.
- A class method, and a function that also takes an object of a class, cannot have a parameter of the type `object`. A `Map` cannot be passed for one.
- Functions of a package cannot take one, because they could change it.
- `Object` as a type, which also admits numbers and strings, is unsupported.

## Format a number or timestamp

In executable code, `new Intl.NumberFormat(locale).format(value)` and `new Intl.DateTimeFormat(locale).format(value)` take a string locale and a number. Each returns an unknown string if it succeeds. For example, an invalid locale can throw and reach a `catch` block. Options and stored formatters are unsupported.

## Properties of a global object

A top-level function can read and assign the properties of `window` that the project declares, and those of a variable that it only declares, as in `declare const page: { tag?: () => void }`. The proof covers a run without the global, so test `typeof window` first. In a contract, a property reads as it is when the function returns, and `old(window.tag)` is its value when the function was called:

```ts
export {};
declare global {
  interface Window {
    queue?: unknown[];
    tag?: () => void;
  }
}

function tag(): void {}

/**
 * @ensures typeof window === 'undefined' ? result === undefined : typeof result === 'function'
 * @ensures typeof window === 'undefined' || old(window.tag) === undefined || result === old(window.tag)
 */
export function getTag(): Window['tag'] | undefined {
  if (typeof window === 'undefined') return undefined;
  window.queue = window.queue || [];
  window.tag ??= tag;
  return window.tag;
}
```

- **Declared types.** The proof assumes that a property has its declared type when the function starts, or is `undefined`, also where the type leaves that out. Each assignment has to prove the type. A property of type `any` or `unknown` can have every value.
- **Assignments.** Write `window.x = v`, `||=`, `&&=` or `??=` as a statement of its own. The value can also be the name of a function of the file, or `[]`.

**Limits.**

- A property can hold a function, an array, a `string`, `number`, `bigint` or `boolean`, or a union of these with `null` and `undefined`. The elements of an array are unknown except for the [forwarded arguments](#forwarding-arguments) below.
- A property cannot have the name of another global, such as a function of a script.
- The function can use one global, only under its own name. `self.x`, `globalThis.x`, `window?.x`, `window['x']` and `const w = window` are unsupported.
- Other code could change the properties, so the function cannot call other functions, convert an object to a string or number, or be `async`. Checked functions cannot call it.
- Its parameters and result are scalars, functions or values of any type. An object parameter could be the global itself.
- The proof assumes that each property is an ordinary one, without a getter or setter, and that the global is not frozen.
- `--checked-exports` rejects these functions.

### Forwarding arguments

For a property declared as `unknown[]` or `any[]`, a parameterless top-level function declaration in a module can forward its native arguments object:

```ts
/**
 * @ensures window.queue === old(window.queue)
 * @ensures window.queue.length === old(window.queue.length) + 1
 * @ensures window.queue[old(window.queue.length)] === arguments
 */
function forward() {
  window.queue.push(arguments);
}
```

This must be the whole body. The proof assumes an ordinary writable array with the native `push`, recorded as `nativeQueuePush` in the assumptions. It does not cover a queue whose owner overrides `push` to dispatch events. The function throws if the global or queue is missing or if the array already has the maximum length. On normal return, the appended object preserves the actual argument count and order. For an `any[]` queue, a postcondition can compare its `length` and numeric literal positions with those of `arguments`. Use `Object.is` for a value that could be `NaN`.

## Values of any type

A parameter, result or local of a function can have the type `unknown` or `any`. Its proof holds for every value that JavaScript code can pass, including `NaN`, symbols, functions and objects:

```ts
/** @ensures result === (typeof value === 'number') */
export function isNumber(value: unknown): value is number {
  return typeof value === 'number';
}

/** @ensures implies(value === null, !result) */
export function isDate(value: unknown): value is Date {
  return value instanceof Date;
}

/** @ensures result >= 0 */
export function toCount(value: any): number {
  if (isNumber(value) && value >= 0) return value;
  return typeof value === 'string' ? value.length : 0;
}
```

- **`typeof`.** Compare `typeof x` with one of its results, as in `typeof x !== 'object'`, or with another one, as in `typeof x === typeof y`. For `null` the answer is `'object'`. For a scalar or a value of type `unknown` or `any` it is also a text that code can return, pass on or use in a template, as in `` `type ${typeof x}` ``. `typeof Blob === 'undefined'` asks whether a global exists, and the proof covers both answers.
- **A dynamic constructor.** A synchronous function with one `any` parameter and result type `unknown` can consist of `return new value.constructor(0);`. Use numeric literal arguments and postconditions on the result alone. The constructor can throw or run arbitrary code. If it returns normally, the result is an object, possibly a function. Other checked functions cannot call this wrapper.
- **Fields of a global.** After `typeof navigator !== 'undefined'`, code can read `navigator.hardwareConcurrency` and the other fields of `navigator`, `screen`, `location`, `history`, `performance` and `document` that are numbers, strings or booleans, also in an object that is always there, as in `document.children.length`. The [DOM contracts](../contracts.md) give the range of many of them, and of the others only the type is known. Each read can give another value, so read a field into a `const` to use it twice. A contract cannot read one.
- **Narrowing.** After a test, the value has the type that TypeScript gives it. The check proves this where the value is used, and reports `x can be something other than number` otherwise. A caller can rely on a [type predicate](#type-predicates) such as `isNumber`, because the check proves it. `x as number` and `/** @type {number} */ (x)` are checked in the same way.
- **Equality.** TypeScript keeps the type `any` after `===` with a number, string, bigint or boolean. The check gives `x` the type of that value where the test holds, as in `x === 0 ? x : 1`, and `x` keeps its sign of zero. This works in an `if`, in `? :` and after `&&`, unless the branch assigns `x`.
- **Comparisons.** Compare with `===`, `!==`, `Object.is`, `== null` or `??`. `Number.isNaN`, `isInteger`, `isFinite` and `isSafeInteger` are `false` for a value that is not a number.
- **Conditions.** `if (x)`, `!x`, `Boolean(x)`, `x && y` and `x || y` work without a test. An object, a function and a symbol are true.
- **Conversions.** `Number(x)`, `+x`, `String(x)`, `` `${x}` `` and `x + 'a'` [convert](#conversions-of-a-value-of-any-type) the value.
- **Classes.** `Array.isArray(x)` and `x instanceof Date` work for the classes that the platform declares. The proof knows only that the value is then an object or, for `instanceof`, a function, and that the same question gets the same answer. It does not know that a `Date` is not a `Map`.
- **Errors.** After `x instanceof Error`, `x.message` is an unknown string, which stays the same for one object. The proof assumes that nothing gives the object another kind of message. A top-level function can return a new standard error, as in `return new RangeError(text)` with the result type `Error` or `Error | null`. A contract can then use `result.message === text`. A parameter cannot have the type `Error`, because TypeScript also accepts a plain object with a name and a message there. Declare it as `unknown`.
- **`x.length`** works if `x` is neither `null` nor `undefined`. The result is a value of any type again, because an object such as `{ length: -5 }` can have any value there. For a string it is the length, and for a number, a bigint, a boolean and a symbol it is `undefined`. After a test such as `Number.isSafeInteger(x.length)`, write `x.length as number` in a contract, or keep the length in a `const` and test that.
- **Arrays.** After `Array.isArray(x)`, `x.length` is a whole number from 0 to 2<sup>32</sup> - 1, and `x[i]` is a value of any type again, as in `Array.isArray(x) && Array.isArray(x[0])`. The proof knows nothing about `x[i]`, also not that it is `undefined` past the end, except that the same array and index give the same value. Give an element a name to test it further, as in `const row = x[0]`. A class method cannot read such an element.
- **Fields.** A field of an object parameter can have the type `unknown` or `any` too, as in `typeof options.limit === 'number' ? options.limit : 10`. The same rules hold for its value.
- **A local for `typeof x`,** as in `const type = typeof x`, has the answer for the value that `x` had there, also if `x` changes later. A comparison such as `type === 'object'` does not narrow `x`, so write `typeof x === 'number' && x > 0` where you use the value.

**Limits.**

- Every other use needs a test first. Arithmetic, `==` with other values, properties and calls report `... is unsupported on a value of type unknown or any`. Passing the value as a `number` reports `Expected float64, got a value that can have another type`.
- Fields of an object with an unknown type, and objects as a result other than a [`Date`](dates.md), an `Error`, a [match](../strings.md#search-and-match) or an [`object`](#an-object-without-declared-fields), are unsupported. So are `unknown` and `any` in the objects of an array, in a new object, in an object that the function changes, in `Map`, `Set` and the members of a checked class, in functions of packages, and with a default value. Use a scalar type there, such as `number | null`.
- `instanceof` with a class of your own and `x?.length` are unsupported.
- A local that keeps `typeof x` cannot be assigned again or be declared in an array callback, unless it has a type, as in `let type: string = typeof x`.
- VerifyScript does not accept a value of type `any` for a type such as `0 | 1` where the solver does not prove that type, as in the field of an object for a package function, also where it knows that the value is a number. A cast in a comment to a type such as `0 | 1` or `'up' | 'down'` needs a value that TypeScript already knows to be one of them. Write [`x as 0 | 1`](#literal-types), or declare the value as `unknown` and test it, as in `if (x === 0 || x === 1)`.
- A wrong type predicate can make TypeScript give a value the type `never`. Such a value is accepted in calculations, conditions and the message of a `throw`, and where only a type such as `number`, `string` or `boolean` is wanted. Elsewhere it is an error. After a test of every case, end with a `throw`.
- The proof assumes that no code changes prototypes or `Symbol.hasInstance` of the platform classes. It leaves out two rare values: `document.all`, whose `typeof` is `'undefined'`, and a `Proxy` that is revoked, so that `Array.isArray` and `instanceof` throw, or that gives an array another length.

### Type predicates

TypeScript narrows the argument of a function with a type predicate in both branches: after `if (isNumber(x))`, `x` is a number, and in the `else` branch it is not. For a checked top-level function, VerifyScript proves both branches even without an `@ensures`.

```ts
/** @ensures true */
export function isNumber(x: number | string): x is number {
  return typeof x === 'number';
}

/** @ensures true */
export function assertText(x: unknown): asserts x is string {
  if (typeof x !== 'string') throw new Error('Expected a string');
}
```

- The result has to be `true` for exactly the values of the type. `typeof x === 'number' && x > 0` does not prove `x is number`, because the result is `false` for -1, and TypeScript then takes `x` for something other than a number. Return a `boolean` from such a function. Otherwise the check reports `Return type invariant failed: x is number`.
- A filter can satisfy its `@ensures` and still fail the predicate. A check that excludes `NaN` rejects a number. A check that accepts `Object(Symbol())` accepts an object as well as primitive symbols. When callers need those runtime checks, keep the precise condition in `@ensures` and return `boolean`.
- After `asserts x is T`, `x` has to be a `T`. For a scalar parameter, `asserts x` requires a truthy value on return. The function can throw for other values too.
- The type can consist of `number`, `string`, `boolean`, `bigint`, `symbol`, `null`, `undefined`, `object`, `{}`, `Function`, literal strings and booleans, `any[]`, and classes of the platform such as `Date`, `Uint8Array` and `Map<any, any>`, for which `instanceof` decides.
- A predicate can narrow required fields of a record to readonly properties declared as `number`, `string`, `boolean` or `bigint`. For example, `size.width !== undefined` proves `size is { readonly width: number }` when the input field has type `number | undefined`.
- It can also be any part of the type of the parameter that a test for the other parts tells apart, as in `x is T` for `x: T | null` and `x is Point` for `x: Point | number`.

**Limits.**

- A guard must distinguish all values of its target type in both branches. For example, an `instanceof Map` check can miss a user-defined implementation of `ReadonlyMap`. The checker refuses guards for `ReadonlyMap`, `ReadonlySet` and string-indexed records when it cannot establish the negative branch.
- For a value of type `unknown` or `any`, a predicate like `x is Point`, `x is string[]` or `x is Map<string, number>` requires facts about fields or elements that the checker cannot prove. It reports the predicate as unsupported.
- With any other type, such as `x is 0 | 1`, or `x is int` where the parameter is not an `int`, the check reports `The checker cannot prove that the value has this type`. Return a `boolean` there.
- The parameter cannot have a default. A class method cannot have a type predicate and a contract. Use a scalar parameter for `asserts x`.
- For a field write after a guard, the checker looks at the type before narrowing. It recognizes direct primitive checks such as `typeof x === "number"` and checks the input to callbacks such as `filter` and `find`. It can miss a write through an alias it cannot trace. If a safe store is refused, test the value directly before storing it.
- A predicate of a function inside another function is not proved. The check proves the narrowed type where the value is used.
- TypeScript infers a predicate from a body such as `x !== null`. The check takes such a predicate as it is.

### Arrays of any values

An array can have the type `unknown[]` or `any[]`, as a parameter, a result or a local of a function. Each element is then a value of any type:

```ts
/** @ensures result === xs.some((y) => y === x) */
export function has(xs: readonly unknown[], x: unknown): boolean {
  return xs.indexOf(x) !== -1;
}

/** @ensures result.every((x) => typeof x === 'number') */
export function numbers(xs: readonly unknown[]): unknown[] {
  return xs.filter((x) => typeof x === 'number');
}
```

- `xs[i]`, `length`, `for...of`, `includes`, `indexOf`, `slice`, spread, `push` on a local array and callbacks work as for other elements. As in JavaScript, `includes` finds `NaN` and `indexOf` does not.
- An array with elements of any other scalar type, or of a type parameter, can be passed where the parameter is `readonly unknown[]`, and can be the value of a `const` with this type. An array of any values can be passed to a function with a parameter `readonly T[]`.
- In a `.js` file, the types `{Array}`, `{any[]}` and `{Array<*>}` in a comment mean the same. Add `readonly`, as in `{readonly any[]}`, for a parameter that the function returns or gives another name.

**Limits.**

- An array of any values cannot be passed as a `number[]`, although TypeScript accepts that for `any[]`. The check reports `Expected the name of a float64[] array`.
- For an array of a type parameter `T` that is passed as `readonly unknown[]`, the proof no longer knows that two different values of `T` are different.
- The proof knows nothing about the fields of an element, also after a cast. An element can be the array itself.
- A [function of a package](../contracts.md#contracts-of-packages) can take a `readonly unknown[]`, but not return an array of any values.
- An array of arrays of any values, as in `unknown[][]`, and an array of any values in an element of an array, a class or a function that [changes an object](../vts/records.md#change-a-record), are unsupported. It can be [in a field of an object parameter](../vts/records.md#read-an-array-in-a-field), and an argument then needs a field with elements of the same type.

### Conversions of a value of any type

`Number(x)`, `+x`, `String(x)`, a template and `x + ''` convert a value of any type, and the proof knows the result for the values in the table:

```ts
/** @ensures implies(typeof value === 'number', Object.is(result, value))
 * @ensures implies(value === null, result === 0) */
export function toNumber(value: unknown): number {
  return Number(value);
}
```

| Value                   | `Number(x)`, `+x` | `String(x)`, `` `${x}` ``, `x + ''`                  |
| ----------------------- | ----------------- | ---------------------------------------------------- |
| A number                | The same number   | Its [text](../strings.md#convert-numbers-to-strings) |
| A string                | Any number        | The same string                                      |
| A `bigint`              | Any number        | Its digits                                           |
| `true`, `false`, `null` | 1, 0 and 0        | `'true'`, `'false'` and `'null'`                     |
| `undefined`             | `NaN`             | `'undefined'`                                        |
| An object or a function | Any number        | Any string                                           |

**Limits.**

- An object runs its own code in a conversion, such as its `valueOf`. Two conversions of one object can give different results, and a conversion can throw, as it does for most symbols. So the function counts as one that can throw.
- That code can change arrays, objects and variables of a module. Where the function uses one of them, reads `x.length` or asks `x instanceof Date`, or a function that it calls does, the value must not be an object. Otherwise the check reports `x can be an object, whose own code runs in this conversion`. Test the value first, as in `typeof x !== 'object' && typeof x !== 'function'`, or write the test as a `@requires`. The same holds for an argument of a function that converts it, and for a value that is not a parameter.
- In contracts and array callbacks, the value must be one whose result the table gives.
