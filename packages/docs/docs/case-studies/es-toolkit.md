---
title: Formal Verification of es-toolkit
sidebar_label: es-toolkit
---

# Formal Verification of es-toolkit

[es-toolkit](https://github.com/toss/es-toolkit) provides typed JavaScript utilities for collections, objects and strings. We verified contracts on **192 of 1,227 functions and methods** and found that `pullAt` can delete the wrong property when it gets a string index.

[Proof levels and contract strength](index.md#proof-levels-and-contract-strength) for the 192 verified functions and methods

| Core | Under assumptions | Independent exact | Repeated exact | Loose | Undecided | Missing |
| ---: | ----------------: | ----------------: | -------------: | ----: | --------: | ------: |
|  143 |                49 |                33 |             38 |   101 |        20 |       0 |

## Run it yourself

```sh
git clone --branch verifyscript-contracts https://github.com/bhouston/es-toolkit.git
cd es-toolkit
node .yarn/releases/yarn-4.12.0.cjs install --immutable --mode=skip-build
node .yarn/releases/yarn-4.12.0.cjs verify check --review
```

The check reports no diagnostics. The [production inventory](https://github.com/bhouston/verifyscript/blob/main/studies/expansion/projects.json) counts functions and methods in `src`, including callbacks and private helpers. It excludes constructors, tests and declarations without a body.

On Node 26, run `node --import tsx verifyscript.test.mjs` to check selected properties with 5,000 generated inputs each. These tests are separate from the proof count.

## Example contract

[`every`](https://github.com/bhouston/es-toolkit/blob/verifyscript-contracts/src/set/every.ts)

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

**The contract.** We tried to prove that an empty array has no valid index. VerifyScript found that [`isIndex("1", 0)`](https://github.com/bhouston/es-toolkit/blob/verifyscript-contracts/src/compat/_internal/isIndex.ts) returns `true`. The numeric check respects the length. The string check looks only at the digits.

**The error.** [`pullAt`](https://github.com/bhouston/es-toolkit/blob/verifyscript-contracts/src/compat/array/pullAt.ts) reads the requested property, then converts the string to a number for deletion. Beyond the safe integer range, two keys can round to the same number. The TypeScript overloads specify numeric indexes, so this example uses the JavaScript API.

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

The study branch checks eight predicates with plain boolean return types. This preserves their runtime behavior but removes TypeScript narrowing for callers ([#3111](https://github.com/bhouston/verifyscript/issues/3111)).

The compatibility version of [`inRange`](https://github.com/bhouston/es-toolkit/blob/verifyscript-contracts/src/compat/math/inRange.ts) includes the lower endpoint and excludes the upper one for finite bounds, regardless of argument order. With one bound the other endpoint is zero.

The compatibility helpers accept values of any type. Their contracts cover primitive arguments to avoid calling user-defined conversion methods.

- `toNumber` preserves numbers, including negative zero and `NaN`. A symbol or `undefined` gives `NaN`, `null` and `false` give zero, and `true` gives one.
- `toFinite` returns a finite number and `toInteger` an integer. Both return an argument that already is one unchanged.
- `gt`, `gte`, `lt` and `lte` match the corresponding JavaScript operator for two numbers or two strings. They return `false` when either argument is a symbol.

## Why coverage stops here

Most verified functions work on numbers and texts, test the type of a value, or select elements of an array. Most of the others accept values of many types, take or return functions, or work on objects with any keys. This holds in particular for the functions in `compat`, which accept the same arguments as Lodash.

1,035 functions and methods have no verified contract. The table gives examples of obstacles to wider coverage. A function can encounter more than one.

| Limitation                                                                                                                                | Example            | Issue                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A function that is returned or stored, or that calls itself inside another function                                                       | `once`             | [#491](https://github.com/bhouston/verifyscript/issues/491), [#2696](https://github.com/bhouston/verifyscript/issues/2696)                                                                                                                                                                                                                                                                                                                                                                                             |
| `ArrayLike<T>` as a parameter or as an element of a rest parameter, and `Array.from` of it                                                | compat `nth`       | [#2487](https://github.com/bhouston/verifyscript/issues/2487), [#2780](https://github.com/bhouston/verifyscript/issues/2780), [#2781](https://github.com/bhouston/verifyscript/issues/2781)                                                                                                                                                                                                                                                                                                                            |
| Regular expressions with the flag `u`, groups or lookahead, or in a module constant that `match` uses                                     | `words`            | [#2415](https://github.com/bhouston/verifyscript/issues/2415), [#2421](https://github.com/bhouston/verifyscript/issues/2421), [#2431](https://github.com/bhouston/verifyscript/issues/2431), [#2432](https://github.com/bhouston/verifyscript/issues/2432), [#2468](https://github.com/bhouston/verifyscript/issues/2468), [#2564](https://github.com/bhouston/verifyscript/issues/2564), [#2572](https://github.com/bhouston/verifyscript/issues/2572), [#2622](https://github.com/bhouston/verifyscript/issues/2622) |
| An object with any keys as a result, and a union of such an object with another object or an array                                        | `groupBy`          | [#2620](https://github.com/bhouston/verifyscript/issues/2620), [#2651](https://github.com/bhouston/verifyscript/issues/2651), [#2782](https://github.com/bhouston/verifyscript/issues/2782)                                                                                                                                                                                                                                                                                                                            |
| A field, a method, `Object.keys` or `?.` of a value of the type `any` or `unknown`                                                        | compat `functions` | [#2460](https://github.com/bhouston/verifyscript/issues/2460), [#2619](https://github.com/bhouston/verifyscript/issues/2619), [#2645](https://github.com/bhouston/verifyscript/issues/2645), [#2750](https://github.com/bhouston/verifyscript/issues/2750), [#2751](https://github.com/bhouston/verifyscript/issues/2751), [#2752](https://github.com/bhouston/verifyscript/issues/2752)                                                                                                                               |
| A call of a function parameter that can change something, takes or returns `unknown`, has a rest parameter or can be missing              | `isEqualWith`      | [#491](https://github.com/bhouston/verifyscript/issues/491), [#2753](https://github.com/bhouston/verifyscript/issues/2753), [#2754](https://github.com/bhouston/verifyscript/issues/2754), [#2755](https://github.com/bhouston/verifyscript/issues/2755), [#2756](https://github.com/bhouston/verifyscript/issues/2756), [#2757](https://github.com/bhouston/verifyscript/issues/2757)                                                                                                                                 |
| Arithmetic, a comparison or a conversion of a value of the type `any`                                                                     | compat `round`     | [#2749](https://github.com/bhouston/verifyscript/issues/2749), [#2758](https://github.com/bhouston/verifyscript/issues/2758), [#2759](https://github.com/bhouston/verifyscript/issues/2759)                                                                                                                                                                                                                                                                                                                            |
| A default value that is a function, an array, a new `Map` or a cast, and a default for a parameter of the type `any`                      | `flatten`          | [#2647](https://github.com/bhouston/verifyscript/issues/2647), [#2760](https://github.com/bhouston/verifyscript/issues/2760)                                                                                                                                                                                                                                                                                                                                                                                           |
| A `Map` or `Set` with keys of a type parameter or values of the type `any`, or built from an array                                        | `uniq`             | [#2454](https://github.com/bhouston/verifyscript/issues/2454), [#2462](https://github.com/bhouston/verifyscript/issues/2462), [#2632](https://github.com/bhouston/verifyscript/issues/2632), [#2723](https://github.com/bhouston/verifyscript/issues/2723), [#2761](https://github.com/bhouston/verifyscript/issues/2761)                                                                                                                                                                                              |
| `arguments`, `call`, `for...in` and the prototype of an object                                                                            | `isPlainObject`    | By design: [`arguments`](../supported/older-javascript.md#arguments), [`call`](../supported/older-javascript.md#call-apply-and-bind), [`for...in`](../supported/older-javascript.md#for-in), [prototypes](../supported/older-javascript.md#changing-the-prototype-of-an-object)                                                                                                                                                                                                                                        |
| A parameter that is a function, a key, a pair or an object                                                                                | compat `takeWhile` | [#2287](https://github.com/bhouston/verifyscript/issues/2287), [#2696](https://github.com/bhouston/verifyscript/issues/2696), [#2762](https://github.com/bhouston/verifyscript/issues/2762)                                                                                                                                                                                                                                                                                                                            |
| A path that is a key or an array of keys                                                                                                  | compat `get`       | [#2277](https://github.com/bhouston/verifyscript/issues/2277), [#2679](https://github.com/bhouston/verifyscript/issues/2679)                                                                                                                                                                                                                                                                                                                                                                                           |
| Texts: the result types `Capitalize<T>` and `Uppercase<T>`, `Array.from` of a text, padding with a variable text, and bytes               | `capitalize`       | [#2212](https://github.com/bhouston/verifyscript/issues/2212), [#2290](https://github.com/bhouston/verifyscript/issues/2290), [#2433](https://github.com/bhouston/verifyscript/issues/2433), [#2675](https://github.com/bhouston/verifyscript/issues/2675), [#2763](https://github.com/bhouston/verifyscript/issues/2763), [#2764](https://github.com/bhouston/verifyscript/issues/2764), [#2765](https://github.com/bhouston/verifyscript/issues/2765), [#2766](https://github.com/bhouston/verifyscript/issues/2766) |
| A type calculated from the type of an object, such as `T[keyof T]`, `Omit<T, K>` or `T & S`                                               | `mapValues`        | [#2767](https://github.com/bhouston/verifyscript/issues/2767)                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Arrays of arrays, and tuples with arrays or values of a type parameter                                                                    | `partition`        | [#2642](https://github.com/bhouston/verifyscript/issues/2642), [#2643](https://github.com/bhouston/verifyscript/issues/2643), [#2671](https://github.com/bhouston/verifyscript/issues/2671), [#2679](https://github.com/bhouston/verifyscript/issues/2679), [#2703](https://github.com/bhouston/verifyscript/issues/2703), [#2768](https://github.com/bhouston/verifyscript/issues/2768)                                                                                                                               |
| Async functions with type parameters, and functions that return a promise                                                                 | `retry`            | [#2597](https://github.com/bhouston/verifyscript/issues/2597), [#2598](https://github.com/bhouston/verifyscript/issues/2598), [#2600](https://github.com/bhouston/verifyscript/issues/2600). Type parameters are refused on purpose, because their values can be promises.                                                                                                                                                                                                                                             |
| Iterators as parameters or results                                                                                                        | `scan`             | [#2282](https://github.com/bhouston/verifyscript/issues/2282), [#2769](https://github.com/bhouston/verifyscript/issues/2769)                                                                                                                                                                                                                                                                                                                                                                                           |
| A union with a type parameter, such as `T \| U`, and `typeof` or `<` on a value of a type parameter                                       | compat `defaultTo` | [#2770](https://github.com/bhouston/verifyscript/issues/2770), [#2771](https://github.com/bhouston/verifyscript/issues/2771)                                                                                                                                                                                                                                                                                                                                                                                           |
| A function that changes an array parameter with elements of a type parameter, or swaps two elements                                       | `shuffle`          | [#2683](https://github.com/bhouston/verifyscript/issues/2683), [#2721](https://github.com/bhouston/verifyscript/issues/2721), [#2772](https://github.com/bhouston/verifyscript/issues/2772), [#2773](https://github.com/bhouston/verifyscript/issues/2773)                                                                                                                                                                                                                                                             |
| `globalThis`, `window.document` and `process`, and module tables that a loop fills or a function returns                                  | `isNode`           | [#2362](https://github.com/bhouston/verifyscript/issues/2362), [#2626](https://github.com/bhouston/verifyscript/issues/2626), [#2627](https://github.com/bhouston/verifyscript/issues/2627), [#2662](https://github.com/bhouston/verifyscript/issues/2662), [#2774](https://github.com/bhouston/verifyscript/issues/2774)                                                                                                                                                                                              |
| `sort` of numbers with another comparison than `a - b`, and `sort` of bigints or texts                                                    | `percentile`       | [#2775](https://github.com/bhouston/verifyscript/issues/2775)                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| An array made with `new Array(n)`, if a loop does not fill it directly after that in ascending order                                      | `at`               | [By design](../supported/older-javascript.md#arrays-with-holes)                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| An `Error` as a parameter, `{}` as a result of the type `any`, a call of `JSON.parse` without using its result, and a function expression | `invariant`        | [#2776](https://github.com/bhouston/verifyscript/issues/2776), [#2777](https://github.com/bhouston/verifyscript/issues/2777), [#2778](https://github.com/bhouston/verifyscript/issues/2778), [#2779](https://github.com/bhouston/verifyscript/issues/2779)                                                                                                                                                                                                                                                             |
| An empty function, which has no behavior to state                                                                                         | `noop`             | None                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

The `every` contract assumes a pure predicate. A callback that changes a captured variable, such as a counter of visited entries, does not meet that assumption ([#491](https://github.com/bhouston/verifyscript/issues/491)).

[`difference`](https://github.com/bhouston/es-toolkit/blob/verifyscript-contracts/src/array/difference.ts) and `intersection` build a generic set from a read-only array. The checker cannot yet model that constructor ([#4251](https://github.com/bhouston/verifyscript/issues/4251)).

The check flags 69 calls where unchecked code must meet a precondition.

## Comparing check settings

The [configuration trial](https://github.com/bhouston/verifyscript/actions/runs/53258249073) verified 178 contracts in each of five runs on the same inputs. Modular checking kept each invocation in one batch. Either extra assumption made all 132 core proofs conditional. The configuration trial counts the original named exports. The inventory above also includes reviewed production helpers. See [how to interpret these checks](index.md#comparing-check-settings).
