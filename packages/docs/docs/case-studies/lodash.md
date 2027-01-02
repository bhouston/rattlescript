---
title: Formal Verification of lodash
sidebar_label: lodash
---

# Formal Verification of lodash

[lodash](https://github.com/lodash/lodash) provides JavaScript utilities for arrays, objects and strings. We verified contracts on **114 of 692 functions and methods**. Eleven trusted helpers are excluded from the proof count. We found one bug. `_.lastIndexOf([1, 2], undefined)` returns 2, which is no index of the array.

[Proof levels and contract strength](index.md#proof-levels-and-contract-strength) for the 114 verified functions and methods

| Core | Under assumptions | Independent exact | Repeated exact | Loose | Undecided | Missing |
| ---: | ----------------: | ----------------: | -------------: | ----: | --------: | ------: |
|   41 |                73 |                31 |             12 |    49 |        22 |       0 |

## Run it yourself

```sh
git clone --branch verifyscript-contracts https://github.com/bhouston/lodash.git
cd lodash
npm ci --ignore-scripts
npm run verify -- check --review
```

The check reports no diagnostics. The [production inventory](https://github.com/bhouston/verifyscript/blob/main/studies/expansion/projects.json) counts functions and methods in the repository root, including callbacks and private helpers. It excludes constructors, tests and declarations without a body.

On Node 26, run `node verifyscript.test.mjs` to check selected properties with 5,000 generated inputs each. These tests are separate from the proof count.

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

- **The contracts** are on the branch [`verifyscript-contracts`](https://github.com/bhouston/lodash/tree/verifyscript-contracts) of [bhouston/lodash](https://github.com/bhouston/lodash). That branch keeps the original `lastIndexOf`: its contract there requires a start position, and says nothing about a call without one.
- **The fix** with its test is [pull request 2](https://github.com/bhouston/lodash/pull/2) of the fork, against the original `lodash.js`. The bug is reported as [lodash issue 6320](https://github.com/lodash/lodash/issues/6320), and [pull request 6326](https://github.com/lodash/lodash/pull/6326) proposes a fix.

## How it was integrated

The [study fork](https://github.com/bhouston/lodash/tree/verifyscript-contracts) adds JSDoc contracts to the ES module build. The project file selects the modules to check. The lookup table used for template string escapes has a `const` binding so the checker can use its initializer.

## What the contracts establish

- **[`escapeStringChar`](https://github.com/bhouston/lodash/blob/verifyscript-contracts/_escapeStringChar.js).** The proof covers all six characters matched by the template compiler. It checks the escapes for a quote, a backslash, a line feed, a carriage return and the Unicode line and paragraph separators. For example, a line feed becomes the two characters `\n`.

- **`head` and `last`.** For arrays of any element type, an empty array gives `undefined`. For nonempty arrays the result matches the first or last element under `Object.is`, which distinguishes negative zero from positive zero and treats two `NaN` values as equal.
- **Reducers.** For dense numeric arrays with a pure callback, the left and right reducers select the only element as the seed for a singleton. For a pair, the checks also cover callback argument order and index.
- **`arrayAggregator`.** The proof covers only observers that leave the accumulator untouched.
- **`sum`.** The numeric contract rules out `undefined` and checks exact results for lengths zero through two, so `Object.is(sum([-0]), -0)` holds. It leaves the precise sum of longer arrays open.

## Why coverage stops here

lodash is written in an older style of JavaScript. Many of its functions accept several kinds of values, look up properties by a calculated key and call an iteratee that is a function, a path or an object. Support for closures and for functions that are chosen at run time would extend coverage the most. Next come objects with calculated keys. VerifyScript leaves out some older constructs on purpose, such as `this` in a function that is no class, `arguments` and arrays with holes.

578 functions and methods have no verified contract. The table gives examples of obstacles to wider coverage. A function can encounter more than one.

| Limitation                                                                                                                 | Example       | Issue                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| -------------------------------------------------------------------------------------------------------------------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Functions that return a function, and callbacks that change a local variable                                               | `negate`      | [#491](https://github.com/bhouston/verifyscript/issues/491), [#2672](https://github.com/bhouston/verifyscript/issues/2672)                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| A function that is chosen at run time, optional or the result of a call, such as an iteratee, a comparator or a customizer | `filter`      | [#491](https://github.com/bhouston/verifyscript/issues/491), [#2419](https://github.com/bhouston/verifyscript/issues/2419), [#2753](https://github.com/bhouston/verifyscript/issues/2753), [#2754](https://github.com/bhouston/verifyscript/issues/2754), [#2755](https://github.com/bhouston/verifyscript/issues/2755), [#2838](https://github.com/bhouston/verifyscript/issues/2838), [#2839](https://github.com/bhouston/verifyscript/issues/2839)                                                                                                                                 |
| `this` and `new` with a function that is no class, methods on a prototype, and objects that these functions create         | `mapCacheGet` | [on purpose](../supported/older-javascript.md#this-outside-a-class)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Calls of a function that is not verified for one of the other reasons                                                      | `get`         | Follows from the other rows                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `call`, `apply`, `arguments`, `for...in` and `delete`                                                                      | `castArray`   | [on purpose](../supported/older-javascript.md#call-apply-and-bind)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Objects with calculated keys: reading, changing and returning them, and `in` with a variable key                           | `baseGet`     | [#2195](https://github.com/bhouston/verifyscript/issues/2195), [#2620](https://github.com/bhouston/verifyscript/issues/2620), [#2651](https://github.com/bhouston/verifyscript/issues/2651), [#2750](https://github.com/bhouston/verifyscript/issues/2750), [#2840](https://github.com/bhouston/verifyscript/issues/2840), [#2841](https://github.com/bhouston/verifyscript/issues/2841)                                                                                                                                                                                              |
| Module constants that are taken from the global object or a prototype, or changed after their declaration                  | `isPrototype` | [#2774](https://github.com/bhouston/verifyscript/issues/2774), [#2842](https://github.com/bhouston/verifyscript/issues/2842), [#2843](https://github.com/bhouston/verifyscript/issues/2843), and [on purpose](../supported/statements.md#variables-declared-with-var) for a `var` that is assigned again                                                                                                                                                                                                                                                                              |
| Regular expressions that are built from other constants, functions as the replacement, and the parts of a match or a split | `escape`      | [#2431](https://github.com/bhouston/verifyscript/issues/2431), [#2468](https://github.com/bhouston/verifyscript/issues/2468), [#2537](https://github.com/bhouston/verifyscript/issues/2537), [#2565](https://github.com/bhouston/verifyscript/issues/2565), [#2572](https://github.com/bhouston/verifyscript/issues/2572), [#2813](https://github.com/bhouston/verifyscript/issues/2813), [#2837](https://github.com/bhouston/verifyscript/issues/2837), [#2844](https://github.com/bhouston/verifyscript/issues/2844), [#2845](https://github.com/bhouston/verifyscript/issues/2845) |
| Changes to a `Map` or `Set`, copies of buffers and typed arrays, and `new` with the constructor of a value                 | `cloneMap`    | [#2140](https://github.com/bhouston/verifyscript/issues/2140), [#2562](https://github.com/bhouston/verifyscript/issues/2562), [#2672](https://github.com/bhouston/verifyscript/issues/2672), [#2688](https://github.com/bhouston/verifyscript/issues/2688), [#2849](https://github.com/bhouston/verifyscript/issues/2849)                                                                                                                                                                                                                                                             |
| `Array(n)`, which makes an array with holes                                                                                | `copyArray`   | [on purpose](../supported/older-javascript.md#arrays-with-holes)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Values of the type `unknown`: their fields and members, iterators, and properties of a function                            | `isElement`   | [#2460](https://github.com/bhouston/verifyscript/issues/2460), [#2645](https://github.com/bhouston/verifyscript/issues/2645), [#2749](https://github.com/bhouston/verifyscript/issues/2749), [#2750](https://github.com/bhouston/verifyscript/issues/2750), [#2769](https://github.com/bhouston/verifyscript/issues/2769)                                                                                                                                                                                                                                                             |
| Array parameters that a function extends by index, sorts, shortens or changes while it returns another array               | `arrayPush`   | [#2277](https://github.com/bhouston/verifyscript/issues/2277), [#2683](https://github.com/bhouston/verifyscript/issues/2683), [#2846](https://github.com/bhouston/verifyscript/issues/2846), [#2847](https://github.com/bhouston/verifyscript/issues/2847), [#2848](https://github.com/bhouston/verifyscript/issues/2848)                                                                                                                                                                                                                                                             |
| Syntax: quoted names in an object literal, `--` in a conditional expression, and an assignment as a value                  | `getView`     | [#2850](https://github.com/bhouston/verifyscript/issues/2850), [#2851](https://github.com/bhouston/verifyscript/issues/2851), and [on purpose](../supported/statements.md#assignments-as-values) for the assignment                                                                                                                                                                                                                                                                                                                                                                   |
| A `var` that is used outside its block or assigned again at the top level                                                  | `uniqueId`    | [on purpose](../supported/statements.md#variables-declared-with-var)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Numbers: the range of a random whole number, and a position that is limited to the length of a text                        | `startsWith`  | [#2280](https://github.com/bhouston/verifyscript/issues/2280), [#2392](https://github.com/bhouston/verifyscript/issues/2392), [#2852](https://github.com/bhouston/verifyscript/issues/2852)                                                                                                                                                                                                                                                                                                                                                                                           |
| Type errors that the option `strict` reports                                                                               | `baseMean`    | [on purpose](../tsconfig.md)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

Several assumptions limit the scope of these contracts.

- Each proof covers every input that satisfies its types and preconditions. Many contracts say less than the lodash documentation, and most cover fewer types than lodash accepts. A parameter that is an array or an object with any keys is not supported ([#2782](https://github.com/bhouston/verifyscript/issues/2782)).
- For functions that take a callback, the proof assumes that the callback changes nothing, always returns and gives the same result for the same arguments. Nothing checks that lodash passes such a callback. In 12 places in the study project, lodash code without a contract calls a function with a precondition that nothing checks.
- In `startsWith` and `endsWith`, the solver reaches its resource limit while checking that the position passed to `slice` is a safe integer, even for the default position.
- Files that reach `_nodeUtil.js`, which calls `require`, can only use a top-level constant that is declared with `const`, because [the imported code could run a function too early](../supported/statements.md#variables-declared-with-var). This affects functions such as `reduce` and `toArray`, which the table counts under their other blocker.
- The branch uses the build with one function per file. In the single-file build, the functions sit inside a wrapper. VerifyScript cannot check [independent contracts on those nested functions](https://github.com/bhouston/verifyscript/issues/491).

## Comparing check settings

The [configuration trial](https://github.com/bhouston/verifyscript/actions/runs/53258249073) verified 113 contracts in each of five runs on the same inputs. Modular checking kept each invocation in one batch. Either extra assumption made all 40 core proofs conditional. See [how to interpret these checks](index.md#comparing-check-settings).
