---
title: Formal Verification of Underscore
sidebar_label: Underscore
---

# Formal Verification of Underscore

[Underscore](https://github.com/jashkenas/underscore) provides collection operations and utility functions. We used VerifyScript to formally check contracts on **7 functions and methods** and found **2 bugs**.

## Run it yourself

Check out the branch and run the verification:

```sh
git clone --branch verifyscript-case-study https://github.com/bhouston/underscore.git
cd underscore
npm ci
npm run verify
```

## Example contract

[`isObject`](https://github.com/bhouston/underscore/blob/verifyscript-case-study/modules/isObject.js) includes functions and excludes `null`, even though JavaScript reports `typeof null` as `"object"`.

```js
/**
 * @param {unknown} obj
 * @returns {boolean}
 * @ensures result === (typeof obj === "function" || (obj !== null && typeof obj === "object"))
 */
```

[`isNull`](https://github.com/bhouston/underscore/blob/verifyscript-case-study/modules/isNull.js) recognizes exactly `null`. [`identity`](https://github.com/bhouston/underscore/blob/verifyscript-case-study/modules/identity.js) returns its input string unchanged.

[`isUndefined`](https://github.com/bhouston/underscore/blob/verifyscript-case-study/modules/isUndefined.js) recognizes exactly `undefined`. [`isElement`](https://github.com/bhouston/underscore/blob/verifyscript-case-study/modules/isElement.js) takes an object with a numeric `nodeType`, `null` or `undefined`, and is true exactly if `nodeType` is 1.

[`tap`](https://github.com/bhouston/underscore/blob/verifyscript-case-study/modules/tap.js) preserves its integer argument when passed a pure integer callback. [`random`](https://github.com/bhouston/underscore/blob/verifyscript-case-study/modules/random.js) stays in the inclusive interval from 0 to 1 when those endpoints are supplied. This checks a two-outcome range. It makes no claim about the distribution. The same bounds can be proved for other fixed endpoints, such as 1 and 6. For variable endpoints, the solver reaches its resource limit ([#2280](https://github.com/bhouston/verifyscript/issues/2280), [#2392](https://github.com/bhouston/verifyscript/issues/2392)).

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

The next value, 9,007,199,254,740,989, is still below the exclusive stop. [`range`](https://github.com/bhouston/underscore/blob/verifyscript-case-study/modules/range.js) calculates the output length before filling the array. The difference between stop and start rounds down to exactly twice the step, so the loop runs twice instead of three times.

### A backward search for NaN crosses its starting boundary

```js
import lastIndexOf from './modules/lastIndexOf.js';
lastIndexOf([NaN, 0, 0], NaN, -5); // 0, expected -1
lastIndexOf([1, 0, 0], 1, -5); // -1
```

In both cases the backward search starts before the first element. [The search helper](https://github.com/bhouston/underscore/blob/verifyscript-case-study/modules/_createIndexFinder.js) computes an exclusive end of −1. Its ordinary loop skips the search. Its `NaN` path passes that end to `slice`, which interprets −1 relative to the end of the array and includes the first two elements.

We reproduced both results in Node while checking boundary cases. They fall outside the verified functions.

## Why coverage stops here

The `identity` proof covers strings and the `tap` proof covers integers. Both functions accept more types at runtime. The callback in `tap` must terminate, leave state unchanged and return the same result for the same argument. General iteratees can depend on captured state ([#491](https://github.com/bhouston/verifyscript/issues/491)).
