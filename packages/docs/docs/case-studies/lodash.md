---
title: Verifying lodash with VerifyScript
sidebar_label: lodash
---

# Verifying lodash with VerifyScript

[lodash](https://github.com/lodash/lodash) provides JavaScript utilities for arrays, objects and strings. For example, `lastIndexOf` searches an array backwards for a matching value.

We added contracts, as JSDoc comments, to a [fork of the ES module build of lodash](https://github.com/bhouston/lodash/tree/rattlescript-contracts) and checked them with one project file.

- **Verified** 108 functions (22.6% of the original 478). This excludes 11 trusted helpers.
- **Found** one bug. `_.lastIndexOf([1, 2], undefined)` returns 2, which is no index of the array.

Each proof covers every input that satisfies its types and preconditions. Many contracts say less than the lodash documentation, and most cover fewer types than lodash accepts.

## How it was integrated

Run the check on [the lodash-es study branch](https://github.com/bhouston/lodash/tree/rattlescript-contracts).

```sh
npm ci
npm run verify
```

The pinned VerifyScript 0.0.19 and [9d27becb](https://github.com/bhouston/verifyscript/commit/9d27becb) both checked 104 functions at [976feaf](https://github.com/bhouston/lodash/tree/976feaf1ec71e5c7b11ddff9671883c283fc2c08). The previous figure of 107 was reached after adding [three array contracts](https://github.com/bhouston/lodash/pull/4). Both versions checked 108 with the [sum contract](https://github.com/bhouston/lodash/pull/5).

To reproduce the denominator, count named top-level function declarations in the [original ES module build](https://github.com/bhouston/lodash/tree/d85490ebfb8f49ddc1eab84892aa33a3ef547894). The study branch has 479 such declarations because it wraps the `Array.isArray` alias in a function. Comparing JavaScript tokens while ignoring comments and whitespace shows executable changes in 15 files, including 14 verified functions and `_root.js`. The four new checks add only JSDoc and project file entries.

## What the new contracts check

For dense numeric arrays with a pure callback, the left and right reducers select the only element as the seed for a singleton. When using an element as the seed for a pair, the checks also cover callback argument order and index. Reversing the arguments in the left reducer broke its loop invariant on a pair. The `arrayAggregator` proof covers only observers that leave the accumulator untouched.

The numeric `sum` contract rules out `undefined` and checks exact results for lengths zero through two. For example, `Object.is(sum([-0]), -0)` holds. Replacing addition with subtraction in `baseSum` failed its loop invariant at length two. These clauses leave the precise sum of longer arrays open.

## Bugs found

### lastIndexOf returns an index outside the array

`lastIndexOf` finds the last place of a value in an array, from an optional start position:

```js
_.lastIndexOf([1, 2], undefined); // 2, but the array has no undefined
_.lastIndexOf([1, undefined, 2], undefined); // 3, but the right index is 1
_.lastIndexOf([1, 2], undefined, 1); // -1, which is right
```

This is the original code of lodash-es 4.18.1.

**The contract.** The function searches with the helper `strictLastIndexOf`, whose contract on the fork requires a start position inside the array:

```js
/**
 * @param {readonly unknown[]} array
 * @param {unknown} value
 * @param {int} fromIndex
 * @returns {int}
 * @requires 0 <= fromIndex && fromIndex < array.length
 * @ensures -1 <= result && result <= fromIndex
 * @ensures result === -1 || array[result] === value
 * @ensures forall(result + 1, fromIndex + 1, (i) => array[i] !== value)
 */
function strictLastIndexOf(array, value, fromIndex) {
```

For `lastIndexOf` itself, this contract says only that the result is -1 or an index of the array, with the start position optional as lodash documents it:

```js
/**
 * @param {readonly unknown[]} array
 * @param {unknown} value
 * @param {int} [fromIndex]
 * @returns {int}
 * @ensures -1 <= result && result < array.length
 */
function lastIndexOf(array, value, fromIndex) {
  var length = array == null ? 0 : array.length;
  if (!length) {
    return -1;
  }
  /** @type {int} */
  var index = length;
  if (fromIndex !== undefined) {
    index = toInteger(fromIndex);
    index = index < 0 ? nativeMax(length + index, 0) : nativeMin(index, length - 1);
  }
  return value === value ? strictLastIndexOf(array, value, index) : baseFindIndex(array, baseIsNaN, index, true);
}
```

**The error.** The original 104-function project reported this failure with the optional start position.

```console
$ vsc check -p verifyscript.tsconfig.json
lastIndexOf.js:52:7  Precondition failed calling strictLastIndexOf
  52 |     ? strictLastIndexOf(array, value, index)
     |       ^
  Solver model (may be abstract)  array.length = 1, value = undefined, fromIndex = undefined, array = [undefined]
103 verified, 11 trusted, 1 diagnostics
```

Without a start position, `index` is `length`, one place after the last element. The helper then reads `array[length]` first. That read gives `undefined`, so a search for `undefined` matches there.

**The correct behavior.** The search starts at the last element, `length - 1`, which is the default that lodash documents. `_.lastIndexOf([1, 2], undefined)` is then -1, and `_.lastIndexOf([1, undefined, 2], undefined)` is 1. The change is one line:

```js
var index = length - 1;
```

With this line, the contract above verifies.

The bug is reported as [lodash issue 6320](https://github.com/lodash/lodash/issues/6320), and [pull request 6326](https://github.com/lodash/lodash/pull/6326) with a fix is open there.

## Where the contracts and the fix are

- **The contracts** are on the branch [`rattlescript-contracts`](https://github.com/bhouston/lodash/tree/rattlescript-contracts) of [bhouston/lodash](https://github.com/bhouston/lodash), described in [pull request 1](https://github.com/bhouston/lodash/pull/1) of the fork. That branch keeps the original `lastIndexOf`: its contract there requires a start position, and says nothing about a call without one.
- **The fix** with its test is [pull request 2](https://github.com/bhouston/lodash/pull/2) of the fork, against the original `lodash.js`.

## Limits to further coverage

- The functions come from trying candidates, not from a complete search, so more may verify.
- For functions that take a callback, the proof assumes that the callback changes nothing, always returns and gives the same result for the same arguments. Nothing checks that lodash passes such a callback. In 12 places in the study project, lodash code without a contract calls a function with a precondition that nothing checks.
- The branch uses the build with one function per file. The single file `lodash.js` cannot be checked, because all its functions are inside another function.

See [callback and closure support](https://github.com/bhouston/verifyscript/issues/491).
