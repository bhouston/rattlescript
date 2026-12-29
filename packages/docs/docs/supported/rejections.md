---
title: Common rejections and what to do
sidebar_label: Common rejections
---

# Common rejections and what to do

This page lists the messages that most first checks run into, each with what to write so that the code verifies.

| Message or code                                        | What to write                                                                                                                       |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| `Unsupported statement` or `Unsupported expression`    | [Compute in a checked function](#unsupported-statement-or-unsupported-expression), and leave the rest to the code that calls it.    |
| `Expected bigint, number, boolean or string`           | A supported type, such as a scalar beside `null`, or a [tagged record](#expected-bigint-number-boolean-or-string) as the result.    |
| A counterexample with `NaN`                            | [`@requires Number.isFinite(x)`](#a-counterexample-with-nan), or `int` for whole numbers.                                           |
| `Unsafe integer arithmetic`                            | [A bound](#unsafe-integer-arithmetic) such as `@requires a <= 1000000`, or `bigint`.                                                |
| `Unsupported loop`                                     | [`@invariant` and `@decreases`](#unsupported-loop) in a comment before the loop.                                                    |
| `Inconclusive solver result`                           | [Tighter input bounds, smaller functions](../diagnostics.md#inconclusive-solver-result), or `int` or `bigint` instead of fractions. |
| `Array index out of bounds`                            | A test or a `@requires` that proves the [index valid](arrays.md).                                                                   |
| `Array parameter xs is changed here`                   | [A new array](arrays.md) that the function builds and returns.                                                                      |
| `x can be null` or `x can be undefined`                | [A comparison first](values.md#values-that-can-be-null-or-undefined), such as `x !== null`, or `??`.                                |
| `Compare it with null or undefined first`              | The same: [test the value](values.md#values-that-can-be-null-or-undefined) before arithmetic or a template.                         |
| `... is unsupported on a value of type unknown or any` | [A test of the type](values.md#values-of-any-type) first, as in `typeof x === 'number'`.                                            |
| `Division by zero` on a `bigint`                       | Proof that the divisor is not zero, such as `@requires people > 0n`.                                                                |
| `x ** 2`, `10 ** -2`                                   | [`x * x`, `0.01`](statements.md#powers-of-constants)                                                                                |
| `xs.concat(ys)`                                        | [Spread](arrays.md)                                                                                                                 |
| `for (const key in p)`                                 | [`for...of` over `Object.keys(p)`](older-javascript.md#for-in)                                                                      |
| An `enum`                                              | [A union of the values](../unsupported.md#enums), and a constant for each one                                                       |
| `async` code outside the subset                        | [Await the data in one function and compute in another](#unsupported-statement-or-unsupported-expression).                          |

For a feature that is left out by decision, such as `arguments` or `with`, see [Unsupported features](../unsupported.md). To read a counterexample or a solver model, see [Diagnostics](../diagnostics.md).

## `Unsupported statement` or `Unsupported expression`

The function uses a statement or an expression outside the supported subset. Compute in a checked function, and leave the rest to the code that calls it.

```js
/**
 * @param {bigint} cents
 * @param {bigint} people
 * @returns {bigint}
 * @requires cents >= 0n && people > 0n
 * @ensures result * people <= cents
 * @ensures cents < (result + 1n) * people
 */
export function share(cents, people) {
  return cents / people;
}

/** Reads the amounts, then calls the checked function. */
export function shareText(cents, people) {
  try {
    const [total, count] = [BigInt(cents), BigInt(people)];
    return total >= 0n && count > 0n ? share(total, count) : undefined;
  } catch {
    return undefined;
  }
}
```

`vsc check --isolated share.js` verifies `share` and leaves `shareText` unchecked. The same split works for `async` code that is [outside the subset](async.md): await the data in one function and compute in another.

## `Expected bigint, number, boolean or string`

A parameter or result has a type outside the subset. In TypeScript you can return a tagged record:

```ts
/** @ensures !result.ok || result.value >= 0n */
export function parseBalance(raw: bigint): { readonly ok: true; readonly value: bigint } | { readonly ok: false } {
  if (raw >= 0n) return { ok: true, value: raw };
  return { ok: false };
}
```

A scalar can be [beside `null` or `undefined`](values.md#values-that-can-be-null-or-undefined), and so can an [array or an object](values.md#arrays-and-objects-that-can-be-missing), but a `Map`, a `Set` and a tagged union cannot.

## A counterexample with `NaN`

Plain `number` includes NaN. If callers never pass it, say so with `@requires Number.isFinite(x)`, or use `int` when you mean whole numbers. A hint under the counterexample says when only NaN, an infinity or a negative zero can fail.

For the counter of a loop such as `for (let i = 0; i < n; i++)`, a hint says that the loop may not end: with `Infinity`, it never does. Add a bound such as `@requires n <= 1000000`.

## `Unsafe integer arithmetic`

`a + 1` can exceed `Number.MAX_SAFE_INTEGER` when `a` is any `int`. Add a realistic bound such as `@requires a <= 1000000`, or use `bigint`.

A local without a type, such as `let total = 0`, is [checked as a `float64`](../numbers.md#select-a-default-for-each-function) then, unless the code needs an integer of it, for example as an index or a result of type `int`.

## `Unsupported loop`

The checker could not work out why the loop stops or what it preserves. Say what stays true and what shrinks in a [comment before the loop](../jsdoc.md#loop-invariants-and-assertions).

```js
/**
 * @param {int} n
 * @returns {int}
 * @requires n >= 1
 * @ensures result === 1
 */
export function halveToOne(n) {
  /**
   * @invariant n >= 1
   * @decreases n
   */
  while (n > 1) {
    n = Math.floor(n / 2);
  }
  return n;
}
```

Prefer comments, which cost nothing at runtime, also before the callback of a [`reduce`](../vts/collections.md#fold-an-array-with-reduce). The imported `invariant` and `decreases` helpers are real calls: `invariant` throws at runtime if its condition is false, and the import makes `@verifyscript/core` a [runtime dependency](../faq.md#does-it-change-my-bundle-or-runtime) that loads the whole checker and Node.js modules, so keep it out of browser code. A [`.vts` module](../vts.md) has clauses for both, which are removed when it is built.
