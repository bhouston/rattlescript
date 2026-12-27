---
title: Generic callbacks
sidebar_label: Generic callbacks
---

# Generic callbacks

A function in a [`.rts` module](../rts.md) can take a callback and be proved once for every callback that keeps a stated promise. For inline callbacks of array methods such as `map` and `every`, see [Check array callbacks](collections.md#check-array-callbacks).

## Verify a callback once for all valid implementations

In [callbacks.rts](https://github.com/bhouston/rattlescript/blob/main/examples/native/callbacks.rts), each call to `step` returns a `bigint` strictly greater than its argument. Two calls guarantee growth by at least two. Even with `--inline-calls`, the proof of `twice` cannot assume a fixed step size.

```text
function twice(step: IncreasingBigInt, n: bigint): bigint
  ensures result > n + 1n;
{
  return step(step(n));
}
```

Pass a named function such as `increment` or `addTen` as the first argument. RattleScript checks growth on every bigint input and points to the argument if that proof fails. An identity function fails with a counterexample. The callback body must be one return expression using the bigint parameter, bigint literals, parentheses, and `+`, `-` or `*`. Optional `ensures` clauses are allowed. Preconditions, captures, writes, calls, recursion and throws are unsupported.

The receiving function must be private, with one callback as its first parameter. Invoke it directly in executable code. The concrete callback must be declared in the same module. This keeps every argument site visible to the verifier. In TypeScript, use `import type { IncreasingBigInt } from '@rattlescript/core'`. The type alone checks only the function signature. Run RattleScript to check the contract.

## Pass a read-only context to a generic callback

[GrowingStep<T>](https://github.com/bhouston/rattlescript/blob/main/examples/native/growing-step.rts) adds a second argument to the callback. The same helper works with a bigint context and a fresh record containing one readonly bigint property.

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

Call `twiceWith(advance, n, { delta: d })` with a bigint literal or binding for `d`. The verifier checks growth for **every** context. Removing `+ 1n` fails for zero even if all current calls supply positive values. The context is opaque to the generic helper, which can only forward it unchanged. A callback can read the context and has an empty write set. Captures, mutation, arbitrary objects, preconditions and effectful context expressions are rejected. In TypeScript, import `GrowingStep` as a type from `@rattlescript/core`.
