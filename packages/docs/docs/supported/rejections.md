---
title: Common rejections and what to do
sidebar_label: Common rejections
---

# Common rejections and what to do

The messages that most first checks run into, each with code that verifies. This page is part of [Will it work on my code?](../supported.md), which has the index of all features.

Find the message or the code in this table. The sections below have complete examples for the first six. For a feature that is left out on purpose, such as `arguments` or `with`, see the "What to write" table of [Unsupported features](../unsupported.md).

| Message or code                                        | What to write                                                                                                                    |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| `Unsupported statement` or `Unsupported expression`    | [Compute in a checked function](#unsupported-statement-or-unsupported-expression), and leave the rest to the code that calls it. |
| `Expected bigint, number, boolean or string`           | A supported type, such as a scalar beside `null`, or a [tagged record](#expected-bigint-number-boolean-or-string) as the result. |
| A counterexample with `NaN`                            | [`@requires Number.isFinite(x)`](#a-counterexample-with-nan), or `int` for whole numbers.                                        |
| `Unsafe integer arithmetic`                            | [A bound](#unsafe-integer-arithmetic) such as `@requires a <= 1000000`, or `bigint`.                                             |
| `Unsupported loop`                                     | [`@invariant` and `@decreases`](#unsupported-loop) in a comment before the loop.                                                 |
| `Inconclusive solver result`                           | [Tighter input bounds, smaller functions](#inconclusive-solver-result), or `int` or `bigint` instead of fractions.               |
| `Array index out of bounds`                            | A test or a `@requires` that proves the [index valid](arrays.md).                                                                |
| `Array parameter xs is changed here`                   | [A new array](arrays.md) that the function builds and returns.                                                                   |
| `x can be null` or `x can be undefined`                | [A comparison first](values.md#values-that-can-be-null-or-undefined), such as `x !== null`, or `??`.                             |
| `Compare it with null or undefined first`              | The same: [test the value](values.md#values-that-can-be-null-or-undefined) before arithmetic or a template.                      |
| `... is unsupported on a value of type unknown or any` | [A test of the type](values.md#values-of-any-type) first, as in `typeof x === 'number'`.                                         |
| `Division by zero` on a `bigint`                       | Proof that the divisor is not zero, such as `@requires people > 0n`.                                                             |
| `x ** 2`, `10 ** -2`                                   | [`x * x`, `0.01`](statements.md#powers-of-constants)                                                                             |
| `xs.concat(ys)`                                        | [Spread](arrays.md)                                                                                                              |
| `for (const key in p)`                                 | [`for...of` over `Object.keys(p)`](older-javascript.md#for-in)                                                                   |
| An `enum`                                              | [A union of the values](../unsupported.md#enums), and a constant for each one                                                    |
| `async` code outside the subset                        | [Await the data in one function and compute in another](#unsupported-statement-or-unsupported-expression).                       |

## `Unsupported statement` or `Unsupported expression`

Compute in a checked function, and leave the rest to the code that calls it.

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

`verifyscript check --isolated share.js` verifies `share` and leaves `shareText` unchecked. The same split works for `async` code that is [outside the subset](async.md): await the data in one function and compute in another.

## `Expected bigint, number, boolean or string`

A parameter or result has a type outside the subset. A scalar can be [beside `null` or `undefined`](values.md#values-that-can-be-null-or-undefined), and so can an [array or an object](values.md#arrays-and-objects-that-can-be-missing), but a `Map`, a `Set` and a tagged union cannot. In TypeScript you can return a tagged record:

```ts
/** @ensures !result.ok || result.value >= 0n */
export function parseBalance(raw: bigint): { readonly ok: true; readonly value: bigint } | { readonly ok: false } {
  if (raw >= 0n) return { ok: true, value: raw };
  return { ok: false };
}
```

## A counterexample with `NaN`

Plain `number` includes NaN. A hint under the counterexample says when only NaN, an infinity or a negative zero can fail. If callers never pass it, say so with `@requires Number.isFinite(x)`, or use `int` when you mean whole numbers.

For the counter of a loop such as `for (let i = 0; i < n; i++)`, a hint says that the loop may not end. With `Infinity`, the loop never ends. Add a bound such as `@requires n <= 1000000`.

## `Unsafe integer arithmetic`

`a + 1` can exceed `Number.MAX_SAFE_INTEGER` when `a` is any `int`. Add a realistic bound such as `@requires a <= 1000000`, or use `bigint`. A local without a type, such as `let total = 0`, is [checked as a `float64`](../numbers.md#select-a-default-for-each-function) then, unless the code needs an integer of it, for example as an index or a result of type `int`.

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

### What `invariant` costs

Comments before a loop or before the callback of a [`reduce`](../rts/collections.md#fold-an-array-with-reduce) cost nothing at runtime. You can also import `invariant` and `decreases` and call them at the start of the body. Those are real imports, and `invariant` throws at runtime if its condition is false. That has a price:

- `@verifyscript/core` moves from `devDependencies` to `dependencies`. It brings Z3 and TypeScript with it, about 64 MB installed.
- Importing it loads the whole checker. On an Apple M3 with Node 26, the median startup of an empty script went from 0.03 s to 0.10 s. A separate test measured 0.05 s to 0.22 s.
- It imports Node.js modules, so keep it out of browser code.

Prefer comments. A [`.rts` module](../rts.md) has clauses for both, which are removed when it is built.

## `Inconclusive solver result`

The solver reached a limit, ran out of memory or stack space, crashed or gave up. This is neither a proof nor a bug, and it fails the check. The message says which. A rerun gives the same answer, unless the solver used its processor time or crashed. Try tighter input bounds, smaller functions, or `int` or `bigint` instead of fractions.
