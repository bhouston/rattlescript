---
title: Formal Verification of Axios
sidebar_label: Axios
---

# Formal Verification of Axios

[Axios](https://github.com/axios/axios) is an HTTP client for browsers and Node.js. We used VerifyScript to formally check contracts on **43 functions and methods** and found **0 bugs**.

## Run it yourself

Check out the branch and run the verification:

```sh
git clone --branch verifyscript-case-study https://github.com/bhouston/axios.git
cd axios
npm ci
npm run verify
```

## Example contract

[`stripBOM`](https://github.com/bhouston/axios/blob/verifyscript-case-study/lib/utils.js) removes one leading byte order mark from a nonempty string and otherwise preserves the entire string.

```js
/**
 * @param {string} content
 * @returns {string}
 * @requires content.length > 0
 * @ensures implies(content.charCodeAt(0) === 0xfeff, result === content.slice(1))
 * @ensures implies(content.charCodeAt(0) !== 0xfeff, result === content)
 */
```

The same file defines `endsWith`. Given an integer end position between zero and the string length inclusive, an empty suffix always matches. A successful match requires enough space before that position for the suffix. These bounds leave the actual characters of nonempty matches unchecked.

The `isBoolean` and `isObject` contracts check primitive boolean detection and the exclusion of `null` from objects.

## Bugs found

We found no bugs in the checked behavior. An empty input to `stripBOM` prompted a verifier diagnostic because `charCodeAt(0)` yields `NaN`. Running the helper with that input returns the empty string unchanged. The comparison against the byte order mark simply fails.

## Why coverage stops here

The HTTP adapter uses callbacks that close over request state, as in `dispatchHttpRequest` ([#491](https://github.com/bhouston/verifyscript/issues/491)). The proxy and interceptor helpers check individual decisions. The elapsed-time proof assumes a clock that returns finite values and has no side effects. The `toFiniteNumber` contract requires a supplied finite default.
