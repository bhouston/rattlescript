---
title: Verifying Underscore with VerifyScript
sidebar_label: Underscore
---

# Verifying Underscore with VerifyScript

[Underscore](https://github.com/jashkenas/underscore) provides collection operations and utility functions. We verified contracts on **6 of 193 functions and methods**.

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

The [`isUndefined` study code](https://github.com/bhouston/underscore/blob/verifyscript-contracts/modules/isUndefined.js) compares against `undefined`. The original comparison against `void 0` stops at an unsupported expression ([#1495](https://github.com/bhouston/verifyscript/issues/1495)). We compared the two implementations on 11 inputs including `null`, `NaN` and `undefined`.

[`tap`](https://github.com/bhouston/underscore/blob/verifyscript-contracts/modules/tap.js) preserves its integer argument when passed a pure integer callback. [`random`](https://github.com/bhouston/underscore/blob/verifyscript-contracts/modules/random.js) stays in the inclusive interval from 0 to 1 when those endpoints are supplied. This checks a two-outcome range. It makes no claim about the distribution. The inclusive bound for endpoints 1 and 6 exhausted the solver budget.

## Limits to further coverage

We scanned all 193 function bodies in `modules`, including 108 named top-level candidates, and tried contracts on 24 functions. The [`isElement` predicate](https://github.com/bhouston/underscore/blob/verifyscript-contracts/modules/isElement.js) tests the truthiness of its argument before reading `nodeType`. Even a required record type cannot currently pass that guard ([#1496](https://github.com/bhouston/verifyscript/issues/1496)). The slicing helpers `initial` and `rest` use [`_setup.js`](https://github.com/bhouston/underscore/blob/verifyscript-contracts/modules/_setup.js), whose dynamic `Function` constructor blocks verification. In `range`, renaming a local that shadows the function still leaves an unsupported `Array(length)` allocation. Factory functions such as `constant` return closures outside the supported result types.

[`vsc check --review`](../ai-agents.md#review-the-contract) finds that 5 of the 6 contracts allow only one result for each permitted input, and 3 of these repeat the body of the function. One more allows more than one result for some input.

## Run it yourself

From the [Underscore study branch](https://github.com/bhouston/underscore/tree/verifyscript-contracts), run the following with the VerifyScript CLI on your path.

```sh
vsc check --isolated modules/identity.js modules/isNull.js modules/isObject.js \
  modules/isUndefined.js modules/random.js modules/tap.js
```
