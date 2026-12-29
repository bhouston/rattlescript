---
sidebar_label: LemmaScript
---

# VerifyScript versus LemmaScript

[LemmaScript](https://github.com/midspiral/LemmaScript) reads [specifications in TypeScript comments](https://github.com/midspiral/LemmaScript/blob/main/SPEC.md) and generates code for Dafny or Lean, and this page writes the same function contract in both tools.

## Translate a function contract

### LemmaScript

`//@` introduces a clause and `\result` stands for the return value. Here a coupon can reduce the price to zero.

```ts
//@ requires price >= 0n && coupon >= 0n
//@ ensures \result >= 0n
//@ ensures coupon >= price ==> \result === 0n
export function discount(price: bigint, coupon: bigint): bigint {
  return coupon >= price ? 0n : price - coupon;
}
```

### VerifyScript

Put the input requirements and the promised result in one JSDoc comment.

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

## What carries over

Clauses carry over one for one. For a loop, put [`@invariant` and `@decreases`](../loop-invariants.md) before it. For a fact used in several proofs, [define a lemma](../jsdoc.md#state-and-use-a-lemma). VerifyScript checks the function directly and produces no Dafny or Lean proof file.
