---
title: Values and types
sidebar_label: Values and types
---

# Values and types

This page covers the values around the scalar types `number`, `bigint`, `boolean` and `string`: `null` and `undefined`, literal types, unions, `object`, `unknown` and `any`. The [feature index](../supported.md#values-and-types) lists every type, and [numbers](../numbers.md) and [strings](../strings.md) have pages of their own.

Most sections end with a list of limits. Read it when a check rejects your code.

## Values that can be `null` or `undefined`

A parameter, result, local, record field, array element or `Map` value can be a scalar or a missing value, as in `int | null`. `null` and `undefined` are different values.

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

- **Tests.** Compare with `===`, `!==`, `==` or `!=`, or use `??`. After a comparison, an early return, a ternary, `&&` or `||`, use the value like any other scalar, in code and in contracts.
- **Optional chaining.** `s?.length` and `s?.trim().length` give `undefined` for a missing string.
- **Optional parameters.** A caller can omit the argument, and a default also replaces the argument `undefined`.
- **Locals.** Give a local that starts as `null` a type, as in `let best: int | null = null`.
- **Searches.** `xs.find((x) => x > 0)` gives an element or `undefined`, and `m.get(k)` gives a value or `undefined`. If the elements or values can be `undefined` themselves, ask `findIndex` or `m.has(k)` whether there was a match.
- **Contracts.** A contract is about the value that is really there. `===`, `!==`, `??` and a condition take a missing value as JavaScript does. Any other use, such as `x >= 1`, also claims that `x` is there.

**Limits.**

- Arithmetic needs a value: `x + 1` with `x: number | null` reports `Compare it with null or undefined first`. A [condition](statements.md#values-as-conditions) takes a missing value as false.
- `x!` is an obligation. If `x` can be missing, the check reports `x can be null` or `x can be undefined`.
- `f?.()`, `s.trim?.()` and `as` for these values are unsupported.
- For a function of a package, pass a value that is not `undefined`, because its declaration does not show whether the parameter has a default.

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

- `xs.filter((x) => x !== null)` gives an array without `null`. For a test with more conditions, write the type, as in `xs.filter((x): x is int => x !== null && x > 0)`. The check proves the claim, and otherwise reports `An element can be null where this filter keeps it`.
- An `int[]` can stand for a `readonly (int | null)[]`.
- A field that is absent and one that holds `undefined` are the same in a proof, with or without `exactOptionalPropertyTypes`, so handle both.

**Limits.**

- An array has no [holes](older-javascript.md#arrays-with-holes). The proof assumes that callers pass none, and [runtime checks](../jsdoc.md#check-calls-at-run-time) reject one.
- In `xs.reduce((n: int, x) => ..., 0)` give the first parameter a type. TypeScript would give it the type of the elements.
- A function of a package needs a value that is not `undefined` for an optional field too. Prove that the field is there, with a test or with `@requires o.b !== undefined`. Otherwise the check reports `o.b can be undefined`.

## Arrays and objects that can be missing

An array or an object can be `null` or `undefined` as a parameter, a result or a local, and an object also as a field or an array element. A `Map` or `Set` can be missing as a parameter, a result or a record field.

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

- **Reads.** `items?.length`, `items?.some(...)`, `items?.[0]?.id`, `items ?? []` and `items && items.length` work as in JavaScript, and so does `?.` on a `Map` or `Set`. An empty array is a true condition.
- **Elements.** Read an element that can be missing as `items[i]?.id`, or after a test of `const item = items[i]`.
- **Calls.** A call can pass the value on to a parameter that can be missing, or to any other one after a test.
- **Locals.** Give a `const` for a new array or object a type, as in `const kept: readonly bigint[] | null = ok ? [1n] : null`.
- **Results.** A result that is an object can be `null`, `undefined`, a parameter, an element of an array, a new object literal or a call that returns one. A contract can read its fields.

**Limits.**

- Every read is proved to happen only where there is an array or an object. `items!.length` without a test reports `items can be null or undefined`.
- Checked code cannot change the object or the array, and a parameter cannot be assigned.
- A contract can compare `result === item` only when every return gives that same required parameter, `null` or `undefined`, as in `return found ? item : null`.

### Optional dictionaries

When the keys are known, list them in the parameter type:

```ts
/** @ensures implies(types === undefined, result === '') */
export const typeOf = (name: 'js' | 'ts', types?: Record<string, string>): string => types?.[name] ?? '';
```

A key of type `string` could name an inherited property: `{}['toString']` is a function, so `?? ''` would leave that function in the result. For arbitrary keys, use a `ReadonlyMap` and `types?.get(name) ?? ''`, or check the value before returning it.

```ts
/** @ensures implies(types === undefined, result === '') */
export function typeOf(name: string, types?: Record<string, string>): string {
  const value: unknown = types?.[name];
  return typeof value === 'string' ? value : '';
}
```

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

- The same holds for an alias, a JSDoc type, `keyof typeof table`, a field of a record parameter and the elements of an array parameter. `null` and `undefined` can join the union.
- A result with such a type, a declared local and each assignment to one are proved too. A caller can rely on the result.
- A cast such as `s as 'up' | 'down'` is proved where it runs: `s` must be one of the values there, for example because of a `@requires`.
- For a package function, a call proves the types of the parameters and assumes the type of the result.

**Limits.**

- `-0` has the type `0`, and `NaN` has no literal type.
- A cast to a literal type is unsupported in a contract or a callback, and as a comment such as `/** @type {0 | 1} */ (x)`. Test the value with `x === 0 || x === 1` instead.
- The proof knows nothing about the keys and values of a `Map` or `Set` with a literal type. Test a value before you pass it on.
- Enums and template literal types such as `` `#${string}` `` are not included.

## Pass a tagged union

A field such as `kind` tells TypeScript and VerifyScript which fields are available. [Records](../vts/records.md#pass-a-tagged-union) has the rules.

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

- **Precondition.** The type is a precondition, like a [literal type](#literal-types). A result, a declared local and each assignment to one are proved too.
- **Uses.** `typeof`, `===`, `??`, conditions and text need no test. For arithmetic, `<`, properties and methods, test the type first.
- **Same value.** `result === x` is false for `NaN`. Write `Object.is(result, x)` to say that a function returns the same value.
- **Loops.** For a local such as `let v: string | number = 0`, the verifier tries to prove that the type stays the same on every iteration. If it needs help, write an invariant such as `@invariant typeof v === 'number'`.
- **Keys.** `PropertyKey` means `string | number | symbol`. Test `typeof key === 'symbol'` before converting the other keys to text.

**Limits.**

- A default value works only if the union has no `undefined`, as in `gap: string | number = 4`.
- Unsupported members of the union are enums, template literal types, type parameters, names such as `int` and `uint8`, and objects other than [`Date`](dates.md), [an array](#a-scalar-or-an-array) or [an object](#a-scalar-or-an-object) in a parameter or result.
- The elements of arrays, the keys and values of a `Map` or `Set` and the fields of a record result cannot have such a union.
- The methods of a class can use only a [union of booleans and string literals](../classes/fields.md#combine-booleans-with-listed-strings) in a field.

### A scalar or an array

A parameter of a function can be a scalar or an array of scalars:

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

Test the value with `Array.isArray(x)`, `typeof x` or a comparison. Where TypeScript then finds an array, the parameter works like [any other array that a function only reads](arrays.md). Otherwise the check reports `x can be a value that is not an array`.

A function can also return such a union, as in `return split ? text.split(',') : text`. The contract can check `Array.isArray(result) === split`, but knows nothing about the elements.

**Limits.**

- The union can have one array type, with elements that are strings, numbers, bigints or booleans.
- After `Array.isArray`, TypeScript gives the elements of a `readonly` array the type `any`. Test an element, or test the parameter with `typeof x === 'string'` instead.
- The parameter cannot have a default or be assigned, and it cannot be in an async function or in a function that changes an object or an array parameter.
- A checked function cannot pass an array literal for such a parameter. Locals, fields and parameters of methods cannot have such a type.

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

Test the value with `typeof x`, a comparison or `if (x)`. Each read of a field needs a proof that there is an object, and reports `range.min can be read only if range is an object` otherwise.

TypeScript also accepts a function or a class that has the fields. So test for the scalars, as in `typeof range === 'number'`: after `typeof range !== 'object'` the value can still be a function.

**Limits.**

- The union has one object type, whose fields follow the rules for [records](../vts/records.md#pass-a-record). TypeScript must accept no scalar for it: a string fits `{ length: number }`, which rules that type out.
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

The proof knows that the value is a function, and whether two values are the same one. It knows nothing about a call, and the function cannot call such a value. A parameter that it calls needs a function type alone and [`@pure`](functions.md#function-parameters).

A cast such as `x as Listener` proves nothing, so test a value of type `unknown` or `any` first.

### An object without declared fields

A parameter, result or local can have the type `object`, or `{object}` in a comment. The function can compare the value, test it, pass it on and return it:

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

**Limits.**

- Reading a field needs a type with that field, such as `{{ readonly limit: number }}`.
- A class method, and a function that also takes an object of a class, cannot have a parameter of the type `object`.
- Functions of a package cannot take one, because they could change it.
- `Object` as a type, which also admits numbers and strings, is unsupported.

## Format a number or timestamp

In executable code, `new Intl.NumberFormat(locale).format(value)` and `new Intl.DateTimeFormat(locale).format(value)` take a string locale and a number. Each returns an unknown string if it succeeds. For example, an invalid locale can throw and reach a `catch` block. Options and stored formatters are unsupported.

## Properties of a global object

A top-level function can read and assign the properties of `window` that the project declares. The proof covers a run without the global, so test `typeof window` first. In a contract, a property reads as it is when the function returns, and `old(window.tag)` is its value when the function was called:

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

The proof [assumes](../verification.md#what-you-still-have-to-trust) that each property is an ordinary one without a getter or setter, and that it has its declared type or is `undefined` when the function starts. Each assignment has to prove the type.

**Limits.**

- A property can hold a function, an array, a `string`, `number`, `bigint` or `boolean`, or a union of these with `null` and `undefined`.
- Write `window.x = v`, `||=`, `&&=` or `??=` as a statement of its own. `self.x`, `globalThis.x`, `window?.x`, `window['x']` and `const w = window` are unsupported.
- Other code could change the properties, so the function cannot call other functions or be `async`, and checked functions cannot call it.
- Its parameters and result are scalars, functions or values of any type.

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

This must be the whole body. The proof assumes an ordinary writable array with the native `push`, recorded as `nativeQueuePush` in the assumptions. It does not cover a queue whose owner overrides `push`.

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

- **Narrowing.** After a test such as `typeof x === 'number'`, the value has the type that TypeScript gives it. The check proves this where the value is used, and reports `x can be something other than number` otherwise. `x as number` is checked in the same way.
- **Comparisons.** Compare with `===`, `!==`, `Object.is`, `== null` or `??`. `Number.isNaN`, `isInteger`, `isFinite` and `isSafeInteger` are `false` for a value that is not a number.
- **Conditions.** `if (x)`, `!x`, `Boolean(x)`, `x && y` and `x || y` work without a test.
- **Conversions.** `Number(x)`, `+x`, `String(x)`, `` `${x}` `` and `x + 'a'` [convert](#conversions-of-a-value-of-any-type) the value.
- **Classes.** `Array.isArray(x)` and `x instanceof Date` work for the classes that the platform declares. The proof knows only that the value is then an object, and that the same question gets the same answer.
- **Arrays.** After `Array.isArray(x)`, `x.length` is a whole number, and `x[i]` is a value of any type again. Give an element a name to test it further, as in `const row = x[0]`.
- **Errors.** After `x instanceof Error`, `x.message` is an unknown string. A parameter cannot have the type `Error`, because TypeScript also accepts a plain object with a name and a message there. Declare it as `unknown`.
- **Globals.** `typeof Blob === 'undefined'` asks whether a global exists, and the proof covers both answers. After `typeof navigator !== 'undefined'`, code can read the number, string and boolean fields of `navigator`, `screen`, `location`, `history`, `performance` and `document`. Each read can give another value, so read a field into a `const` to use it twice.
- **Fields.** A field of an object parameter can have the type `unknown` or `any` too.

**Limits.**

- Every other use needs a test first. Arithmetic, `==` with other values, properties and calls report `... is unsupported on a value of type unknown or any`. Passing the value as a `number` reports `Expected float64, got a value that can have another type`.
- Objects as a result are unsupported, other than a [`Date`](dates.md), an `Error`, a [match](../strings.md#search-and-match) or an [`object`](#an-object-without-declared-fields). So are `unknown` and `any` in the objects of an array, in a new object, in an object that the function changes, in `Map`, `Set` and the members of a checked class, in functions of packages, and with a default value. Use a scalar type there, such as `number | null`.
- `instanceof` with a class of your own and `x?.length` are unsupported.
- A comparison of a saved `const type = typeof x` does not narrow `x`. Write `typeof x === 'number' && x > 0` where you use the value.
- The proof [assumes](../verification.md#what-you-still-have-to-trust) that no code changes prototypes or `Symbol.hasInstance` of the platform classes. It does not cover `document.all`, whose `typeof` is `'undefined'`, or a revoked `Proxy`.

### Type predicates

TypeScript narrows the argument of a function with a type predicate in both branches: after `if (isNumber(x))`, `x` is a number, and in the `else` branch it is not. For a checked top-level function, VerifyScript proves both branches, even without an `@ensures`:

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

- The result has to be `true` for exactly the values of the type. `typeof x === 'number' && x > 0` does not prove `x is number`, because the result is `false` for -1, and TypeScript then takes `x` for something other than a number. The check reports `Return type invariant failed: x is number`. Return a `boolean` from such a function.
- After `asserts x is T`, `x` has to be a `T`. The function can throw for other values too.
- The type can consist of `number`, `string`, `boolean`, `bigint`, `symbol`, `null`, `undefined`, `object`, `Function`, literal strings and booleans, `any[]`, and classes of the platform such as `Date` and `Uint8Array`, for which `instanceof` decides.
- It can also be any part of the type of the parameter that a test tells apart, as in `x is T` for `x: T | null`.

**Limits.**

- With any other type, such as `x is 0 | 1`, `x is Point` or `x is string[]` for a value of type `unknown`, the check reports the predicate as unsupported or as one that it cannot prove. Return a `boolean` there.
- The checker refuses guards for `ReadonlyMap`, `ReadonlySet` and string-indexed records when it cannot establish the negative branch: an `instanceof Map` check can miss a user-defined `ReadonlyMap`.
- The parameter cannot have a default. A class method cannot have a type predicate and a contract.
- A predicate of a function inside another function, and one that TypeScript infers from a body such as `x !== null`, are not proved. The check proves the narrowed type where the value is used.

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

- `xs[i]`, `length`, `for...of`, `includes`, `indexOf`, `slice`, spread, `push` on a local array and callbacks work as for other elements.
- An array with elements of any other scalar type can be passed where the parameter is `readonly unknown[]`.
- In a `.js` file, the types `{Array}`, `{any[]}` and `{Array<*>}` in a comment mean the same.

**Limits.**

- An array of any values cannot be passed as a `number[]`, although TypeScript accepts that for `any[]`. The check reports `Expected the name of a float64[] array`.
- The proof knows nothing about the fields of an element, also after a cast.
- `unknown[][]` is unsupported, and so is an array of any values in an element of an array, a class or a function that [changes an object](../vts/records.md#change-a-record).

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

- An object runs its own code in a conversion, such as its `valueOf`. Two conversions of one object can give different results, and a conversion can throw. So the function counts as one that can throw.
- That code can change arrays, objects and variables of a module. Where the function uses one of them, the value must not be an object. Otherwise the check reports `x can be an object, whose own code runs in this conversion`. Test the value first, as in `typeof x !== 'object' && typeof x !== 'function'`, or write the test as a `@requires`.
- In contracts and array callbacks, the value must be one whose result the table gives.
