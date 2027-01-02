---
title: Formal Verification of lodash
sidebar_label: lodash
---

# Formal Verification of lodash

[lodash](https://github.com/lodash/lodash) provides JavaScript utilities for arrays, objects and strings. We used VerifyScript to formally check contracts on **114 functions and methods** and found **1 bug**.

## Run it yourself

Check out the branch and run the verification:

```sh
git clone --branch verifyscript-case-study https://github.com/bhouston/lodash.git
cd lodash
npm ci --ignore-scripts
npm run verify
```

## Example contract

The helper `strictLastIndexOf` searches backward from a valid index. The last clause explains what makes a match the last one. Every position after the result through `fromIndex` must hold a different value. If the result is −1, that check starts at index zero.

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

**The contract.** The function searches with the helper `strictLastIndexOf`, whose contract on the fork requires a start position [inside the array](#example-contract).

The [contract on `lastIndexOf`](https://github.com/bhouston/lodash/blob/verifyscript-case-study/lastIndexOf.js) makes the start position optional as lodash documents it. Its first postcondition requires the result to be −1 or an index of the array. With no start position, the search must cover the full array. Here is the bounds check and the code it applies to.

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

**The error.** Running `npm run verify` reports a failed precondition at the call to `strictLastIndexOf`. VerifyScript gives `array = [undefined]`, `value = undefined` and `fromIndex = undefined`. You can reproduce the result directly.

```js
_.lastIndexOf([undefined], undefined); // 1, but the only index is 0
```

Without a start position, `index` is `length`, one place after the last element. The helper then reads `array[length]` first. That read gives `undefined`, so a search for `undefined` matches there.

**The correct behavior.** The search starts at the last element, `length - 1`, which is the default that lodash documents. `_.lastIndexOf([1, 2], undefined)` is then -1, and `_.lastIndexOf([1, undefined, 2], undefined)` is 1. The default can be set with this line.

```js
var index = length - 1;
```

## Why coverage stops here

The command reports 112 verified declarations and two diagnostics. The first concerns a negative array index in `sortedLastIndexOf`. The other flags the call to `strictLastIndexOf` when the caller omits the starting position.

Functions such as `negate` capture another function, and `filter` chooses an iteratee at runtime ([#491](https://github.com/bhouston/verifyscript/issues/491)). Callback proofs assume that each call terminates, has no side effects and returns the same result for the same arguments. The study uses the build with one function per file. Many contracts accept fewer input forms than the public API.
