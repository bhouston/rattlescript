---
sidebar_label: esverify
---

# VerifyScript versus esverify

[esverify](https://github.com/levjj/esverify) can use a `spec` predicate to describe what a JavaScript callback accepts and returns. Its [`twice` example](https://github.com/levjj/esverify/blob/183b077/tests/higher-order.ts#L39-L68) applies the same callback twice.

## Check a callback contract

### esverify

The first predicate in `spec` describes an input the callback must accept. The second relates that input to the callback’s result. Requiring an integer result means it can go straight back into the next call.

```js
function twice(step, start) {
  requires(Number.isInteger(start));
  requires(
    spec(
      step,
      (a) => Number.isInteger(a),
      (a, b) => Number.isInteger(b) && b > a,
    ),
  );
  ensures((end) => end >= start + 2);
  return step(step(start));
}
```

### VerifyScript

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
