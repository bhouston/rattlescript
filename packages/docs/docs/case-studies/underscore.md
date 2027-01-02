---
title: Formal Verification of Underscore
sidebar_label: Underscore
---

# Formal Verification of Underscore

[Underscore](https://github.com/jashkenas/underscore) provides collection operations and utility functions. We verified contracts on **7 of 193 functions and methods**.

[Proof levels and contract strength](index.md#proof-levels-and-contract-strength) in the batch review of 7 study proofs

| Core | Under assumptions | Independent exact | Repeated exact | Loose | Undecided | Missing |
| ---: | ----------------: | ----------------: | -------------: | ----: | --------: | ------: |
|    0 |                 7 |                 3 |              3 |     1 |         0 |       0 |

## Run it yourself

```sh
git clone --branch verifyscript-contracts https://github.com/bhouston/underscore.git
cd underscore
npm ci
npm run verify
```

The batch review reproduced all 7 contract proofs.

## Example contract

[`isObject`](https://github.com/bhouston/underscore/blob/verifyscript-contracts/modules/isObject.js) includes functions and excludes `null`, even though JavaScript reports `typeof null` as `"object"`.

```js
/**
 * @param {unknown} obj
 * @returns {boolean}
 * @ensures result === (typeof obj === "function" || (obj !== null && typeof obj === "object"))
 */
```

[`isNull`](https://github.com/bhouston/underscore/blob/verifyscript-contracts/modules/isNull.js) recognizes exactly `null`. [`identity`](https://github.com/bhouston/underscore/blob/verifyscript-contracts/modules/identity.js) returns its input string unchanged.

[`isUndefined`](https://github.com/bhouston/underscore/blob/verifyscript-contracts/modules/isUndefined.js) recognizes exactly `undefined`. [`isElement`](https://github.com/bhouston/underscore/blob/verifyscript-contracts/modules/isElement.js) takes an object with a numeric `nodeType`, `null` or `undefined`, and is true exactly if `nodeType` is 1.

[`tap`](https://github.com/bhouston/underscore/blob/verifyscript-contracts/modules/tap.js) preserves its integer argument when passed a pure integer callback. [`random`](https://github.com/bhouston/underscore/blob/verifyscript-contracts/modules/random.js) stays in the inclusive interval from 0 to 1 when those endpoints are supplied. This checks a two-outcome range. It makes no claim about the distribution. The same bounds can be proved for other fixed endpoints, such as 1 and 6. For variable endpoints, the solver reaches its resource limit ([#2280](https://github.com/bhouston/verifyscript/issues/2280), [#2392](https://github.com/bhouston/verifyscript/issues/2392)).

## Bugs found

| Bug                                                                                                      | Affected      |
| -------------------------------------------------------------------------------------------------------- | ------------- |
| **The last value of a range is dropped.** Near the safe integer limit the length is rounded down.        | `range`       |
| **A search for `NaN` ignores its start.** A negative start before the first element still finds a match. | `lastIndexOf` |

### Range drops a value near the safe integer limit

```js
import range from './modules/range.js';
const a = Number.MAX_SAFE_INTEGER;
range(-a, a - 1, a - 1); // [-9007199254740991, -1]
```

The next value, 9,007,199,254,740,989, is still below the exclusive stop. [`range`](https://github.com/bhouston/underscore/blob/verifyscript-contracts/modules/range.js) calculates the output length before filling the array. The difference between stop and start rounds down to exactly twice the step, so the loop runs twice instead of three times.

### A backward search for NaN crosses its starting boundary

```js
import lastIndexOf from './modules/lastIndexOf.js';
lastIndexOf([NaN, 0, 0], NaN, -5); // 0, expected -1
lastIndexOf([1, 0, 0], 1, -5); // -1
```

In both cases the backward search starts before the first element. [The search helper](https://github.com/bhouston/underscore/blob/verifyscript-contracts/modules/_createIndexFinder.js) computes an exclusive end of −1. Its ordinary loop skips the search. Its `NaN` path passes that end to `slice`, which interprets −1 relative to the end of the array and includes the first two elements.

We reproduced both results in Node while checking boundary cases. They fall outside the verified functions.

## Why coverage stops here

Underscore is written in an older style of JavaScript. Its functions accept lists, dictionaries and single values, and turn an iteratee that is a function, a path or an object into a function at run time. Many functions exist only as the result of another function. Support for closures would extend coverage the most. VerifyScript leaves out some older constructs on purpose, such as `arguments` and `this` in a function that is no class.

The table lists all 186 functions that are not verified. Some have more than one blocker, and the table counts them once.

| Limitation                                                                                                                | Functions | Example      | Issue                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------------------------------------------------------------------------------------------------------- | --------- | ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Functions that return a function, and callbacks inside another function                                                   | 94        | `constant`   | [#491](https://github.com/bhouston/verifyscript/issues/491), [#2672](https://github.com/bhouston/verifyscript/issues/2672), [#2754](https://github.com/bhouston/verifyscript/issues/2754)                                                                                                                                                                                                                                                                                                                              |
| Functions that are an argument of a call at the top level, or a part of a condition                                       | 17        | `difference` | [#2601](https://github.com/bhouston/verifyscript/issues/2601), [#2826](https://github.com/bhouston/verifyscript/issues/2826)                                                                                                                                                                                                                                                                                                                                                                                           |
| A callback that is optional, replaced by the result of a call or called with unknown values                               | 14        | `every`      | [#491](https://github.com/bhouston/verifyscript/issues/491), [#2243](https://github.com/bhouston/verifyscript/issues/2243), [#2753](https://github.com/bhouston/verifyscript/issues/2753), [#2755](https://github.com/bhouston/verifyscript/issues/2755)                                                                                                                                                                                                                                                               |
| Calls of a function that is not verified for one of the other reasons                                                     | 13        | `pluck`      | Follows from the other rows                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `call`, `apply`, `arguments` and `for...in`                                                                               | 12        | `initial`    | [On purpose](../supported/older-javascript.md#call-apply-and-bind)                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Values of several kinds: a list or a dictionary, an element or a list, nested lists, buffers and fields of unknown values | 8         | `first`      | [#2140](https://github.com/bhouston/verifyscript/issues/2140), [#2277](https://github.com/bhouston/verifyscript/issues/2277), [#2280](https://github.com/bhouston/verifyscript/issues/2280), [#2392](https://github.com/bhouston/verifyscript/issues/2392), [#2460](https://github.com/bhouston/verifyscript/issues/2460), [#2679](https://github.com/bhouston/verifyscript/issues/2679), [#2782](https://github.com/bhouston/verifyscript/issues/2782), [#2906](https://github.com/bhouston/verifyscript/issues/2906) |
| `this` and `new` with a function that is no class, and methods on a prototype                                             | 7         | `chain`      | [On purpose](../supported/older-javascript.md#this-outside-a-class)                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Objects with calculated keys: reading, changing and returning them, and `in` with a variable key                          | 7         | `invert`     | [#2195](https://github.com/bhouston/verifyscript/issues/2195), [#2460](https://github.com/bhouston/verifyscript/issues/2460), [#2620](https://github.com/bhouston/verifyscript/issues/2620), [#2651](https://github.com/bhouston/verifyscript/issues/2651), [#2750](https://github.com/bhouston/verifyscript/issues/2750), [#2840](https://github.com/bhouston/verifyscript/issues/2840), [#2841](https://github.com/bhouston/verifyscript/issues/2841)                                                                |
| An array of a given length in a `var`, filled with pairs, or filled by a loop that changes two variables                  | 6         | `range`      | [#2531](https://github.com/bhouston/verifyscript/issues/2531), [#2968](https://github.com/bhouston/verifyscript/issues/2968), [#2969](https://github.com/bhouston/verifyscript/issues/2969)                                                                                                                                                                                                                                                                                                                            |
| Module constants that hold a built-in function, a member of a prototype or the test for a built-in class                  | 4         | `isNaN`      | [#2842](https://github.com/bhouston/verifyscript/issues/2842), [#2970](https://github.com/bhouston/verifyscript/issues/2970)                                                                                                                                                                                                                                                                                                                                                                                           |
| A top-level `var` that is assigned again or holds a table                                                                 | 3         | `uniqueId`   | [On purpose](../supported/statements.md#variables-declared-with-var)                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| A function that returns nothing                                                                                           | 1         | `noop`       | [#2668](https://github.com/bhouston/verifyscript/issues/2668)                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

Other limitations narrow what the contracts cover:

- `identity` is verified for strings and `tap` for integers. Underscore accepts any value in both.
- For `tap`, the proof assumes that the callback changes nothing, always returns and gives the same result for the same argument.

[`vsc check --review`](../ai-agents.md#review-the-contract) finds that 6 of the 7 contracts allow only one result for each permitted input, and 3 of these repeat the body of the function. One more allows more than one result for some input.

## Comparing check settings

The [configuration trial](https://github.com/bhouston/verifyscript/actions/runs/53258249073) verified 7 contracts in each of five runs on the same inputs. Modular checking kept each invocation in one batch. Assuming stable globals or no external aliases added no coverage. See [how to interpret these checks](index.md#comparing-check-settings).
