---
title: Verifying Ramda with VerifyScript
sidebar_label: Ramda
---

# Verifying Ramda with VerifyScript

[Ramda](https://github.com/ramda/ramda) provides curried functions for working with collections and values. We verified contracts on **54 of 606 functions and methods**.

## Bugs found

| Bug                                                                                                                          | Affected                                                                                                                                                                              |
| ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A large modulus changes the remainder.** `mathMod(2, Number.MAX_SAFE_INTEGER)` returns 1.                                  | `mathMod`                                                                                                                                                                             |
| **An object without `hasOwnProperty` throws.** This includes the result of `querystring.parse` when it has a `length` field. | `ap`, `chain`, `collectBy`, `count`, `countBy`, `flatten`, `flow`, `groupBy`, `indexBy`, `into`, `mean`, `product`, `reduce`, `reduceBy`, `reduceWhile`, `sum`, `transduce`, `unnest` |

### A large modulus changes a small remainder

For positive integers smaller than the modulus, [`mathMod`](https://github.com/bhouston/ramda/blob/verifyscript-contracts/source/mathMod.js) should return the dividend. Running the production code in Node gives a counterexample with two safe integers.

```js
import mathMod from './source/mathMod.js';
mathMod(2, Number.MAX_SAFE_INTEGER); // 1, expected 2
```

The formula `((m % p) + p) % p` adds the modulus even when the first remainder is positive. The exact sum is 9,007,199,254,740,993. Binary64 rounds it down by one before the final remainder operation.

### Reduction can throw before reading the iterator

```js
import reduce from './source/reduce.js';
const values = Object.assign(Object.create(null), {
  0: 42,
  length: 1,
  *[Symbol.iterator]() {
    yield 42;
  },
});
reduce((sum, n) => sum + n, 0, values); // TypeError
```

The [reduction dispatcher](https://github.com/bhouston/ramda/blob/verifyscript-contracts/source/internal/_createReduce.js) checks whether the input looks like an array before using its iterator. [`_isArrayLike`](https://github.com/bhouston/ramda/blob/verifyscript-contracts/source/internal/_isArrayLike.js) calls `x.hasOwnProperty(0)` directly. The object has a length, an indexed value and an iterator, but inherits no such method. Summing its values should give 42.

Both findings came from running boundary cases during the study. The [remainder helper](https://github.com/bhouston/ramda/blob/verifyscript-contracts/source/mathMod.js) has a narrower proof. For a safe integer dividend and a positive modulus at most 4,503,599,627,370,495, the result is nonnegative and strictly below the modulus. At this bound even the intermediate addition stays within the safe integer range.

## Example contract

[`_nth`](https://github.com/bhouston/ramda/blob/verifyscript-contracts/source/internal/_nth.js) counts negative offsets from the end. For a read-only array of integers the contract accepts exactly the offsets that select an element.

```js
/**
 * @param {int} offset
 * @param {readonly int[]} list
 * @returns {int}
 * @requires -list.length <= offset && offset < list.length
 * @ensures implies(offset < 0, result === list[list.length + offset])
 * @ensures implies(offset >= 0, result === list[offset])
 */
```

The [`_objectIs` fallback](https://github.com/bhouston/ramda/blob/verifyscript-contracts/source/internal/_objectIs.js) agrees with `Object.is` on binary64 numbers, including `NaN` and signed zero. [`_identity`](https://github.com/bhouston/ramda/blob/verifyscript-contracts/source/internal/_identity.js) preserves strings. The checks exclude the currying wrappers, dispatch to user methods and calls outside these input types.

## What else the contracts cover

The [forward](https://github.com/bhouston/ramda/blob/verifyscript-contracts/source/findIndex.js) and [backward](https://github.com/bhouston/ramda/blob/verifyscript-contracts/source/findLastIndex.js) index searches return −1 exactly when no element satisfies the predicate. Otherwise the result lies in bounds, satisfies the predicate and has no earlier or later match, respectively. The loop invariant records which part of the array the search has ruled out.

The proofs for `all`, `any`, the two value searches and the four `takeWhile` and `dropWhile` boundaries assume a pure, total predicate on integers. The [array reducer](https://github.com/bhouston/ramda/blob/verifyscript-contracts/source/internal/_arrayReduce.js) preserves the initial value for an empty array and applies the reducer in the expected order for a singleton. Using strict equality in the loop invariant let the accumulator change from positive to negative zero. A callback can distinguish them, so the proof uses `Object.is`.

Other checks cover arithmetic on binary64 numbers, comparison including `NaN`, boolean logic, conditional callback execution, composition order and index normalization. The index calculations for `insert` and `insertAll` stay in the closed interval from zero to the list length. The subsequent splice and concatenation remain unchecked.

[`vsc check --review`](../ai-agents.md#review-the-contract) finds that 39 of the 54 contracts allow only one result for each permitted input, and 10 of these repeat the body of the function. Another 11 allow more than one result for some input. The review gives no answer for the other 4.

## Scope and limits

We reviewed the production functions in `source` and checked the scalar operations, predicate loops and index calculations that could be separated from dispatch. The branch moves anonymous and [nested callbacks](https://github.com/bhouston/verifyscript/issues/491) to named declarations, adds 12 helpers and expresses boolean exclusive-or as inequality of negations. The public functions retain their currying and dispatch wrappers. All 1,271 tests in the Ramda specification suite passed.

The [map loop](https://github.com/bhouston/ramda/blob/verifyscript-contracts/source/internal/_map.js), `scan` and `zipWith` fill arrays preallocated by length. For a [preallocated local](../supported/older-javascript.md#arrays-with-holes), the check requires a `const` followed immediately by a `for` loop. The loop must initialize the full array in order and read only positions already filled. The study does not count these three routines as verified. Dynamic method dispatch, iterator protocols and mutable transducer state also limit coverage.

## Run it yourself

From the [Ramda study branch](https://github.com/bhouston/ramda/tree/verifyscript-contracts), run the [complete file list](https://github.com/bhouston/ramda/blob/verifyscript-contracts/verify-study.sh) with the VerifyScript CLI on your path.

```sh
sh verify-study.sh
```
