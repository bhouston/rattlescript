---
title: Type parameters
sidebar_label: Type parameters
---

# Type parameters

What a generic function can do with a value of a type parameter. This page is part of [Will it work on my code?](../supported.md), which has the index of all features.

## Type parameters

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

- A value of type `T` can be anything, including `NaN`, `null` and `undefined`. So `result === x` is false for `NaN`. Write `Object.is(result, x)` to say that a function returns the same value.
- Values of the same type parameter can be compared with `===`, `!==` and `Object.is`, with `null` and `undefined`, and with `??`. An array parameter can also have elements such as `T | null`, as in `xs: readonly (T | null)[]`. In arrays, `xs[i]`, `length`, `includes`, `indexOf`, `slice`, spread, `push` and callbacks work as for other elements. `xs.find(...)` returns `T | undefined`, and if `T` can be `undefined`, an `undefined` result does not show whether there was a match.
- Operators, conditions, templates, `typeof` and methods of a `T` are unsupported, because their result depends on the type. A constraint that is one scalar type, as in `T extends number` or `T extends 'a' | 'b'`, allows what that scalar allows. Other constraints say which of `null`, `undefined` and numbers are impossible, and which [fields](#fields-of-a-type-parameter) a function can read. This holds in class methods too, also for a type parameter with the name of a class.
- In a call, each `T` must be one scalar type, a nullable scalar type, a [union of scalar types](values.md#unions-of-scalar-types), `unknown`, a type parameter of the caller or an [object with scalar fields](#objects-for-a-type-parameter). A contract says nothing about `uint8` or `int` through `T`: a result has such a type only when the postcondition proves it.
- `T` in a record, a local `Map` or `Set`, mutable local arrays such as `(T | null)[]`, comparisons of a `T` in class methods, a default value for a `T`, `keyof` and generic functions of packages are unsupported. `.vts` has one [generic callback](../vts/callbacks.md#verify-a-callback-once-for-all-valid-implementations) form.

### Fields of a type parameter

A function can read a field that the constraint declares:

```ts
/** @ensures result === -1 || (0 <= result && result < items.length && items[result]!.key === key) */
export function indexByKey<T extends { readonly key: string }>(items: readonly T[], key: string): number {
  /** @invariant 0 <= i && i <= items.length */
  for (let i = 0; i < items.length; i++) if (items[i]!.key === key) return i;
  return -1;
}
```

- The field is a required property of type `number`, `int`, `float64`, `bigint`, `boolean`, `string` or the type parameter itself, in an object type or an interface. Read it by name, as in `x.key` or `items[i].key`, in code and in contracts. The value must not be `null` or `undefined` there.
- All that a proof knows of the field is its type, and that the same value has the same field. Two objects with equal fields are still two values, and a field of type `number` can be `NaN`. A literal type such as `'a' | 'b'` is not assumed: test the value before you rely on it.
- The proof assumes that the field is an own data property of the declared type that does not change during the call, as for a [record parameter](../vts/records.md#pass-a-record). The field does not have to be `readonly`. A function with a type parameter cannot [change an object](../vts/records.md#change-a-record) or call a function that does, and a function parameter with [`@pure`](functions.md#function-parameters) changes nothing.
- A caller passes a value of a type parameter of its own, or [an object](#objects-for-a-type-parameter). If the called function declares a field as `int`, the constraint of the caller must do so too. Declare a field with the same type in both, because a proof does not connect an `int` field with a `number` field of the same name.
- Unsupported are optional fields, fields with an object, an array, another type parameter or a type such as `uint8`, methods, accessors, members of a class, `x['key']`, patterns such as `const { key } = x`, a constraint that is a union, reading a field in a class method, a call that gives the type parameter a string, and `--checked-exports` for a function whose proof can use such a field. Declare the parameter with the [record type](../vts/records.md#pass-a-record) itself for these.

### Objects for a type parameter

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

- The object is a parameter with a [record type](../vts/records.md#pass-a-record), or the result of such a call in a `const`. Each of its fields is required and has the type `number`, `int`, `float64`, `bigint`, `boolean` or `string`. For an array of `T`, pass a parameter that is an array of such objects, as in `indexByKey(items, key)` with `items: readonly Entry[]`.
- An object keeps its identity. `result === a` says that the result is the object `a`, so it has the fields of `a`. Two objects with equal fields are not known to be one object, and two parameters are not known to be two objects.
- Read a field of a result that is always one object directly, as in `least(a, b).name`, or give the result a name with `const`. The caller knows the type of the field, and its value where the contract says which object the result is.
- All objects for one type parameter have one type, or types with the same fields of the same types. A field that the constraint declares has the same type in the object: `int` in both or `number` in both.
- A function that gives a type parameter an object cannot [change an object](../vts/records.md#change-a-record) or call a function that does.
- Unsupported are a new object, as in `identity({ x: 1 })`, an element such as `xs[0]`, an array that the function made, an object that can be `null` or `undefined`, an optional field, a field with an object, an array, a literal type or a type such as `uint8`, a union with a tag, a result that can be `null` or `undefined` with a name or a field read, a result that is an array, a result that the caller returns or compares with `===`, class methods and `--checked-exports`.
