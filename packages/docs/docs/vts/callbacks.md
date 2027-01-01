---
title: Generic callbacks
sidebar_label: Generic callbacks
---

# Generic callbacks

In TypeScript or a [`.vts` module](../vts.md), you can verify a function once for every callback that meets its contract. For inline callbacks in `map` or `every`, see [Check array callbacks](collections.md#check-array-callbacks).

A pure callback can receive an array parameter under a type assertion such as `values as T[]`. The checker compares the original element type with the callback parameter and keeps the same array identity.

## Verify a callback once for all valid implementations

A callback of type `IncreasingBigInt` returns a `bigint` strictly greater than its argument on each call. In [callbacks.vts](https://github.com/bhouston/verifyscript/blob/main/examples/native/callbacks.vts), two calls guarantee growth by at least two:

```text
function twice(step: IncreasingBigInt, n: bigint): bigint
  ensures result > n + 1n;
{
  return step(step(n));
}
```

Pass a named function such as `increment` or `addTen` as the first argument. VerifyScript checks growth on every bigint input and points to the argument if that proof fails, so an identity function fails with a counterexample. The proof of `twice` cannot assume a fixed step size, even with `--inline-calls`.

**Limits.**

- The callback body is one return expression using the bigint parameter, bigint literals, parentheses, and `+`, `-` or `*`. Optional `ensures` clauses are allowed. Preconditions, captures, writes, calls, recursion and throws are unsupported.
- The receiving function is private, takes one callback as its first parameter and is invoked directly in executable code. The concrete callback is declared in the same module.
- In TypeScript, use `import type { IncreasingBigInt } from '@verifyscript/core'`. The type alone checks only the function signature, so run VerifyScript to check the contract.

## Define your own callback contract in TypeScript

A local type alias can say which inputs a callback accepts and what it returns. Here `Step` accepts every nonnegative bigint and increases it by at least two:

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

```sh
vsc check twice.ts
```

The proof of `twice` uses the guarantee of the first call to show the second has a valid input. Replacing `>=` with `===` in the contract of `twice` fails because a step can be larger.

At each call to `twice`, the checker proves the supplied function keeps the guarantee across the whole domain of `Step`. Adding `/** @requires k > 0n */` to `addTen` fails at the argument even though `demo` passes one, because the type promises that zero is also accepted.

**Limits.**

- The alias is local and unary, from `bigint` to `bigint`, with at least one `@ensures`. Parameter names may differ.
- Clauses can use bigint arithmetic, comparisons and boolean tests on the input and the result. Division, remainder, calls and captures are unsupported.
- The limits on callback bodies and receivers [above](#verify-a-callback-once-for-all-valid-implementations) apply. Call the receiver inside a named top-level function in the same module. A project check includes those callers even when they have no contract.
- The annotations add no runtime wrapper.

## Pass a read-only context to a generic callback

[GrowingStep<T>](https://github.com/bhouston/verifyscript/blob/main/examples/native/growing-step.vts) adds a second argument to the callback, which can be a bigint or a fresh record containing one readonly bigint property:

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

Call `twiceWith(advance, n, { delta: d })` with a bigint literal or binding for `d`. The verifier checks growth for every context, so removing `+ 1n` fails for zero even if all current calls supply positive values.

**Limits.**

- The context is opaque to the generic helper, which can only forward it unchanged. The callback can read it but not write it.
- Captures, mutation, arbitrary objects, preconditions and effectful context expressions are rejected.
- In TypeScript, import `GrowingStep` as a type from `@verifyscript/core`.
