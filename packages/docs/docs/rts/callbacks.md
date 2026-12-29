---
title: Generic callbacks
sidebar_label: Generic callbacks
---

# Generic callbacks

A function in a [`.rts` module](../rts.md) can take a callback and be proved once for every callback that keeps a stated promise. For inline callbacks of array methods such as `map` and `every`, see [Check array callbacks](collections.md#check-array-callbacks).

## Verify a callback once for all valid implementations

In [callbacks.rts](https://github.com/bhouston/verifyscript/blob/main/examples/native/callbacks.rts), each call to `step` returns a `bigint` strictly greater than its argument. Two calls guarantee growth by at least two. Even with `--inline-calls`, the proof of `twice` cannot assume a fixed step size.

```text
function twice(step: IncreasingBigInt, n: bigint): bigint
  ensures result > n + 1n;
{
  return step(step(n));
}
```

Pass a named function such as `increment` or `addTen` as the first argument. VerifyScript checks growth on every bigint input and points to the argument if that proof fails. An identity function fails with a counterexample. The callback body must be one return expression using the bigint parameter, bigint literals, parentheses, and `+`, `-` or `*`. Optional `ensures` clauses are allowed. Preconditions, captures, writes, calls, recursion and throws are unsupported.

The receiving function must be private, with one callback as its first parameter. Invoke it directly in executable code. The concrete callback must be declared in the same module. This keeps every argument site visible to the verifier. In TypeScript, use `import type { IncreasingBigInt } from '@verifyscript/core'`. The type alone checks only the function signature. Run VerifyScript to check the contract.

## Define your own callback contract in TypeScript

A local type alias can say which inputs a callback accepts and what it returns. In this example `Step` accepts every nonnegative bigint and increases it by at least two.

```ts title="twice.ts"
/**
 * @requires x >= 0n
 * @ensures result >= x + 2n
 */
type Step = (x: bigint) => bigint;

/**
 * @requires n >= 0n
 * @ensures result >= n + 4n
 */
function twice(step: Step, n: bigint): bigint {
  return step(step(n));
}

function addTwo(k: bigint): bigint {
  return k + 2n;
}

function addTen(k: bigint): bigint {
  return k + 10n;
}

export function demo(): bigint {
  return twice(addTwo, 0n) + twice(addTen, 1n);
}
```

Run `verifyscript check twice.ts`. The proof of `twice` uses the guarantee of the first call to show the second has a valid input. Both calls together increase the input by at least four. Replacing `>=` with `===` in the contract of `twice` fails because a step can be larger.

At each call to `twice`, the checker proves the supplied function keeps the guarantee across the whole domain of `Step`. For example, adding `/** @requires k > 0n */` to `addTen` fails at the argument even though `demo` passes one. The type promises that zero is also accepted. Parameter names may differ.

Use a local, unary `bigint` to `bigint` alias with at least one `@ensures`. Clauses can use bigint arithmetic, comparisons and boolean tests on the input and the result. Division, remainder, calls and captures are unsupported. The same restrictions on pure arithmetic bodies apply as above. Call the private receiver directly inside a named top-level function in the same module. A project check includes those callers even when they have no contract. The annotations add no runtime wrapper.

## Pass a read-only context to a generic callback

[GrowingStep<T>](https://github.com/bhouston/verifyscript/blob/main/examples/native/growing-step.rts) adds a second argument to the callback. The same helper works with a bigint context and a fresh record containing one readonly bigint property.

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

Call `twiceWith(advance, n, { delta: d })` with a bigint literal or binding for `d`. The verifier checks growth for **every** context. Removing `+ 1n` fails for zero even if all current calls supply positive values. The context is opaque to the generic helper, which can only forward it unchanged. A callback can read the context and has an empty write set. Captures, mutation, arbitrary objects, preconditions and effectful context expressions are rejected. In TypeScript, import `GrowingStep` as a type from `@verifyscript/core`.
