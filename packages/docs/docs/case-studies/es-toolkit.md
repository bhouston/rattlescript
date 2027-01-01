---
title: Formal Verification of es-toolkit
sidebar_label: es-toolkit
---

# Formal Verification of es-toolkit

[es-toolkit](https://github.com/toss/es-toolkit) provides typed JavaScript utilities for collections, objects and strings. We verified contracts on **178 of 643 functions and methods** and found that `pullAt` can delete the wrong property when it gets a string index.

[Proof levels and contract strength](index.md#proof-levels-and-contract-strength) in the batch review of 178 study proofs

| Core | Under assumptions | Independent exact | Repeated exact | Loose | Undecided | Missing |
| ---: | ----------------: | ----------------: | -------------: | ----: | --------: | ------: |
|  132 |                46 |                32 |             38 |    88 |        20 |       0 |

## Run it yourself

```sh
git clone --branch rattlescript-contracts https://github.com/bhouston/es-toolkit.git
cd es-toolkit
yarn install --immutable
yarn verify
```

The check verifies 184 functions. Last checked with VerifyScript 0.0.24.

Some of the contracts are [in the VerifyScript repository](https://github.com/bhouston/verifyscript/tree/main/studies/expansion/es-toolkit). The [study workflow](https://github.com/bhouston/verifyscript/tree/main/studies/expansion) checks them together with the branch.

The denominator is the [saved inventory](https://github.com/bhouston/verifyscript/blob/main/studies/projects/es-toolkit.json) of 641 entries plus the empty functions `noop` and `asyncNoop`, which it [excludes](https://github.com/bhouston/verifyscript/blob/main/studies/projects/README.md#all-of-es-toolkit). A full project run with these additional contracts verifies 192 functions with zero diagnostics, including 14 private helpers outside the inventory.

## Example contract

[`every`](https://github.com/bhouston/es-toolkit/blob/rattlescript-contracts/src/set/every.ts)

```ts
/**
 * @ensures result === [...set].every((value) => doesMatch(value, value, set))
 */
```

For a pure predicate, checking every value in a set must give the same answer as checking its entries in an array. The callback receives the value twice because a set uses its values as keys.

## Bugs found

| Bug                                                                                                | Affected                               |
| -------------------------------------------------------------------------------------------------- | -------------------------------------- |
| **The wrong property is deleted.** A string key above 2^53 is rounded, so its neighbor is removed. | `pullAt`                               |
| **The average of large numbers is infinity.** The sum overflows before the division.               | `mean`, `meanBy`, `median`, `medianBy` |
| **Interpolation misses its start.** `lerp(-1e308, 1e308, 0)` returns `NaN`.                        | `lerp`                                 |

### A string index can make pullAt delete a different property

**The contract.** We tried to prove that an empty array has no valid index. VerifyScript found that [`isIndex("1", 0)`](https://github.com/bhouston/es-toolkit/blob/rattlescript-contracts/src/compat/_internal/isIndex.ts) returns `true`. The numeric check respects the length. The string check looks only at the digits.

**The error.** [`pullAt`](https://github.com/bhouston/es-toolkit/blob/rattlescript-contracts/src/compat/array/pullAt.ts) reads the requested property, then converts the string to a number for deletion. Beyond the safe integer range, two keys can round to the same number. The TypeScript overloads specify numeric indexes, so this example uses the JavaScript API.

```js
import { pullAt } from './src/compat/array/pullAt.ts';

const items = [];
items['9007199254740992'] = 'neighbor';
items['9007199254740993'] = 'target';
pullAt(items, '9007199254740993'); // ['target']
items['9007199254740992']; // undefined
items['9007199254740993']; // 'target'
```

**The correct behavior.** The same call with Lodash 4.18.1 removes the target and preserves its neighbor.

### Averaging two equal finite numbers can return infinity

**The error.** `mean([1e308, 1e308])` and `median([1e308, 1e308])` both return `Infinity`, and so do `meanBy` and `medianBy` with `x => x`. Adding the values overflows before division by two. The contracts on the four functions cover an empty array, and the one on `median` also an array with one number.

**The correct behavior.** The mean of two equal finite numbers is that number. With `1e307` the four functions all return the expected value.

## Number conversion and comparison

The compatibility helpers accept values of any type. Their contracts cover primitive arguments to avoid calling user-defined conversion methods.

- `toNumber` preserves numbers, including negative zero and `NaN`. A symbol or `undefined` gives `NaN`, `null` and `false` give zero, and `true` gives one.
- `toFinite` returns a finite number and `toInteger` an integer. Both return an argument that already is one unchanged.
- `gt`, `gte`, `lt` and `lte` match the corresponding JavaScript operator for two numbers or two strings. They return `false` when either argument is a symbol.

## Why coverage stops here

Most verified functions work on numbers and texts, test the type of a value, or select elements of an array. Most of the others accept values of many types, take or return functions, or work on objects with any keys. This holds in particular for the functions in `compat`, which accept the same arguments as Lodash.

The table lists all 465 functions that are not verified. Each function is counted once, under the first limitation that stops it. A function that calls one of them is in the row of the called function. Functions inside other functions are not counted. Examples marked compat are in [`src/compat`](https://github.com/bhouston/es-toolkit/tree/rattlescript-contracts/src/compat).

| Limitation                                                                                                                                | Functions | Example            | Issue                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ----------------------------------------------------------------------------------------------------------------------------------------- | --------- | ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A function that is returned or stored, or that calls itself inside another function                                                       | 67        | `once`             | [#491](https://github.com/bhouston/verifyscript/issues/491), [#2696](https://github.com/bhouston/verifyscript/issues/2696)                                                                                                                                                                                                                                                                                                                                                                                             |
| `ArrayLike<T>` as a parameter or as an element of a rest parameter, and `Array.from` of it                                                | 45        | compat `nth`       | [#2487](https://github.com/bhouston/verifyscript/issues/2487), [#2780](https://github.com/bhouston/verifyscript/issues/2780), [#2781](https://github.com/bhouston/verifyscript/issues/2781)                                                                                                                                                                                                                                                                                                                            |
| Regular expressions with the flag `u`, groups or lookahead, or in a module constant that `match` uses                                     | 29        | `words`            | [#2415](https://github.com/bhouston/verifyscript/issues/2415), [#2421](https://github.com/bhouston/verifyscript/issues/2421), [#2431](https://github.com/bhouston/verifyscript/issues/2431), [#2432](https://github.com/bhouston/verifyscript/issues/2432), [#2468](https://github.com/bhouston/verifyscript/issues/2468), [#2564](https://github.com/bhouston/verifyscript/issues/2564), [#2572](https://github.com/bhouston/verifyscript/issues/2572), [#2622](https://github.com/bhouston/verifyscript/issues/2622) |
| An object with any keys as a result, and a union of such an object with another object or an array                                        | 29        | `groupBy`          | [#2620](https://github.com/bhouston/verifyscript/issues/2620), [#2651](https://github.com/bhouston/verifyscript/issues/2651), [#2782](https://github.com/bhouston/verifyscript/issues/2782)                                                                                                                                                                                                                                                                                                                            |
| A field, a method, `Object.keys` or `?.` of a value of the type `any` or `unknown`                                                        | 29        | compat `functions` | [#2460](https://github.com/bhouston/verifyscript/issues/2460), [#2619](https://github.com/bhouston/verifyscript/issues/2619), [#2645](https://github.com/bhouston/verifyscript/issues/2645), [#2750](https://github.com/bhouston/verifyscript/issues/2750), [#2751](https://github.com/bhouston/verifyscript/issues/2751), [#2752](https://github.com/bhouston/verifyscript/issues/2752)                                                                                                                               |
| A call of a function parameter that can change something, takes or returns `unknown`, has a rest parameter or can be missing              | 26        | `isEqualWith`      | [#491](https://github.com/bhouston/verifyscript/issues/491), [#2753](https://github.com/bhouston/verifyscript/issues/2753), [#2754](https://github.com/bhouston/verifyscript/issues/2754), [#2755](https://github.com/bhouston/verifyscript/issues/2755), [#2756](https://github.com/bhouston/verifyscript/issues/2756), [#2757](https://github.com/bhouston/verifyscript/issues/2757)                                                                                                                                 |
| Arithmetic, a comparison or a conversion of a value of the type `any`                                                                     | 24        | compat `round`     | [#2749](https://github.com/bhouston/verifyscript/issues/2749), [#2758](https://github.com/bhouston/verifyscript/issues/2758), [#2759](https://github.com/bhouston/verifyscript/issues/2759)                                                                                                                                                                                                                                                                                                                            |
| A default value that is a function, an array, a new `Map` or a cast, and a default for a parameter of the type `any`                      | 24        | `flatten`          | [#2647](https://github.com/bhouston/verifyscript/issues/2647), [#2760](https://github.com/bhouston/verifyscript/issues/2760)                                                                                                                                                                                                                                                                                                                                                                                           |
| A `Map` or `Set` with keys of a type parameter or values of the type `any`, or built from an array                                        | 22        | `uniq`             | [#2454](https://github.com/bhouston/verifyscript/issues/2454), [#2462](https://github.com/bhouston/verifyscript/issues/2462), [#2632](https://github.com/bhouston/verifyscript/issues/2632), [#2723](https://github.com/bhouston/verifyscript/issues/2723), [#2761](https://github.com/bhouston/verifyscript/issues/2761)                                                                                                                                                                                              |
| `arguments`, `call`, `for...in` and the prototype of an object                                                                            | 22        | `isPlainObject`    | By design: [`arguments`](../supported/older-javascript.md#arguments), [`call`](../supported/older-javascript.md#call-apply-and-bind), [`for...in`](../supported/older-javascript.md#for-in), [prototypes](../supported/older-javascript.md#changing-the-prototype-of-an-object)                                                                                                                                                                                                                                        |
| A parameter that is a function, a key, a pair or an object                                                                                | 19        | compat `takeWhile` | [#2287](https://github.com/bhouston/verifyscript/issues/2287), [#2696](https://github.com/bhouston/verifyscript/issues/2696), [#2762](https://github.com/bhouston/verifyscript/issues/2762)                                                                                                                                                                                                                                                                                                                            |
| A path that is a key or an array of keys                                                                                                  | 16        | compat `get`       | [#2277](https://github.com/bhouston/verifyscript/issues/2277), [#2679](https://github.com/bhouston/verifyscript/issues/2679)                                                                                                                                                                                                                                                                                                                                                                                           |
| Texts: the result types `Capitalize<T>` and `Uppercase<T>`, `Array.from` of a text, padding with a variable text, and bytes               | 15        | `capitalize`       | [#2212](https://github.com/bhouston/verifyscript/issues/2212), [#2290](https://github.com/bhouston/verifyscript/issues/2290), [#2433](https://github.com/bhouston/verifyscript/issues/2433), [#2675](https://github.com/bhouston/verifyscript/issues/2675), [#2763](https://github.com/bhouston/verifyscript/issues/2763), [#2764](https://github.com/bhouston/verifyscript/issues/2764), [#2765](https://github.com/bhouston/verifyscript/issues/2765), [#2766](https://github.com/bhouston/verifyscript/issues/2766) |
| A type calculated from the type of an object, such as `T[keyof T]`, `Omit<T, K>` or `T & S`                                               | 15        | `mapValues`        | [#2767](https://github.com/bhouston/verifyscript/issues/2767)                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Arrays of arrays, and tuples with arrays or values of a type parameter                                                                    | 14        | `partition`        | [#2642](https://github.com/bhouston/verifyscript/issues/2642), [#2643](https://github.com/bhouston/verifyscript/issues/2643), [#2671](https://github.com/bhouston/verifyscript/issues/2671), [#2679](https://github.com/bhouston/verifyscript/issues/2679), [#2703](https://github.com/bhouston/verifyscript/issues/2703), [#2768](https://github.com/bhouston/verifyscript/issues/2768)                                                                                                                               |
| Async functions with type parameters, and functions that return a promise                                                                 | 14        | `retry`            | [#2597](https://github.com/bhouston/verifyscript/issues/2597), [#2598](https://github.com/bhouston/verifyscript/issues/2598), [#2600](https://github.com/bhouston/verifyscript/issues/2600). Type parameters are refused on purpose, because their values can be promises.                                                                                                                                                                                                                                             |
| Iterators as parameters or results                                                                                                        | 13        | `scan`             | [#2282](https://github.com/bhouston/verifyscript/issues/2282), [#2769](https://github.com/bhouston/verifyscript/issues/2769)                                                                                                                                                                                                                                                                                                                                                                                           |
| A union with a type parameter, such as `T \| U`, and `typeof` or `<` on a value of a type parameter                                       | 10        | compat `defaultTo` | [#2770](https://github.com/bhouston/verifyscript/issues/2770), [#2771](https://github.com/bhouston/verifyscript/issues/2771)                                                                                                                                                                                                                                                                                                                                                                                           |
| A function that changes an array parameter with elements of a type parameter, or swaps two elements                                       | 9         | `shuffle`          | [#2683](https://github.com/bhouston/verifyscript/issues/2683), [#2721](https://github.com/bhouston/verifyscript/issues/2721), [#2772](https://github.com/bhouston/verifyscript/issues/2772), [#2773](https://github.com/bhouston/verifyscript/issues/2773)                                                                                                                                                                                                                                                             |
| `globalThis`, `window.document` and `process`, and module tables that a loop fills or a function returns                                  | 7         | `isNode`           | [#2362](https://github.com/bhouston/verifyscript/issues/2362), [#2626](https://github.com/bhouston/verifyscript/issues/2626), [#2627](https://github.com/bhouston/verifyscript/issues/2627), [#2662](https://github.com/bhouston/verifyscript/issues/2662), [#2774](https://github.com/bhouston/verifyscript/issues/2774)                                                                                                                                                                                              |
| `sort` of numbers with another comparison than `a - b`, and `sort` of bigints or texts                                                    | 5         | `percentile`       | [#2775](https://github.com/bhouston/verifyscript/issues/2775)                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| An array made with `new Array(n)`, if a loop does not fill it directly after that in ascending order                                      | 4         | `at`               | [By design](../supported/older-javascript.md#arrays-with-holes)                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| An `Error` as a parameter, `{}` as a result of the type `any`, a call of `JSON.parse` without using its result, and a function expression | 4         | `invariant`        | [#2776](https://github.com/bhouston/verifyscript/issues/2776), [#2777](https://github.com/bhouston/verifyscript/issues/2777), [#2778](https://github.com/bhouston/verifyscript/issues/2778), [#2779](https://github.com/bhouston/verifyscript/issues/2779)                                                                                                                                                                                                                                                             |
| An empty function, which has no behavior to state                                                                                         | 3         | `noop`             | None                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

The `every` contract assumes a pure predicate. A callback that changes a captured variable, such as a counter of visited entries, does not meet that assumption ([#491](https://github.com/bhouston/verifyscript/issues/491)).

The check flags 69 calls where unchecked code must meet a precondition.

[`vsc check --review`](../ai-agents.md#review-the-contract) finds that 67 of the 192 contracts, helpers included, allow only one result for each permitted input, and 40 of these repeat the body of the function. Another 85 allow more than one result for some input. The review gives no answer for the other 40.
