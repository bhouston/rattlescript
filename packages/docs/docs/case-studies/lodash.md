---
title: Verifying lodash with VerifyScript
sidebar_label: lodash
---

# Verifying lodash with VerifyScript

[lodash](https://github.com/lodash/lodash) provides JavaScript utilities for arrays, objects and strings. We verified contracts on **108 of 478 functions** (22.6%), not counting 11 trusted helpers, and found one bug: `_.lastIndexOf([1, 2], undefined)` returns 2, which is no index of the array.

## Bugs found

| Bug                                                                                                                                     | Affected                        |
| --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| **The search starts one place past the end.** Without a start position, a search for `undefined` can return an index outside the array. | `lastIndexOf`, `fp.lastIndexOf` |

### lastIndexOf returns an index outside the array

`lastIndexOf` finds the last place of a value in an array, from an optional start position. This is the original code of lodash-es 4.18.1.

```js
_.lastIndexOf([1, 2], undefined); // 2, but the array has no undefined
_.lastIndexOf([1, undefined, 2], undefined); // 3, but the right index is 1
_.lastIndexOf([1, 2], undefined, 1); // -1, which is right
```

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

**The error.** The check fails at the call of the helper.

```console
$ vsc check -p verifyscript.tsconfig.json
lastIndexOf.js:52:7  Precondition failed calling strictLastIndexOf
  52 |     ? strictLastIndexOf(array, value, index)
     |       ^
  Solver model (may be abstract)  array.length = 1, value = undefined, fromIndex = undefined, array = [undefined]
```

Without a start position, `index` is `length`, one place after the last element. The helper then reads `array[length]` first. That read gives `undefined`, so a search for `undefined` matches there.

**The correct behavior.** The search starts at the last element, `length - 1`, which is the default that lodash documents. `_.lastIndexOf([1, 2], undefined)` is then -1, and `_.lastIndexOf([1, undefined, 2], undefined)` is 1. The change is one line, and with it the contract above verifies:

```js
var index = length - 1;
```

## Where the contracts and fixes are

- **The contracts** are on the branch [`rattlescript-contracts`](https://github.com/bhouston/lodash/tree/rattlescript-contracts) of [bhouston/lodash](https://github.com/bhouston/lodash), described in [pull request 1](https://github.com/bhouston/lodash/pull/1) of the fork. That branch keeps the original `lastIndexOf`: its contract there requires a start position, and says nothing about a call without one.
- **The fix** with its test is [pull request 2](https://github.com/bhouston/lodash/pull/2) of the fork, against the original `lodash.js`. The bug is reported as [lodash issue 6320](https://github.com/lodash/lodash/issues/6320), and [pull request 6326](https://github.com/lodash/lodash/pull/6326) with a fix is open there.

## How it was integrated

The fork of the [ES module build of lodash](https://github.com/bhouston/lodash/tree/rattlescript-contracts) adds contracts as JSDoc comments and checks them with one project file. Executable code changes in 15 files, including 14 verified functions and `_root.js`.

## What the contracts establish

- **`head` and `last`.** For arrays of any element type, an empty array gives `undefined`. For nonempty arrays the result matches the first or last element under `Object.is`, which distinguishes negative zero from positive zero and treats two `NaN` values as equal.
- **Reducers.** For dense numeric arrays with a pure callback, the left and right reducers select the only element as the seed for a singleton. For a pair, the checks also cover callback argument order and index.
- **`arrayAggregator`.** The proof covers only observers that leave the accumulator untouched.
- **`sum`.** The numeric contract rules out `undefined` and checks exact results for lengths zero through two, so `Object.is(sum([-0]), -0)` holds. It leaves the precise sum of longer arrays open.

The denominator counts named top-level function declarations in the [original ES module build](https://github.com/bhouston/lodash/tree/main). The study branch has 479, because it wraps the `Array.isArray` alias in a function.

## Run it yourself

```sh
git clone --branch rattlescript-contracts https://github.com/bhouston/lodash.git
cd lodash
npm ci
npm run verify
```

The check verifies 108 functions. Last checked with VerifyScript 0.0.21.

Some of the contracts are [in the VerifyScript repository](https://github.com/bhouston/verifyscript/tree/main/studies/expansion/lodash). The [study workflow](https://github.com/bhouston/verifyscript/tree/main/studies/expansion) checks them together with the branch.

## Limits to further coverage

- Each proof covers every input that satisfies its types and preconditions. Many contracts say less than the lodash documentation, and most cover fewer types than lodash accepts.
- In `startsWith` and `endsWith`, the solver reaches its resource limit while checking that the position passed to `slice` is a safe integer, even for the default position ([#1427](https://github.com/bhouston/verifyscript/issues/1427)).
- In `_baseExtremum.js`, TypeScript flags a read of the accumulator before it can establish that the loop has assigned it.
- For functions that take a callback, the proof assumes that the callback changes nothing, always returns and gives the same result for the same arguments. Nothing checks that lodash passes such a callback. In 12 places in the study project, lodash code without a contract calls a function with a precondition that nothing checks.
- The branch uses the build with one function per file. In the single-file build, the functions sit inside a wrapper. VerifyScript cannot check [independent contracts on those nested functions](https://github.com/bhouston/verifyscript/issues/491).

[`vsc check --review`](../ai-agents.md#review-the-contract) finds that 42 of the 108 contracts allow only one result for each permitted input, and 12 of these repeat the body of the function. Another 44 allow more than one result for some input. The review gives no answer for the other 22.
