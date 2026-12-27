---
title: 'lodash: 80 of 478 functions'
---

# lodash: 80 of 478 functions

[lodash](https://lodash.com) is a library of small functions in plain JavaScript, written long before RattleScript. We added contracts, as JSDoc comments, to a [fork of its ES module build](https://github.com/bhouston/lodash/pull/1) to see how much of it can be checked.

**80 of the 478 functions verify (17%).** Each of these proofs covers every input of the types in the contract, not a sample. No bugs were found in lodash. Many contracts say less than the lodash documentation, and most cover fewer types than lodash accepts.

The numbers are for lodash-es 4.18.1 and RattleScript 0.0.14.

## Results

| Group                                                               | Functions | Of them resting on a trusted helper |
| ------------------------------------------------------------------- | --------: | ----------------------------------: |
| Verified with the original code                                     |        43 |                                   2 |
| Verified after a rewrite of the function itself                     |         5 |                                   2 |
| Verified with original code that imports one of the rewritten files |        32 |                                  29 |
| Total                                                               |        80 |                                  33 |

A trusted helper is a function whose contract is assumed and not proved, because RattleScript cannot check its code. There are 8, such as `_baseGetTag`, which reads the type tag of a value, and `toNumber`. We ran them on edge values and found no violation, but a mistake in one could make a proof that uses it wrong.

To run the check, clone the branch and use its project file:

```sh
git clone --branch rattlescript-contracts https://github.com/bhouston/lodash
cd lodash
npx -p @rattlescript/cli@0.0.14 rts check -p rattlescript.tsconfig.json
```

It takes about half a minute and ends with `80 verified, 8 trusted, 0 diagnostics`.

## What the contracts say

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

Functions with such a contract include `eq`, `isInteger`, `inRange`, `nth`, `drop`, `take`, `initial`, `tail` and the internal function behind `slice`.

Other contracts are partial:

- `sortedIndex` returns an index from 0 to the length. That it is the right index is not proved.
- `compact` returns an array without `0` and `NaN` that is no longer than the input. That it keeps the other elements is not proved.
- `clone` and `cloneDeep` return a value that is no object unchanged. Nothing is said about objects, which is what these functions are for.
- `isFunction` is false for a value that is neither an object nor a function. Nothing is said about functions.

The [pull request](https://github.com/bhouston/lodash/pull/1) lists the inputs and the claim of every function.

## Changes to the code

Nine lines in six files are different. The other files only have new comments.

| File                                    | Before                                        | After                           |
| --------------------------------------- | --------------------------------------------- | ------------------------------- |
| `_arrayMap`, `_baseSlice`, `_baseTimes` | `Array(length)`, then `result[index] = value` | `[]`, then `result.push(value)` |
| `_root`                                 | `Function('return this')()`                   | `globalThis`                    |
| `clone`, `cloneDeep`                    | `var` for constants at the top level          | `const`                         |

Arrays with holes and functions made from text are [unsupported on purpose](../unsupported.md). Few lines are enough because lodash builds many functions from a few small ones: 32 functions import one of these files.

We compared 29 public functions with the original build in about 9,400 calls, also with array-likes, proxies and unusual numbers. No result differs. If the internal `_arrayMap` and `_baseTimes` are called directly with a length that is no whole number of at least 0, such as `2.5`, they give another result than the original.

## Can the proofs be trusted?

We made 343 copies of the 80 functions with one small change each, such as `<=` changed to `<`, and compared the verdict with running the code on edge values. **No copy that breaks its contract was verified.**

| Copies | RattleScript | Running the code                                                                           |
| -----: | ------------ | ------------------------------------------------------------------------------------------ |
|    229 | Rejected     | Breaks the contract                                                                        |
|      1 | No answer    | Breaks the contract                                                                        |
|     16 | Rejected     | No end within 4 seconds, or an error                                                       |
|     54 | Verified     | No violation. The contract allows the change, or the inputs that it covers never reach it. |
|     43 | Rejected     | No violation on the values tried                                                           |

This is evidence for these functions, not a proof that RattleScript is sound. The 54 verified copies also show where a contract is weak: a changed `isFunction` that is wrong for functions still satisfies it.

## Limits of this study

- The functions come from trying candidates, not from a complete search, so more may verify.
- For functions that take a callback, the proof assumes that the callback changes nothing, always returns and gives the same result for the same arguments. Nothing checks that lodash passes such a callback. In 10 places, lodash code without a contract calls a function with a precondition that nothing checks.
- The branch uses the build with one function per file. The single file `lodash.js` cannot be checked, because all its functions are inside another function.
