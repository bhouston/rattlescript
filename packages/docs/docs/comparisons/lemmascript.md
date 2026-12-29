---
sidebar_label: LemmaScript
---

# VerifyScript versus LemmaScript

[LemmaScript](https://github.com/midspiral/LemmaScript) reads [specifications in TypeScript comments](https://github.com/midspiral/LemmaScript/blob/main/SPEC.md) and generates code for Dafny or Lean. VerifyScript reads JSDoc comments in TypeScript and JavaScript and checks the function directly.

## Translate a function contract

### LemmaScript

In [LemmaScript’s specification syntax](https://github.com/midspiral/LemmaScript/blob/main/SPEC.md), `//@` introduces a clause and `\result` stands for the return value. Here a coupon can reduce the price to zero.

```ts
//@ requires price >= 0n && coupon >= 0n
//@ ensures \result >= 0n
//@ ensures coupon >= price ==> \result === 0n
export function discount(price: bigint, coupon: bigint): bigint {
  return coupon >= price ? 0n : price - coupon;
}
```

### VerifyScript

For a function that subtracts a coupon from a price, put the input requirements and the promised result in one comment.

```ts
/**
 * @requires price >= 0n && coupon >= 0n
 * @ensures result >= 0n
 * @ensures coupon < price || result === 0n
 */
export function discount(price: bigint, coupon: bigint): bigint {
  return coupon >= price ? 0n : price - coupon;
}
```

The first guarantee rules out negative prices. The second requires a zero price when the coupon covers the purchase. A function that always returns zero still passes both. The [full discount example](https://github.com/bhouston/verifyscript/blob/main/examples/discount.js) also specifies the price when the coupon is smaller.

For a loop, put [`@invariant` and `@decreases`](../loop-invariants.md) before it. For a fact used in several proofs, [define a lemma](../jsdoc.md#state-and-use-a-lemma). VerifyScript leaves the comments in your source and produces no Dafny or Lean proof file.
