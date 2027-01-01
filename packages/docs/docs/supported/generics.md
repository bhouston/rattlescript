---
title: Type parameters
sidebar_label: Type parameters
---

# Type parameters

A top-level function can have type parameters. Its proof holds for every type that a caller can choose, so the function can only rely on what it knows about the type parameter.

## Values of a type parameter

A value of type `T` can be anything, including `NaN`, `null` and `undefined`. The function can compare it, test it and pass it on:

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

- **Comparisons.** Compare values of the same type parameter with `===`, `!==` and `Object.is`, with `null` and `undefined`, and with `??`.
- **Same value.** `result === x` is false for `NaN`. Write `Object.is(result, x)` to say that a function returns the same value.
- **Type tests.** Use `typeof value` or `Array.isArray(value)`.
- **Arrays.** `xs[i]`, `length`, `includes`, `indexOf`, `slice`, spread, `push` and callbacks work as for other elements.
- **Constraints.** A constraint that is one scalar type, as in `T extends number` or `T extends 'a' | 'b'`, allows what that scalar allows. Other constraints say which of `null`, `undefined` and numbers are impossible, and which [fields](#fields-of-a-type-parameter) a function can read.
- **Calls.** A caller can choose a scalar type, a nullable scalar type, a [union of scalar types](values.md#unions-of-scalar-types), `unknown`, a type parameter of its own or an [object with scalar fields](#objects-for-a-type-parameter).

**Limits.**

- Other operators, conditions, templates and methods of a `T` are unsupported, because their result depends on the type.
- `xs.find(...)` returns `T | undefined`. If `T` can be `undefined`, an `undefined` result does not show whether there was a match.
- A contract says nothing about `uint8` or `int` through `T`: a result has such a type only when the postcondition proves it.
- Casts to a type parameter are unsupported, except `return text.trim() as T` with `T extends string`, which says only that the result is a string.
- Unsupported are `T` in a record, a local `Map` or `Set`, mutable local arrays of `T`, comparisons of a `T` in class methods, a default value for a `T`, uses of `keyof T` beyond the [direct lookup](#direct-lookup-by-key) and generic functions of packages. `.vts` has one [generic callback](../vts/callbacks.md#verify-a-callback-once-for-all-valid-implementations) form.

## Direct lookup by key

When `T` extends `object`, a function can return a property of its input directly. Its key must have type `keyof T`.

```ts
/** @ensures typeof key === 'string' || typeof key === 'number' || typeof key === 'symbol' */
export function read<T extends object>(object: T, key: keyof T): T[keyof T] {
  return object[key];
}
```

The proof treats the result as unknown: a property can be missing, and a getter can return different values on successive reads. A checked caller cannot use this helper, because a getter could have side effects. When the proof needs the type of a field, use a constraint that names it.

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

- **Fields.** The field has the type `number`, `int`, `float64`, `bigint`, `boolean`, `string` or the type parameter itself. Read it by name, as in `x.key` or `items[i].key`, in code and in contracts.
- **Optional fields.** A scalar field may be optional. For `T extends { readonly id?: string }`, use `x.id ?? ''` in both code and contracts. A missing field and an explicit `undefined` give the same value.
- **What a proof knows.** It knows the type of the field, and that the same value has the same field. Two objects with equal fields are still two values, and a field of type `number` can be `NaN`.
- **Callers.** A caller passes a value of a type parameter of its own, or [an object](#objects-for-a-type-parameter). Declare the field with the same type in both constraints: a proof does not connect an `int` field with a `number` field of the same name.

**Limits.**

- The proof assumes that a present field is an own data property of the declared type that does not change during the call, as for a [record parameter](../vts/records.md#pass-a-record).
- A literal type such as `'a' | 'b'` is not assumed for a field: test the value before you rely on it.
- A function with a type parameter cannot [change an object](../vts/records.md#change-a-record) or call a function that does.
- Fields with an object, an array, another type parameter or a type such as `uint8` are unsupported. So are methods, accessors, `x['key']`, a constraint that is a union, reads in a class method and `--checked-exports`. Declare the parameter with the [record type](../vts/records.md#pass-a-record) itself for these.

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

- **Arguments.** The object is a parameter with a [record type](../vts/records.md#pass-a-record), or the result of such a call in a `const`. Each of its fields is required and has the type `number`, `int`, `float64`, `bigint`, `boolean` or `string`. For an array of `T`, pass a parameter that is an array of such objects.
- **Identity.** `result === a` says that the result is the object `a`, so it has the fields of `a`. Two objects with equal fields are not known to be one object, and two parameters are not known to be two objects.
- **Results.** Read a field of the result directly, as in `least(a, b).name`, or give the result a name with `const`.
- **Types.** A field that the constraint declares has the same type in the object: `int` in both or `number` in both.

**Limits.**

- A function that gives a type parameter an object cannot [change an object](../vts/records.md#change-a-record) or call a function that does.
- Unsupported arguments are a new object, as in `identity({ x: 1 })`, an element such as `xs[0]`, an object that can be `null` or `undefined`, and a union with a tag.
- Unsupported results are an array, one that can be `null` or `undefined` with a name or a field read, and one that the caller returns or compares with `===`.
- Class methods and `--checked-exports` are unsupported.
