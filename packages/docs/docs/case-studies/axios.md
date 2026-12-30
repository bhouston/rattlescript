---
title: Verifying Axios with VerifyScript
sidebar_label: Axios
---

# Verifying Axios with VerifyScript

[Axios](https://github.com/axios/axios) is an HTTP client for browsers and Node.js. We verified contracts on **33 of 599 functions and methods**.

## Bugs found

We found no bugs in the checked behavior. An empty input to `stripBOM` prompted a verifier diagnostic because `charCodeAt(0)` yields `NaN`. Running the helper with that input returns the empty string unchanged. The comparison against the byte order mark simply fails.

## Example contract

[`stripBOM`](https://github.com/bhouston/axios/blob/verifyscript-contracts/lib/utils.js) removes one leading byte order mark from a nonempty string and otherwise preserves the entire string.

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

## Data URLs and byte counts

Nine [data URL helpers](https://github.com/bhouston/axios/blob/verifyscript-contracts/lib/helpers/estimateDataURLDecodedBytes.js) cover hexadecimal and Base64 classification, digit conversion and length estimates. A successful percent-byte check proves the next two characters exist and are hexadecimal digits. The conversion then returns a value between 0 and 15. For whole groups of four significant Base64 characters the computed length is exactly three bytes per group.

The estimates for percent-decoded Base64 and its buffer allocation both stay between zero and the encoded string length for inputs of at most 536,870,911 UTF-16 code units. Loop invariants relate the counts to the current position in the input. These bounds do not prove agreement with a decoder on every malformed string.

## Additional checks and limits

We scanned the production `lib` tree and tried contracts on more than 50 functions. The checks include header trimming, quoted string length, nullish interceptor lists, nonnegative elapsed time with a pure finite clock, URL predicates and necessary conditions on the first two bytes of a [zlib header](https://github.com/bhouston/axios/blob/verifyscript-contracts/lib/helpers/ZlibHeaderTransformStream.js). Network effects remain outside the proofs.

For `toFiniteNumber` the fork stores the coerced value in a local because an assignment inside a call is unsupported ([#1499](https://github.com/bhouston/verifyscript/issues/1499)). We compared both versions in Node on 20 inputs. Given binary64 numbers and a finite default, the helper preserves a finite input and returns the default for `NaN` and infinities. This contract requires a supplied default.

The [query encoder](https://github.com/bhouston/axios/blob/verifyscript-contracts/lib/helpers/buildURL.js) preserves the empty string. A stronger contract for a single space produces an abstract model with two plus signs. Running the reduced example gives one plus sign ([#1500](https://github.com/bhouston/verifyscript/issues/1500)). The truthiness guard in `isReactNativeBlob` also blocks a record contract ([#1496](https://github.com/bhouston/verifyscript/issues/1496)).

[`vsc check --review`](../ai-agents.md#review-the-contract) finds that 13 of the 33 contracts allow only one result for each permitted input, and 2 of these repeat the body of the function. Another 18 allow more than one result for some input. The review gives no answer for the other 2.

## Run it yourself

From the [Axios study branch](https://github.com/bhouston/axios/tree/verifyscript-contracts), run the [full verification command](https://github.com/bhouston/axios/blob/verifyscript-contracts/VERIFYSCRIPT.md) with the VerifyScript CLI on your path. To check the example alone, run `vsc check --isolated lib/utils.js`.
