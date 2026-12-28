---
title: 'lodash: 104 of 478 functions'
---

# lodash: 104 of 478 functions

We added contracts, as JSDoc comments, to a [fork of the ES module build of lodash](https://github.com/bhouston/lodash/tree/f35254a68bab355bdb5817645367f9a575ee1815) and checked them with one project file.

- **Verified:** 104 of the 478 functions (22%), 53 of them resting on 11 trusted helpers. Twenty lines of code in 15 files are different. The other files only have new comments. In a separate copy, we [restored two upstream loops](#two-rewrites-we-can-drop) and [verified three more functions](#three-more-contracts), bringing the count to 107.
- **Found:** one bug. `_.lastIndexOf([1, 2], undefined)` returns 2, which is no index of the array.

[lodash](https://lodash.com) is a library of small functions in plain JavaScript, written long before RattleScript. Each proof covers every input of the types in the contract, not a sample. Many contracts say less than the lodash documentation, and most cover fewer types than lodash accepts. We repeated the lodash-es 4.18.1 project check with RattleScript 0.0.18. A [second check](#two-rewrites-we-can-drop) restores two original loops and adds three proofs. The earlier runtime comparisons, diagnostic excerpt and mutation study are from 0.0.15.

## How it was integrated

The fork has three kinds of changes: a contract in a JSDoc comment above each function, a project file `rattlescript.tsconfig.json` that names the files to check, and small rewrites that helped the original check. To run the check:

```sh
git clone --branch rattlescript-contracts https://github.com/bhouston/lodash
cd lodash
git checkout f35254a68bab355bdb5817645367f9a575ee1815
npx -p @rattlescript/cli@0.0.18 rts check -p rattlescript.tsconfig.json
```

The check ends with `104 verified, 11 trusted, 0 diagnostics`.

| Group                                                               | Functions | Of them resting on a trusted helper |
| ------------------------------------------------------------------- | --------: | ----------------------------------: |
| Verified with the original code                                     |        47 |                                   4 |
| Verified after a rewrite of the function itself                     |        14 |                                   9 |
| Verified with original code that imports one of the rewritten files |        43 |                                  40 |
| Total                                                               |       104 |                                  53 |

A trusted helper is a function whose contract is assumed and not proved, because RattleScript cannot check its code. There are 11, such as `_baseGetTag`, which reads the type tag of a value, and `toNumber`. We ran them on edge values and found no violation, but a mistake in one could make a proof that uses it wrong.

### The contracts

For more than half of the functions, the contract says exactly what the result is. This one is for `drop`, which removes the first elements of an array:

```js
/**
 * @template T
 * @param {readonly T[]} array
 * @param {int} [n]
 * @param {unknown} [guard]
 * @returns {readonly T[]}
 * @ensures result.length === Math.max(0, array.length - (n === undefined || guard ? 1 : Math.max(0, n)))
 * @ensures forall(0, result.length, (i) => Object.is(result[i], array[(n === undefined || guard ? 1 : Math.max(0, n)) + i]))
 */
```

Functions with such a contract include `eq`, `isArray`, `isInteger`, `inRange`, `nth`, `slice`, `drop`, `take`, `initial` and `tail`. The contracts of `indexOf` and `lastIndexOf` are exact for arrays of any values, unless the value to find is `NaN`.

Other contracts are partial, so "verified" does not mean that the function is right in every respect:

- `compact` returns an array without `0` and `NaN` that is no longer than the input. That it keeps the other elements is not proved.
- `sortedIndex` returns an index from 0 to the length. That it is the right index is not proved.
- `isEqual` is exact if one of the values is `null` or `undefined`, or if neither has the `typeof` `'object'`. If one of them is an object and the other is neither `null` nor `undefined`, it says nothing, except that a value equals itself.
- `clone` and `cloneDeep` return a value that is no object unchanged. Nothing is said about objects, which is what these functions are for.
- `isFunction` is false for a value that is neither an object nor a function. Nothing is said about functions.

The [pull request](https://github.com/bhouston/lodash/pull/1) lists the inputs and the claim of every function.

### The changed code

| File                                               | Before                                        | After                                                |
| -------------------------------------------------- | --------------------------------------------- | ---------------------------------------------------- |
| `_arrayMap`, `_baseSlice`, `_baseTimes`            | `Array(length)`, then `result[index] = value` | `[]`, then `result.push(value)`                      |
| `_root`                                            | `Function('return this')()`                   | `globalThis`                                         |
| `clone`, `cloneDeep`, `cloneWith`, `cloneDeepWith` | `var` for constants at the top level          | `const`                                              |
| `isArray`                                          | `var isArray = Array.isArray`                 | a function that returns `Array.isArray(value)`       |
| `isFinite`                                         | `root.isFinite`                               | `Number.isFinite`                                    |
| `_toKey`                                           | `1 / value`                                   | `1 / +value`                                         |
| `sortedLastIndexOf`                                | `if (eq(array[index], value))`                | `if (index > -1 && eq(array[index], value))`         |
| `_charsStartIndex`, `_charsEndIndex`               | an empty loop with a call in its condition    | the call in an `if` inside the loop, with a `return` |
| `_compareMultiple`                                 | `var` for the two arrays                      | `const`                                              |

Arrays with holes and functions made from text are [unsupported on purpose](../unsupported.md). Few lines are enough because lodash builds many functions from a few small ones: 43 functions import one of these files.

We compared the 60 public functions that verify, and nine internal ones, with the original build in about 77,000 calls, also with array-likes, proxies and unusual numbers. No result differs. If the internal `_arrayMap` and `_baseTimes` are called directly with a length that is no whole number of at least 0, such as `2.5`, they give another result than the original.

## Two rewrites we can drop

The original lodash loops for trimming characters call `baseIndexOf` in the loop condition. RattleScript 0.0.18 can check that call. In a copy of the pinned fork, keep the contracts and loop invariants. Replace each `while` loop, including its body, with the corresponding original line below.

```js
// _charsStartIndex.js
while (++index < length && baseIndexOf(chrSymbols, strSymbols[index], 0) > -1) {}

// _charsEndIndex.js
while (index-- && baseIndexOf(chrSymbols, strSymbols[index], 0) > -1) {}
```

The whole project still gives `104 verified, 11 trusted, 0 diagnostics`. Both helpers prove where trimming stops. Every symbol they skip belongs to the set of characters to trim, and the first symbol left over, if any, does not. This brings the number of files with changed code down from 15 to 13.

## Three more contracts

In the same copy, add `startsWith.js`, `_arrayReduce.js` and `_arrayReduceRight.js` to `files` in `rattlescript.tsconfig.json`. Add only the comments below and repeat the project check. The result is **107 verified, 11 trusted, 0 diagnostics**. These three additional proofs are separate from the 104 in the linked fork.

### A prefix check for strings

Place this comment immediately above `function startsWith`. For two strings and no start position, the result agrees with JavaScript's `String.prototype.startsWith`, including for an empty prefix. This uses the existing trusted contract of `baseToString`. The extra precondition brings the number of unchecked uses of functions with preconditions from 12 to 13. The corresponding check for `endsWith` reached the solver limit.

```js
/**
 * @param {string} string
 * @param {string} target
 * @param {int} [position]
 * @returns {boolean}
 * @requires position === undefined
 * @ensures result === string.startsWith(target)
 * @ensures implies(target.length === 0, result)
 */
```

### Which argument comes first in a reduction?

For a pair `[a, b]`, the left reduction should call the callback with `a` and `b`, and the right reduction with `b` and `a`. This matters for subtraction. On `[5, 2]`, the answers should be 3 and −3. Both directions should return the sole element of a one-element array.

The following contracts state those results for arrays of numbers when `initAccum` is true, so the array supplies the initial value. They assume a pure callback and say nothing about the result on longer arrays. In `_arrayReduce.js`, put the first comment above the function and the second above its `while` loop.

```js
/**
 * @param {readonly number[]} array
 * @param {(acc: number, v: number, index: number, array: readonly number[]) => number} iteratee
 * @param {number} accumulator
 * @param {boolean} initAccum
 * @returns {number}
 * @pure iteratee
 * @ensures implies(initAccum && array.length === 1, Object.is(result, array[0]))
 * @ensures implies(initAccum && array.length === 2, Object.is(result, iteratee(array[0], array[1], 1, array)))
 */

/**
 * @invariant 0 <= index && index <= length && implies(initAccum && length > 0, index >= 1)
 * @invariant implies(initAccum && array.length === 1, Object.is(accumulator, array[0]))
 * @invariant implies(initAccum && array.length === 2, Object.is(accumulator, index === 1 ? array[0] : iteratee(array[0], array[1], 1, array)))
 */
```

For `_arrayReduceRight.js`, use the same function comment with `iteratee(array[1], array[0], 0, array)` in the last clause. The loop counts down, so use these invariants.

```js
/**
 * @invariant -1 <= length && length < array.length && implies(initAccum && array.length > 0, length < array.length - 1)
 * @invariant implies(initAccum && array.length === 1, Object.is(accumulator, array[0]))
 * @invariant implies(initAccum && array.length === 2, Object.is(accumulator, length === 0 ? array[1] : iteratee(array[1], array[0], 0, array)))
 */
```

As a control, we swapped the first two arguments of the callback in both loops, reversed the comparison in `startsWith`, and changed `> -1` to `> 0` in both trim loops. The checker rejected all five changes. The reductions broke their loop invariants and the other three functions failed their postconditions.

## What it found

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

**The error.**

```console
$ rts check -p rattlescript.tsconfig.json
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

With this line, the contract above verifies, and the check ends with `104 verified, 11 trusted, 0 diagnostics` again.

The bug is reported as [lodash issue 6320](https://github.com/lodash/lodash/issues/6320), and [pull request 6326](https://github.com/lodash/lodash/pull/6326) with a fix is open there.

## Where the contracts and the fix are

- **The contracts** are on the branch [`rattlescript-contracts`](https://github.com/bhouston/lodash/tree/rattlescript-contracts) of [bhouston/lodash](https://github.com/bhouston/lodash), described in [pull request 1](https://github.com/bhouston/lodash/pull/1) of the fork. That branch keeps the original `lastIndexOf`: its contract there requires a start position, and says nothing about a call without one.
- **The fix** with its test is [pull request 2](https://github.com/bhouston/lodash/pull/2) of the fork, against the original `lodash.js`.

## Can the proofs be trusted?

We made 403 copies of the 104 functions with one small change each, such as `<=` changed to `<`, and compared the verdict with running the code on edge values. **No copy that breaks its contract was verified.**

| Copies | RattleScript | Running the code                                                                           |
| -----: | ------------ | ------------------------------------------------------------------------------------------ |
|    290 | Rejected     | Breaks the contract                                                                        |
|      2 | No answer    | Breaks the contract                                                                        |
|      1 | Rejected     | No end within 30 seconds                                                                   |
|     61 | Verified     | No violation. The contract allows the change, or the inputs that it covers never reach it. |
|     49 | Rejected     | No violation on the values tried                                                           |

This is evidence for these functions, not a proof that RattleScript is sound. The 61 verified copies also show where a contract is weak: a changed `isFunction` that is wrong for functions still satisfies it.

## Limits of this study

- The functions come from trying candidates, not from a complete search, so more may verify.
- For functions that take a callback, the proof assumes that the callback changes nothing, always returns and gives the same result for the same arguments. Nothing checks that lodash passes such a callback. In 12 places on the pinned fork, lodash code without a contract calls a function with a precondition that nothing checks.
- The branch uses the build with one function per file. The single file `lodash.js` cannot be checked, because all its functions are inside another function.
