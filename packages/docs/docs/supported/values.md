---
title: Values and types
sidebar_label: Values and types
---

# Values and types

Which types a checked function can use, and how to handle `null`, `undefined`, `unknown`, `any` and unions. This page is part of [Will it work on my code?](../supported.md), which has the index of all features.

| Feature                      | Status      | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ---------------------------- | ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `number`                     | Supported   | Real JavaScript numbers, including fractions, NaN and infinities. A contract claiming `0.1 + 0.2 === 0.3` fails, as it should.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `int` (safe integers)        | Supported   | A [type name](../numbers.md) for contracts. Reports `Unsafe integer arithmetic` if a result can leave the safe range.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `bigint`                     | Supported   | Exact. Division needs proof that the divisor is not zero, or reports `Division by zero`. `Number(x)` and `BigInt(x)` [convert](../numbers.md#bigint-shifts-and-conversions) where they are exact.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `boolean`                    | Supported   | `Boolean(x)` of a number, string, `bigint`, boolean or nullable scalar is true where `if (x)` is.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `string`                     | Partial     | `length`, indexing, `slice`, `indexOf`, `startsWith`, templates and [a few more](../strings.md#supported-operations). [The parts of a `split`](../strings.md#parts-of-a-split) are an array of strings. A string has [fewer than 2^32 characters](../strings.md#the-longest-string). `match` and others are rejected.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Regular expressions          | Partial     | `/pattern/.test(s)`, `s.search(/pattern/)` and `s.match(/pattern/) !== null` with a [subset of patterns](../strings.md#regular-expressions), and `replace` and `split` with [fewer](../strings.md#replace-and-split-with-a-regular-expression).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `null` and `undefined`       | Partial     | Beside a scalar, as in `int \| null` and `string \| undefined`, in the [parameters, results, locals, record fields, array elements, collection keys and `Map` values](#values-that-can-be-null-or-undefined) of functions, and beside the type of a [record parameter](../vts/records.md#pass-a-record-that-can-be-missing). So can a whole [array, `Map` or `Set`](#arrays-and-objects-that-can-be-missing), an object in an array, a [tagged union](../vts/records.md#pass-a-tagged-union), an object or an array as a result, and an [object of a class](../classes.md) as a parameter of a method. Standalone synchronous methods can also take an optional array, `ReadonlyMap` or `ReadonlySet`. Fields of [platform objects](https://github.com/bhouston/verifyscript/blob/main/packages/core/contracts/README.md#add-a-local-pack), such as `element.parentElement`, can be null. |
| Optional parameters          | Partial     | Scalars, as in `b?: number`, or with a [default](functions.md#parameter-defaults), such as `b = 1` or `b = a + 1`, and [records](../vts/records.md#pass-a-record-that-can-be-missing), as in `view?: View`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Records                      | Partial     | [Object parameters](../vts/records.md#pass-a-record) with fields such as `int`, that can nest, and [instances of a class](../classes/instances-in-functions.md#read-an-instance-in-a-function). A record can have an [index signature](../vts/records.md#read-a-key-of-an-index-signature), as in `Record<string, string>`. A field with a scalar can be [optional or `null`](#values-that-can-be-null-or-undefined). TypeScript and `.vts` functions can [return one](../vts/records.md#verify-a-record-result). JSDoc functions can only return one with [arrays that callers can read](../vts/records.md#return-an-object-with-an-array).                                                                                                                                                                                                                                              |
| Changing an object parameter | Partial     | A top-level function can [assign to fields](../vts/records.md#change-a-record) that are scalars or objects, and `old(a.x)` in `@ensures` is the value at the call. Two parameters can be the same object unless `@requires a !== b`. Object literals, class instances, recursion and `--checked-exports` are rejected there. [Class methods](../classes.md) change the fields of a class.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Unions of object types       | Partial     | Of functions, [with a tag](../vts/records.md#pass-a-tagged-union) such as `kind`: parameters, elements of arrays, and fields of these that are always there.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Literal unions               | Partial     | [Parameters and results](#literal-types) of functions, fields of record parameters and elements of array parameters have one of the listed values.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `string \| number`           | Partial     | [Parameters, results, locals and record fields](#unions-of-scalar-types) of functions, also with literals, `null` and `undefined`. Arrays, `Map`, `Set` and the methods of a class cannot use one.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Generic functions            | Partial     | A function can pass on, return and compare values of a type parameter `T`, and read the scalar fields that its constraint declares. A call gives `T` a scalar or an [object with scalar fields](generics.md#objects-for-a-type-parameter). [The rules](generics.md) say what else it can do.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `unknown` and `any`          | Partial     | [Parameters, results and locals](#values-of-any-type) of functions, the [elements of their arrays](#arrays-of-any-values), and keys of an [index signature](../vts/records.md#read-a-key-of-an-index-signature). Test the value first, as in `typeof x === 'number'`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Zod schemas                  | Partial     | [`Schema.parse(x)`, `Schema.safeParse(x)`, both with `Async` after `await`, and parameters and results of type `z.infer<typeof Schema>`](../contracts.md#zod-schemas) give the rules of the schema to the proof. A schema can have numbers, strings, booleans, `bigint`s, literals, enums, unions of these, optional and nullable fields, defaults, nested objects and arrays. Other parts of a schema are rejected by name.                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Effect 3 schemas             | Partial     | [`Schema.decodeUnknownSync(S)(x)`, and parameters and results of type `typeof S.Type`](../contracts.md#effect-schemas) give the rules of the schema to the proof. A schema can have numbers, strings, booleans, literals, unions of these, optional fields, nested objects and arrays. Other parts of a schema are rejected by name.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `as` casts                   | Partial     | On a value of type `unknown` or `any`, as in `x as number`. The checker must prove it. On a literal, `as const`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Enums                        | Unsupported | [On purpose](../unsupported.md#enums). Write a union of the values, such as `0 \| 1`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |

## Values that can be `null` or `undefined`

A parameter, result or local of a function can be a scalar or a missing value. So can a record field, an array element and a `Map` value. `null` and `undefined` are different values, as in JavaScript, and `void` beside a scalar means `undefined`:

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

- Compare with `===`, `!==`, `==` or `!=`, or use `??`. After a comparison, an early return, a ternary, `&&` or `||`, use the value like any other scalar, in code and in contracts.
- `xs.find((x) => x > 0)` gives an element or `undefined`, and `m.get(k)` gives a value or `undefined`. If the elements or values can be `undefined` themselves, the result does not show whether there was a match. Ask `findIndex` or `m.has(k)`.
- `xs.includes(null)` and `xs.indexOf(undefined)` tell the two missing values apart.
- `x!` is an obligation. If `x` can be missing, the check reports `x can be null` or `x can be undefined`. JavaScript code has no `!`, but a contract in a comment of a `.js` file can use it. What a type predicate such as `x is number` claims is checked in the same way. One that claims more, such as `x is 0 | 1`, is an error, and so is a cast such as `/** @type {0 | 1} */ (x)`. Test the value with `x === 0 || x === 1` instead.
- A contract is about the value that is really there, also where TypeScript has narrowed the type. A comparison with `===` or `!==`, `??` or a condition takes a missing value as JavaScript does. Any other use, such as `x >= 1`, also claims that `x` is there. If a loop assigns `let x: int | undefined = 1`, write `@invariant x >= 1` or `@invariant x !== undefined` to use `x` in the loop and after it. If `x` can be missing before the loop or after an iteration, the check fails.
- A caller can omit an argument for an optional parameter. A default also replaces the argument `undefined`. For a function of a package, pass a value that is not `undefined`, because its declaration does not show whether the parameter has a default. A function whose result type includes `undefined` can end without a `return`.
- Give a local that starts as `null` a type, as in `let best: int | null = null`.
- A local [without an initial value](statements.md#locals-without-an-initial-value) is `undefined` at first.
- Arithmetic and templates need a value: `x + 1` with `x: number | null` reports `Compare it with null or undefined first`. A [condition](statements.md#values-as-conditions) takes a missing value as false.
- `s?.length`, `s?.trim().length` and other reads of a string that can be missing give `undefined` without one. `?.` also reads a [record that can be missing](../vts/records.md#pass-a-record-that-can-be-missing). `f?.()` and `s.trim?.()` are unsupported, and so is `as` for these values.

This function reads an array and a record with missing values:

```ts
import type { int } from '@verifyscript/core';

type Options = { readonly limit?: int; readonly fallback: int | null };

/** @ensures result === null || result === options.fallback || options.limit === undefined || result <= options.limit */
export function firstWithin(xs: readonly (int | null)[], options: Options): int | null {
  for (const x of xs) if (x !== null && (options.limit === undefined || x <= options.limit)) return x;
  return options.fallback;
}
```

- Write the element type in the array type, as in `(int | null)[]`. An alias for `int | null` is rejected there. A local array that starts with `null` needs a type too.
- An array has no [holes](older-javascript.md#arrays-with-holes). The proof assumes that callers pass none. [Runtime checks](../jsdoc.md#check-calls-at-run-time) reject a hole.
- `xs.filter((x) => x !== null)` gives an array without `null`. TypeScript infers that from a test such as this one. For a test with more conditions, write the type, as in `xs.filter((x): x is int => x !== null && x > 0)`. The check proves the claim, and otherwise reports `An element can be null where this filter keeps it`. A filter that removes only one of `null` and `undefined` keeps the type of `xs`.
- An `int[]` can stand for a `readonly (int | null)[]`, as an argument, as a result and in a `const` with that type.
- In `xs.reduce((n: int, x) => ..., 0)` give the first parameter a type. TypeScript would give it the type of the elements.
- A field that is absent and one that holds `undefined` are the same in a proof, because both read as `undefined`. This does not depend on `exactOptionalPropertyTypes`, so handle both. An argument with another record type must declare the optional field. Otherwise the check reports `The type of the argument needs a field ... of a supported type`.
- A function of a package needs a value that is not `undefined` for an optional field too. To pass a record `o` by name, prove that the field is there, with a test such as `if (o.b === undefined) return 0n` or with `@requires o.b !== undefined`. Otherwise the check reports `o.b can be undefined`.

## Arrays and objects that can be missing

An array can be `null` or `undefined` as a parameter, a result or a local, and a `Map` or `Set` as a parameter, a result or a record field. An object can also be missing as a parameter, a result, a `const`, a field and an element of an array:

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

- Every read is proved to happen only where there is an array or an object. `items!.length` without a test reports `items can be null or undefined`.
- `items?.length`, `items?.some(...)`, `items?.[0]?.id`, `items?.find(...)`, `items ?? []` and `items && items.length` work as in JavaScript. So do `const kept = items?.filter(...)` and `items?.map(...) ?? []`. For a `Map` or `Set`, `?.` works too. The loop `for (const x of set ?? [])` skips every iteration when the set is missing. An empty array is a true condition.
- `null` works as the default of a parameter, as in `items: readonly bigint[] | null = null`.
- A call can pass the value on to a parameter that can be missing, or to any other one after a test. Use `items ?? null` to pass a missing scalar array as `null`. A later parameter can default to `items?.length ?? 0`. A counterexample shows `items = null`.
- [An array in a field](../vts/records.md#read-an-array-in-a-field) of an object parameter works in the same way, as in `{ items?: Item[] }`.
- Give a `const` for a new array or object a type, as in `const kept: readonly bigint[] | null = ok ? [1n] : null`. A `let` can hold such an object and start as `null` or without a value, as in `let best: Item | null = null` and `let best: Item | undefined`. A `let` can also hold a scalar array, as in `let ids: readonly bigint[] | undefined`. Direct assignments outside loops replace both the array and its presence flag. A parameter cannot be assigned.
- An element that can be missing is read as `items[i]?.id`, or after a test of `const item = items[i]`. Use `===`, `includes` or `indexOf` to compare elements by identity. Use `some` to compare their fields.
- A result that is an object can be `null`, `undefined`, a parameter, an element of an array, a new object literal or a call that returns one, also in `found ?? { id: 0n }`. A contract can read its fields. It can compare `result === item` when every return gives that same required, nonnullable parameter directly or gives `null` or `undefined`, as in `return found ? item : null`. Reassignment, a `finally` block, a new object and a choice between different parameters rule out this comparison. If the type has no `null`, the result is an [element of an array](../vts/collections.md#read-an-array-of-records) or a new one, which a contract can compare with an element. If the contract reads [an array in the result](../vts/records.md#return-an-object-with-an-array), it has rules of its own.
- You can pass an optional object result directly to another function or bind it to a `const` before reading its fields. Checked code cannot change the object or the array.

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

- `typeof x` is supported in a comparison with one of its results, as in `typeof x !== 'object'`. As in JavaScript, `typeof null` is `'object'`. `typeof Blob === 'undefined'` asks whether a global exists, and the proof covers both answers.
- A local can keep `typeof x`, as in `const type = typeof x`, for comparisons such as `type === 'object'`. It has the answer for the value that `x` had there, also if `x` changes later. Do not give the local a type, assign to it again, use it in any other way or declare it in an array callback. A comparison with the local does not narrow `x`, so write `typeof x === 'number' && x > 0` where you use the value.
- Compare with `===`, `!==`, `Object.is`, `== null` or `??`. `Number.isNaN`, `isInteger`, `isFinite` and `isSafeInteger` are `false` for a value that is not a number.
- `Array.isArray(x)` and `x instanceof Date` work for the classes that the platform declares. The proof knows only that the value is then an object or, for `instanceof`, a function, and that the same question gets the same answer. It does not know that a `Date` is not a `Map`. `instanceof` with a class of your own is unsupported.
- After a test, the value has the type that TypeScript gives it. The check proves this where the value is used, and reports `x can be something other than number` otherwise. So a caller can rely on a type predicate such as `isNumber` only through its contract, as above. `x as number` and `/** @type {number} */ (x)` are checked in the same way.
- `if (x)`, `!x`, `Boolean(x)`, `x && y` and `x || y` work without a test. An object, a function and a symbol are true.
- `Number(x)`, `+x`, `String(x)`, `` `${x}` `` and `x + 'a'` [convert](#convert-a-value-of-any-type) the value.
- `x.length` works if `x` is neither `null` nor `undefined`. The result is a value of any type again, because an object such as `{ length: -5 }` or `{ length: 'a' }` can have any value there. For a string it is the length, and for a number, a bigint, a boolean and a symbol it is `undefined`. After a test such as `Number.isSafeInteger(x.length)`, write `x.length as number` in a contract, or keep the length in a `const` and test that. `x?.length` is unsupported.
- Every other use needs a test first. Arithmetic, `==` with other values, properties and calls report `... is unsupported on a value of type unknown or any`. Passing the value as a `number` reports `Expected float64, got a value that can have another type`.
- TypeScript accepts a value of type `any` for every other type, such as the parameter `x: 0 | 1` of a package function. VerifyScript does not, also where it knows that the value is a number, as with an `any` result of a callback. A cast to a type such as `0 | 1` or `'up' | 'down'` needs a value that TypeScript already knows to be one of them. Declare the value as `unknown` and test it, as in `if (x === 0 || x === 1)`.
- A wrong type predicate can make TypeScript conclude that a value is impossible and give it the type `never`. Such a value is accepted in calculations, conditions and the message of a `throw`, and where only a type such as `number`, `string` or `boolean` is wanted. Elsewhere it is an error. After a test of every case, end with a `throw`.
- Fields of an object with an unknown type, and objects other than a [`Date`](dates.md) as a result, are unsupported. So are `unknown` and `any` in records, `Map`, `Set` and class members, in functions of packages, and with a default value. Use a scalar type there, such as `number | null`.
- The claim of a predicate about an object, such as `x is Date`, is not checked, and no proof uses it.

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
- In a `.js` file, the types `{Array}`, `{any[]}` and `{Array<*>}` in a comment mean the same. Add `readonly`, as in `{readonly any[]}`, for a parameter that the function returns or gives another name.
- An array with elements of any other scalar type, or of a type parameter, can be passed where the parameter is `readonly unknown[]`, and can be the value of a `const` with this type. For a type parameter `T`, the proof then no longer knows that two different values of `T` are different.
- An array of any values can be passed to a function with a parameter `readonly T[]`. It cannot be passed as a `number[]`, although TypeScript accepts that for `any[]`. The check reports `Expected the name of a float64[] array`.
- A [function of a package](../contracts.md#contracts-of-packages) can take a `readonly unknown[]`, but not return an array of any values.
- The proof knows nothing about the fields of an element, also after a cast. An element can be the array itself.
- An array of arrays such as `unknown[][]`, and such an array in an element of an array, a class or a function that [changes an object](../vts/records.md#change-a-record), are unsupported. It can be [in a field of an object parameter](../vts/records.md#read-an-array-in-a-field), and an argument then needs a field with elements of the same type.

### Convert a value of any type

```ts
/** @ensures implies(typeof value === 'number', Object.is(result, value))
 * @ensures implies(value === null, result === 0) */
export function toNumber(value: unknown): number {
  return Number(value);
}
```

The proof knows the result for these values:

| Value                   | `Number(x)`, `+x` | `String(x)`, `` `${x}` ``, `x + ''` |
| ----------------------- | ----------------- | ----------------------------------- |
| A number                | The same number   | Its digits, if it is a safe integer |
| A string                | Any number        | The same string                     |
| A `bigint`              | Any number        | Its digits                          |
| `true`, `false`, `null` | 1, 0 and 0        | `'true'`, `'false'` and `'null'`    |
| `undefined`             | `NaN`             | `'undefined'`                       |
| An object or a function | Any number        | Any string                          |

- **An object runs its own code,** such as its `valueOf`. Two conversions of one object can give different results, and a conversion can throw, as it does for most symbols. So the function counts as one that can throw.
- **That code can change arrays, objects and variables of a module.** Where the function uses one of them, reads `x.length` or asks `x instanceof Date`, or a function that it calls does, the value must not be an object. Otherwise the check reports `x can be an object, whose own code runs in this conversion`. Test the value first, as in `typeof x !== 'object' && typeof x !== 'function'`, or write the test as a `@requires`. The same holds for an argument of a function that converts it, and for a value that is not a parameter.
- **In contracts and array callbacks,** the value must be one whose result the table gives.

The proof assumes that no code changes prototypes or `Symbol.hasInstance` of the platform classes, and it leaves out two rare values: `document.all`, whose `typeof` is `'undefined'`, and a revoked `Proxy`, for which `Array.isArray` and `instanceof` throw.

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

- The type is a precondition, like a [literal type](#literal-types): the body relies on it, and a caller proves that the argument has one of the listed types or values. A result, a declared local, each assignment to one and an argument for a record field are proved too.
- The value can be used like one [of any type](#values-of-any-type). `typeof`, `===`, `??`, conditions and text need no test. A test can also leave some of the types, as in ``if (typeof x === 'number') return 'n'; return `${x}`;`` with `x: string | number | null`. For arithmetic, `<`, properties and methods, test the type first. `x!` proves that `x` is neither `null` nor `undefined`.
- `c ? 'auto' : 1`, `s || n`, `x ?? 'none'` and `m.get(k) ?? 'none'` can have operands of different types. The result is such a union.
- For a local such as `let v: string | number = 0`, the verifier tries to prove that the type stays the same on every iteration. If it needs help, write an invariant such as `@invariant typeof v === 'number'`.
- `result === x` is false for `NaN`. Write `Object.is(result, x)` to say that a function returns the same value.
- A default value works if the union has no `undefined`, as in `gap: string | number = 4`. The parameters of package functions cannot be `undefined` either.
- A `spec` function is defined for every value, so test each type that it uses, as in `typeof x === 'number' && x > 0`.
- `PropertyKey` means `string | number | symbol`. Test `typeof key === 'symbol'` before converting the other keys to text. A symbol compares by identity. A union such as `string | symbol` works too. A standalone `symbol` annotation is unsupported.
- [`Date`](dates.md) can be part of the union in a parameter of a top-level function. Unsupported members are other objects, `unique symbol`, enums, template literal types, type parameters, [refinements](../vts/proofs.md#give-a-scalar-type-an-invariant) and names such as `int` and `uint8`. The elements of arrays, the keys and values of a `Map` or `Set` and the fields of a record result cannot have such a union. A function can read a class field with one, but the methods of the class cannot. A field with one, or with only `null` or `undefined`, cannot be read in an array of records.
- With [`--checked-exports`](../jsdoc.md#check-calls-at-run-time), an exported function tests the type of the value.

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

- This also applies to an alias, a JSDoc type, `keyof typeof table`, the constraint of a type parameter, a field of a record parameter and the elements of an array parameter. `null` and `undefined` can join the union.
- A result with such a type, a declared local and each assignment to one are proved too. A caller can rely on the result.
- `-0` has the type `0`, and `NaN` has no literal type.
- For a package function, a call proves the types of the parameters and assumes the type of the result.
- The proof knows nothing about the keys and values of a `Map` or `Set` with a literal type. Test a value before you pass it on, as in `v === 0 || v === 1`.
- Enums and template literal types such as `` `#${string}` `` are not included, and neither are the parameters of `spec` functions, which are defined for every value of `string` or `number`.
- With [`--checked-exports`](../jsdoc.md#check-calls-at-run-time), an exported function tests the values.
