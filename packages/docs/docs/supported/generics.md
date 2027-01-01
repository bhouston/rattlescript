---
title: Type parameters
sidebar_label: Type parameters
---

# Type parameters

A generic function can only rely on what it knows about the [type parameter](#values-of-a-type-parameter).

## Values of a type parameter

A top-level function can have type parameters. Its proof holds for every type that a caller can choose:

```ts
/** @ensures result === (value !== null && value !== undefined) */
export function isNotNil<T>(value: T | null | undefined): value is T {
  return value !== null && value !== undefined;
}

/**
 * @requires xs.length > 0
 * @ensures Object.is(result, xs[0])
 */
export function first<T>(xs: readonly T[]): T {
  return xs[0];
}

/**
 * @requires xs.length > 0 && xs[0] > 0
 * @ensures result > 0
 */
export function firstPositive(xs: readonly number[]): number {
  return first(xs);
}
```

- **Comparisons.** Values of the same type parameter can be compared with `===`, `!==` and `Object.is`, with `null` and `undefined`, and with `??`.
- **Type tests.** Use `typeof value` or `Array.isArray(value)`. An array test permits a read of `value.length`. Relational comparisons such as `a < b` between generic values require a proof that both are strings.
- **Fallback values.** A function can return `value ?? fallback` with a result type such as `T | D` or `T | string`. The proof uses the runtime value of the chosen argument.
- **Same value.** A value of type `T` can be anything, including `NaN`, `null` and `undefined`. So `result === x` is false for `NaN`. Write `Object.is(result, x)` to say that a function returns the same value.
- **Arrays.** `xs[i]`, `length`, `includes`, `indexOf`, `slice`, spread, `push` and callbacks work as for other elements. An array parameter can also have elements such as `T | null`, as in `xs: readonly (T | null)[]`.
- **Constraints.** A constraint that is one scalar type, as in `T extends number` or `T extends 'a' | 'b'`, allows what that scalar allows. Other constraints say which of `null`, `undefined` and numbers are impossible, and which [fields](#fields-of-a-type-parameter) a function can read. This holds in class methods too, also for a type parameter with the name of a class.
- **An object that holds a `T`.** A parameter can have a type such as `Feature<T> | T`. Its value can be anything, like one of the type `unknown`: the function can compare it and test it with `typeof`, but not read its fields or use it as a `T`.
- **Calls.** Each `T` must be one scalar type, a nullable scalar type, a [union of scalar types](values.md#unions-of-scalar-types), `unknown`, a type parameter of the caller or an [object with scalar fields](#objects-for-a-type-parameter).

**Limits.**

- Other operators, conditions, templates and methods of a `T` are unsupported because their result depends on the type.
- `xs.find(...)` returns `T | undefined`. If `T` can be `undefined`, an `undefined` result does not show whether there was a match.
- A contract says nothing about `uint8` or `int` through `T`: a result has such a type only when the postcondition proves it.
- `return text.trim() as T` works in a top-level function with `T extends string` and the result type `T`. The cast says only that the result is a string, although TypeScript gives `f('abc')` the type `'abc'`. So call the function by its name, with a call that has the type `string`, as in `f<string>('abc')`. Other casts to a type parameter are unsupported.
- Unsupported are `T` in a record, a local `Map` or `Set`, mutable local arrays such as `(T | null)[]`, comparisons of a `T` in class methods, a default value for a `T`, uses of `keyof T` beyond the [direct lookup](#direct-lookup-by-key) and generic functions of packages. `.vts` has one [generic callback](../vts/callbacks.md#verify-a-callback-once-for-all-valid-implementations) form.

## Direct lookup by key

When `T` extends `object`, a function can return a property of its input directly. Its key must have type `keyof T`.

```ts
/** @ensures typeof key === 'string' || typeof key === 'number' || typeof key === 'symbol' */
export function read<T extends object>(object: T, key: keyof T): T[keyof T] {
  return object[key];
}
```

The checker treats the result as unknown. A property can be missing, and a getter can return different values on successive reads. A checked caller cannot use this helper because a getter could have side effects. Use a constraint that names the field when the proof needs to know its type.

A cast of `{}` cannot establish that the result has every key of a mapped type. Spreading two objects can overwrite a shared field, so the result need not satisfy both input types. See [#2767](https://github.com/bhouston/verifyscript/issues/2767) for examples.

## Fields of a type parameter

A function can read a field that the constraint declares:

```ts
/** @ensures result === -1 || (0 <= result && result < items.length && items[result]!.key === key) */
export function indexByKey<T extends { readonly key: string }>(items: readonly T[], key: string): number {
  /** @invariant 0 <= i && i <= items.length */
  for (let i = 0; i < items.length; i++) if (items[i]!.key === key) return i;
  return -1;
}
```

- **Fields.** The field is a property of type `number`, `int`, `float64`, `bigint`, `boolean`, `string` or the type parameter itself, in an object type or an interface. It does not have to be `readonly`.
- **Optional fields.** A scalar field may be optional. For `T extends { readonly id?: string }`, use `x.id ?? ''` in both code and contracts. A missing field and an explicit `undefined` give the same value.
- **Patterns.** `const { id = '' } = x` reads the fields that it names, also with another name as in `{ id: key }`. A default is a literal or another constant and replaces only `undefined`, so an empty string stays.
- **Reads.** Read it by name, as in `x.key` or `items[i].key`, in code and in contracts. The receiver must not be `null` or `undefined` there.
- **What a proof knows.** It knows the type of the field, and that the same value has the same field. Two objects with equal fields are still two values, and a field of type `number` can be `NaN`.
- **Callers.** A caller passes a value of a type parameter of its own, or [an object](#objects-for-a-type-parameter). Declare the field with the same type in both constraints: a proof does not connect an `int` field with a `number` field of the same name.

**Limits.**

- A literal type such as `'a' | 'b'` is not assumed for a field: test the value before you rely on it.
- The proof assumes that a present field is an own data property of the declared type that does not change during the call, as for a [record parameter](../vts/records.md#pass-a-record).
- A function with a type parameter cannot [change an object](../vts/records.md#change-a-record) or call a function that does, and a function parameter with [`@pure`](functions.md#function-parameters) changes nothing.
- Unsupported are optional fields named on `Object.prototype`, fields with an object, an array, another type parameter or a type such as `uint8`, methods, accessors, members of a class, `x['key']`, patterns in a parameter or a loop, patterns with a rest element, a nested pattern, a computed key or a type, a constraint that is a union, reading a field in a class method, a call that gives the type parameter a string, and `--checked-exports` for a function whose proof can use such a field. Declare the parameter with the [record type](../vts/records.md#pass-a-record) itself for these.

## Objects for a type parameter

A call can give a type parameter an object. The caller knows of the result what the contract says, and can read its other fields:

```ts
interface Item {
  readonly id: int;
  readonly name: string;
}

/** @ensures (result === a || result === b) && result.id <= a.id && result.id <= b.id */
export function least<T extends { readonly id: int }>(a: T, b: T): T {
  return a.id <= b.id ? a : b;
}

/** @ensures result === a.name || result === b.name */
export function nameOfLeast(a: Item, b: Item): string {
  return least(a, b).name;
}
```

- **Arguments.** The object is a parameter with a [record type](../vts/records.md#pass-a-record), or the result of such a call in a `const`. Each of its fields is required and has the type `number`, `int`, `float64`, `bigint`, `boolean` or `string`. For an array of `T`, pass a parameter that is an array of such objects, as in `indexByKey(items, key)` with `items: readonly Entry[]`.
- **Identity.** `result === a` says that the result is the object `a`, so it has the fields of `a`. Two objects with equal fields are not known to be one object, and two parameters are not known to be two objects.
- **Results.** Read a field of a result that is always one object directly, as in `least(a, b).name`, or give the result a name with `const`. The caller knows the type of the field, and its value where the contract says which object the result is.
- **Types.** All objects for one type parameter have one type, or types with the same fields of the same types. A field that the constraint declares has the same type in the object: `int` in both or `number` in both.

**Limits.**

- A function that gives a type parameter an object cannot [change an object](../vts/records.md#change-a-record) or call a function that does.
- Unsupported arguments are a new object, as in `identity({ x: 1 })`, an element such as `xs[0]`, an array that the function made, an object that can be `null` or `undefined`, and a union with a tag.
- Unsupported fields are an optional field and a field with an object, an array, a literal type or a type such as `uint8`.
- Unsupported results are one that can be `null` or `undefined` with a name or a field read, an array, and one that the caller returns or compares with `===`.
- Class methods and `--checked-exports` are unsupported.
