---
title: Formal Verification of Ramda
sidebar_label: Ramda
---

# Formal Verification of Ramda

[Ramda](https://github.com/ramda/ramda) provides curried functions for working with collections and values. We verified contracts on **72 of 606 functions and methods**.

[Proof levels and contract strength](index.md#proof-levels-and-contract-strength) in the batch review of 72 study proofs

| Core | Under assumptions | Independent exact | Repeated exact | Loose | Undecided | Missing |
| ---: | ----------------: | ----------------: | -------------: | ----: | --------: | ------: |
|    0 |                72 |                33 |             15 |    17 |         7 |       0 |

## Run it yourself

```sh
git clone --branch verifyscript-contracts https://github.com/bhouston/ramda.git
cd ramda
npm ci
npm run verify
```

The batch review reproduced all 72 contract proofs.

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

## What else the contracts cover

The [forward](https://github.com/bhouston/ramda/blob/verifyscript-contracts/source/findIndex.js) and [backward](https://github.com/bhouston/ramda/blob/verifyscript-contracts/source/findLastIndex.js) index searches return −1 exactly when no element satisfies the predicate. Otherwise the result lies in bounds, satisfies the predicate and has no earlier or later match, respectively. The loop invariant records which part of the array the search has ruled out.

The proofs for `all`, `any`, the two value searches and the four `takeWhile` and `dropWhile` boundaries assume a pure, total predicate on integers. The [array reducer](https://github.com/bhouston/ramda/blob/verifyscript-contracts/source/internal/_arrayReduce.js) preserves the initial value for an empty array and applies the reducer in the expected order for a singleton. Using strict equality in the loop invariant let the accumulator change from positive to negative zero. A callback can distinguish them, so the proof uses `Object.is`.

[`uniqWith`](https://github.com/bhouston/ramda/blob/verifyscript-contracts/source/uniqWith.js) and [`differenceWith`](https://github.com/bhouston/ramda/blob/verifyscript-contracts/source/differenceWith.js) are checked for lists of numbers and a pure predicate. The callback of [`groupBy`](https://github.com/bhouston/ramda/blob/verifyscript-contracts/source/groupBy.js) appends exactly one item to its group.

Other checks cover arithmetic on binary64 numbers, comparison including `NaN`, boolean logic, conditional callback execution, composition order and index normalization. The index calculations for `insert` and `insertAll` stay in the closed interval from zero to the list length. The subsequent splice and concatenation remain unchecked.

[`vsc check --review`](../ai-agents.md#review-the-contract) finds that 48 of the 72 contracts allow only one result for each permitted input, and 15 of these repeat the body of the function. Another 15 allow more than one result for some input. The review gives no answer for the other 9.

## Why coverage stops here

Ramda passes most of its public functions directly to a curry wrapper, as in `_curry2(function add(a, b) { … })`. A contract [cannot stand on such an argument](https://github.com/bhouston/verifyscript/issues/2601), so the branch moves the function to a declaration of its own. The table counts what still stops a function after that move. Support for closures would extend coverage the most, because Ramda builds its curried functions, its compositions and many callbacks from them. Next come values of any type and objects with calculated keys. VerifyScript leaves out some older constructs on purpose, such as `this` in a function that is no class, `call`, `arguments` and arrays with holes.

The table lists all 534 functions that are not verified. Some have more than one blocker, and the table counts them once.

| Limitation                                                                                                                                                                    | Functions | Example         | Issue                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- | --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Functions inside other functions, and functions that return a function                                                                                                        | 245       | `always`        | [#491](https://github.com/bhouston/verifyscript/issues/491)                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `this` and `new` with a function that is no class, and methods on a prototype, as in the transducers                                                                          | 87        | `difference`    | [on purpose](../supported/older-javascript.md#this-outside-a-class)                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Calls of a function that is not verified for one of the other reasons, or that a curry wrapper returns                                                                        | 57        | `propEq`        | Follows from the other rows, [#491](https://github.com/bhouston/verifyscript/issues/491), [#2785](https://github.com/bhouston/verifyscript/issues/2785)                                                                                                                                                                                                                                                                                                                                                                |
| `call`, `apply`, `arguments`, `for...in` and `delete`                                                                                                                         | 46        | `type`          | [on purpose](../supported/older-javascript.md#call-apply-and-bind)                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Members, methods and types of a value that can be anything, and functions in a field of an object                                                                             | 26        | `clone`         | [#491](https://github.com/bhouston/verifyscript/issues/491), [#2460](https://github.com/bhouston/verifyscript/issues/2460), [#2495](https://github.com/bhouston/verifyscript/issues/2495), [#2645](https://github.com/bhouston/verifyscript/issues/2645), [#2750](https://github.com/bhouston/verifyscript/issues/2750)                                                                                                                                                                                                |
| Callbacks that receive or return any value, a pair or an array of functions, callbacks that call another callback, and `sort` with a comparator from the caller               | 18        | `count`         | [#491](https://github.com/bhouston/verifyscript/issues/491), [#2696](https://github.com/bhouston/verifyscript/issues/2696), [#2753](https://github.com/bhouston/verifyscript/issues/2753), [#2775](https://github.com/bhouston/verifyscript/issues/2775), [#2930](https://github.com/bhouston/verifyscript/issues/2930)                                                                                                                                                                                                |
| Objects with calculated keys: reading, building and returning them, `in` with a variable key, and a parameter that is a list or such an object                                | 15        | `invert`        | [#2195](https://github.com/bhouston/verifyscript/issues/2195), [#2620](https://github.com/bhouston/verifyscript/issues/2620), [#2651](https://github.com/bhouston/verifyscript/issues/2651), [#2782](https://github.com/bhouston/verifyscript/issues/2782), [#2827](https://github.com/bhouston/verifyscript/issues/2827), [#2840](https://github.com/bhouston/verifyscript/issues/2840), [#2841](https://github.com/bhouston/verifyscript/issues/2841)                                                                |
| Arrays of arrays as a result, an array variable that is assigned again, `concat`, `splice`, `indexOf` with a start position, and changes to a copy that another function made | 11        | `groupWith`     | [#2352](https://github.com/bhouston/verifyscript/issues/2352), [#2642](https://github.com/bhouston/verifyscript/issues/2642), [#2792](https://github.com/bhouston/verifyscript/issues/2792), [#2931](https://github.com/bhouston/verifyscript/issues/2931), [#2932](https://github.com/bhouston/verifyscript/issues/2932), [#2933](https://github.com/bhouston/verifyscript/issues/2933), [#2934](https://github.com/bhouston/verifyscript/issues/2934)                                                                |
| `Array(n)`, which makes an array with holes                                                                                                                                   | 11        | `zipWith`       | [on purpose](../supported/older-javascript.md#arrays-with-holes)                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Texts and patterns: `localeCompare`, the text of a function, the source of a regular expression, a match with `\|\|`, and `toISOString`                                       | 6         | `match`         | [#2572](https://github.com/bhouston/verifyscript/issues/2572), [#2590](https://github.com/bhouston/verifyscript/issues/2590), [#2813](https://github.com/bhouston/verifyscript/issues/2813), [#2835](https://github.com/bhouston/verifyscript/issues/2835), [#2844](https://github.com/bhouston/verifyscript/issues/2844), [#2935](https://github.com/bhouston/verifyscript/issues/2935), [#2936](https://github.com/bhouston/verifyscript/issues/2936), [#2937](https://github.com/bhouston/verifyscript/issues/2937) |
| Iterators, and `then` of a promise parameter                                                                                                                                  | 5         | `andThen`       | [#2769](https://github.com/bhouston/verifyscript/issues/2769), [#2867](https://github.com/bhouston/verifyscript/issues/2867)                                                                                                                                                                                                                                                                                                                                                                                           |
| `<` and `>` between values of any type, `typeof` as an argument, and `Object(x)`                                                                                              | 3         | `max`           | [#2938](https://github.com/bhouston/verifyscript/issues/2938), [#2939](https://github.com/bhouston/verifyscript/issues/2939), [#2940](https://github.com/bhouston/verifyscript/issues/2940)                                                                                                                                                                                                                                                                                                                            |
| Reads past the end of an array, and a loop that nothing proves to end                                                                                                         | 3         | `head`          | [on purpose](../supported/arrays.md#element-reads) for the reads, [on purpose](../supported/rejections.md#unsupported-loop) for the loop                                                                                                                                                                                                                                                                                                                                                                               |
| Quoted names in an object literal                                                                                                                                             | 1         | `_forceReduced` | [#2850](https://github.com/bhouston/verifyscript/issues/2850)                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

Other limitations narrow what the contracts say or cover:

- Most contracts cover numbers, texts or lists of numbers, although Ramda accepts any value there. Each proof covers every input that satisfies its types and preconditions.
- For functions that take a callback, the proof assumes that the callback changes nothing, always returns and gives the same result for the same arguments. Nothing checks that callers pass such a callback.
- The [map loop](https://github.com/bhouston/ramda/blob/verifyscript-contracts/source/internal/_map.js), `scan` and `zipWith` fill arrays preallocated by length. For a [preallocated local](../supported/older-javascript.md#arrays-with-holes), the check requires a `const` followed immediately by a `for` loop. The loop must initialize the full array in order and read only positions already filled.

## Scope

We reviewed the production functions in `source` and checked the scalar operations, predicate loops and index calculations that could be separated from dispatch. The branch moves function expressions and [nested callbacks](https://github.com/bhouston/verifyscript/issues/491) to named declarations, adds 12 helpers and expresses boolean exclusive-or as inequality of negations. The public functions retain their currying and dispatch wrappers. All 1,271 tests in the Ramda specification suite passed.

## Comparing check settings

The [configuration trial](https://github.com/bhouston/verifyscript/actions/runs/53258249073) verified 72 contracts in each of five runs on the same inputs. Modular checking kept each invocation in one batch. Assuming stable globals or no external aliases added no coverage. See [how to interpret these checks](index.md#comparing-check-settings).
