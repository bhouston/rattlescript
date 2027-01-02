---
title: Formal Verification of Ramda
sidebar_label: Ramda
---

# Formal Verification of Ramda

[Ramda](https://github.com/ramda/ramda) provides curried functions for working with collections and values. We used VerifyScript to formally check contracts on **72 functions and methods** and found **2 bugs**.

## Run it yourself

Check out the branch and run the verification:

```sh
git clone --branch verifyscript-case-study https://github.com/bhouston/ramda.git
cd ramda
npm ci
npm run verify
```

## Example contract

[`_nth`](https://github.com/bhouston/ramda/blob/verifyscript-case-study/source/internal/_nth.js) counts negative offsets from the end. For a read-only array of integers the contract accepts exactly the offsets that select an element.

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

The [`_objectIs` fallback](https://github.com/bhouston/ramda/blob/verifyscript-case-study/source/internal/_objectIs.js) agrees with `Object.is` on binary64 numbers, including `NaN` and signed zero. [`_identity`](https://github.com/bhouston/ramda/blob/verifyscript-case-study/source/internal/_identity.js) preserves strings. The checks exclude the currying wrappers, dispatch to user methods and calls outside these input types.

## Bugs found

| Bug                                                                                                                          | Affected                                                                                                                                                                              |
| ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A large modulus changes the remainder.** `mathMod(2, Number.MAX_SAFE_INTEGER)` returns 1.                                  | `mathMod`                                                                                                                                                                             |
| **An object without `hasOwnProperty` throws.** This includes the result of `querystring.parse` when it has a `length` field. | `ap`, `chain`, `collectBy`, `count`, `countBy`, `flatten`, `flow`, `groupBy`, `indexBy`, `into`, `mean`, `product`, `reduce`, `reduceBy`, `reduceWhile`, `sum`, `transduce`, `unnest` |

### A large modulus changes a small remainder

For positive integers smaller than the modulus, [`mathMod`](https://github.com/bhouston/ramda/blob/verifyscript-case-study/source/mathMod.js) should return the dividend. Running the production code in Node gives a counterexample with two safe integers.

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

The [reduction dispatcher](https://github.com/bhouston/ramda/blob/verifyscript-case-study/source/internal/_createReduce.js) checks whether the input looks like an array before using its iterator. [`_isArrayLike`](https://github.com/bhouston/ramda/blob/verifyscript-case-study/source/internal/_isArrayLike.js) calls `x.hasOwnProperty(0)` directly. The object has a length, an indexed value and an iterator, but inherits no such method. Summing its values should give 42.

Both findings came from running boundary cases during the study. The [remainder helper](https://github.com/bhouston/ramda/blob/verifyscript-case-study/source/mathMod.js) has a narrower proof. For a safe integer dividend and a positive modulus at most 4,503,599,627,370,495, the result is nonnegative and strictly below the modulus. At this bound even the intermediate addition stays within the safe integer range.

## Why coverage stops here

Ramda wraps many functions in a currying helper. The scalar proofs leave dispatch and captured arguments outside the check, as in `always` ([#491](https://github.com/bhouston/verifyscript/issues/491)). In `max`, operands can also have different types, so ordering depends on JavaScript’s comparison rules ([#2940](https://github.com/bhouston/verifyscript/issues/2940)). The checked callbacks must terminate, have no side effects and return the same result for the same inputs.
