---
sidebar_label: esverify
---

# VerifyScript and esverify

[esverify](https://github.com/levjj/esverify) can use a `spec` predicate to describe what a JavaScript callback accepts and returns. Its [`twice` example](https://github.com/levjj/esverify/blob/183b077/tests/higher-order.ts#L39-L68) applies the same callback twice.

## Check a callback contract

In VerifyScript, put the contract on a TypeScript function type. Use `bigint` here so each strict increase adds at least one.

```ts
/** @ensures result > x */
type Step = (x: bigint) => bigint;

/** @ensures result >= n + 2n */
function twice(step: Step, n: bigint): bigint {
  return step(step(n));
}

function increment(x: bigint): bigint {
  return x + 1n;
}

export function advance(n: bigint): bigint {
  return twice(increment, n);
}
```

VerifyScript checks that `increment` satisfies `Step` and that `twice` works for every permitted step. Adding ten also satisfies the contract. Returning `x` unchanged fails at the call to `twice`.

Keep the receiving function private and pass a named function from the same module. See the [callback rules](../vts/callbacks.md#define-your-own-callback-contract-in-typescript) for the supported expressions and restrictions on captured state.
