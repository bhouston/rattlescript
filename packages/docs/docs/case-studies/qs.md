---
title: Formal Verification of qs
sidebar_label: qs
---

# Formal Verification of qs

[qs](https://github.com/ljharb/qs) parses and creates query strings with nested objects and arrays. We used VerifyScript to formally check contracts on **30 functions and methods** and found **3 bugs**.

## Run it yourself

Check out the branch and run the verification:

```sh
git clone --branch verifyscript-case-study https://github.com/bhouston/qs.git
cd qs
npm install
npm run verify
```

## Example contract

qs supports brackets inside a key, as in `a[b[c]]`. [`findClosingBracket`](https://github.com/bhouston/qs/blob/verifyscript-case-study/lib/parse.js) finds the bracket that closes a group:

```js
/**
 * @param {string} key
 * @param {int} open
 * @returns {int}
 * @requires 0 <= open && open < key.length
 * @ensures range: result === -1 || (open < result && result < key.length)
 * @ensures bracket: result === -1 || key.charCodeAt(result) === 93
 * @ensures direct: implies(open + 1 < key.length && key.charCodeAt(open + 1) === 93, result === open + 1)
 * @ensures unclosed: implies(forall(open + 1, key.length, (i) => key.charCodeAt(i) !== 93), result === -1)
 * @ensures flat: implies(result > 0 && forall(open + 1, result, (i) => key.charCodeAt(i) !== 91), forall(open + 1, result, (i) => key.charCodeAt(i) !== 93))
 */
```

The result is `-1` or the position of a `]` after `open`. A bracket that closes at once is found, and a group without any `]` is never closed. If the group has no nested brackets, the result is the first `]`. The contract does not describe how nested brackets are balanced.

## Bugs found

| Bug                                                                                                                                                              | Affected |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| **A large `parameterLimit` drops parameters.** With `parameterLimit: Number.MAX_SAFE_INTEGER` and `throwOnLimitExceeded: true`, `a=1&b=2` gives an empty object. | `parse`  |
| **A value at a very large index is overwritten.** `a[9007199254740992]=x&a=y` loses `x`, with the default options.                                               | `parse`  |
| **A value at a very large index disappears when `arrayLimit` is `Infinity`.** `a[4294967295]=x` gives an empty array.                                            | `parse`  |

The first bug needs an unusual option and affects ordinary queries. The other two need an extreme index in the query.

### A large parameter limit drops parameters

**The contract.** `getSplitLimit` calculates how many parts `String.prototype.split` may return. `split` takes its limit modulo 4,294,967,296, so the contract promises a result below that number. The documentation describes `parameterLimit` as the maximum number of parameters to parse.

**The error.** VerifyScript finds a counterexample with a limit of 68,719,476,737. With `throwOnLimitExceeded`, qs asks `split` for one part more than the limit, and `Number.MAX_SAFE_INTEGER + 1` becomes 0:

```js
qs.parse('a=1&b=2', { parameterLimit: Number.MAX_SAFE_INTEGER, throwOnLimitExceeded: true });
// {}
qs.parse('a=1&b=2', { parameterLimit: 4294967296 });
// {}
qs.parse('a=1&b=2', { parameterLimit: 4294967297 });
// { a: '1' }
```

**The correct behavior.** All three calls return `{ a: '1', b: '2' }`, as they do with `parameterLimit: Infinity`. A query with two parameters is far below each limit.

### A value at a very large index is overwritten

**The contract.** An array with an index above `arrayLimit` is stored as an object, and `indexAfter` gives the key for the next value. The contract promises that this key is greater than every index in use. The documentation says that the object still holds every element.

**The error.** VerifyScript finds a counterexample for `maxIndex + 1`. From 9,007,199,254,740,992 (2<sup>53</sup>), adding one can give the same number, so the next value gets a key that is already in use:

```js
qs.parse('a[9007199254740992]=x&a=y');
// { a: { '9007199254740992': 'y' } }
qs.parse('a[1000]=x&a=y');
// { a: { '1000': 'x', '1001': 'y' } }
```

**The correct behavior.** The result contains both `x` and `y`, as it does for the index 1000.

### A value at a very large index disappears without an array limit

**The contract.** `fitsInArray` decides whether a value goes into an array or into an object. The largest index of a JavaScript array is 4,294,967,294, so the contract promises that every accepted index is at most that number.

**The error.** VerifyScript finds a counterexample with a larger index and a larger `arrayLimit`. qs then sets a property that is not an element of the array, and the step that removes empty places drops it:

```js
qs.parse('a[4294967295]=x', { arrayLimit: Infinity });
// { a: [] }
qs.parse('a[4294967295]=x', { arrayLimit: 4294967294 });
// { a: { '4294967295': 'x' } }
```

**The correct behavior.** The result is an object with the key `4294967295`, as in the second call. The documentation says that `arrayLimit` never truncates the input.

## Suspected bugs

| Suspected bug                                                                                                                                                                       | Affected | Why we are not sure                                                                |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ---------------------------------------------------------------------------------- |
| **A negative `parameterLimit` turns the limit off.** With `parameterLimit: -1`, `a=1&b=2` gives both parameters. With `throwOnLimitExceeded: true`, the same limit throws an error. | `parse`  | The documentation does not say what a negative limit means, and no test covers it. |

## Why coverage stops here

Nested helpers such as `encodeKey` and returned functions such as `encodeKeysOnly` depend on surrounding values ([#491](https://github.com/bhouston/verifyscript/issues/491)). The proofs of `getSplitLimit`, `fitsInArray` and `indexAfter` require bounds that callers can exceed. They leave the full `parse` and `stringify` operations unchecked.
