---
title: Formal Verification of Immer
sidebar_label: Immer
---

# Formal Verification of Immer

[Immer](https://github.com/immerjs/immer) creates immutable updates from operations on a draft. We verified contracts on **13 of 197 functions and methods** and found that `slice` with a fraction gives empty elements if a plugin is enabled.

[Proof levels and contract strength](index.md#proof-levels-and-contract-strength) in the batch review of 13 study proofs

| Core | Under assumptions | Independent exact | Repeated exact | Loose | Undecided | Missing |
| ---: | ----------------: | ----------------: | -------------: | ----: | --------: | ------: |
|    0 |                13 |                 3 |              4 |     2 |         4 |       0 |

## Run it yourself

```sh
git clone --branch verifyscript-contracts https://github.com/bhouston/immer.git
cd immer
yarn install --frozen-lockfile
yarn verify
```

The batch review reproduced all 13 contract proofs.

## Example contract

The [`is` helper](https://github.com/bhouston/immer/blob/verifyscript-contracts/src/utils/common.ts) compares two binary64 numbers. The proof covers the two cases where strict equality differs from `Object.is`. It treats two `NaN` values as equal and distinguishes the two signs of zero.

```js
/**
 * @param {float64} x
 * @param {float64} y
 * @returns {boolean}
 * @ensures result === Object.is(x, y)
 */
```

In the same module, `isArrayIndex` accepts a safe integer exactly when it falls between 0 and 4,294,967,295 inclusive. The proof excludes string keys. It specifies the helper’s classification, leaving the behavior of proxy traps and subsequent updates unchecked.

The TypeScript import graph includes module-level assignments to proxy traps. The [preparation script](https://github.com/bhouston/immer/blob/verifyscript-contracts/prepare-verifyscript.mjs) uses Node’s `stripTypeScriptTypes` to erase types in three source modules for isolated JavaScript verification. It keeps the implementations and their contract comments together.

## Bugs found

| Bug                                                                                                                                                                                                      | Affected             |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------- |
| **A fraction as the position of `slice` gives empty elements.** With the plugin `enableArrayMethods`, `slice(1.5)` on the draft of a list with three elements returns two elements that are `undefined`. | `enableArrayMethods` |

### slice of a draft reads elements between two positions

The [array methods plugin](https://github.com/immerjs/immer/blob/main/website/docs/array-methods.md) replaces methods such as `slice` to make them faster. JavaScript cuts a fraction from a position and takes `NaN` for 0. The plugin uses the numbers as they are.

```js
import { enableArrayMethods, produce } from 'immer';

enableArrayMethods();
produce([1, 2, 3], (draft) => {
  draft.slice(1.5); // [undefined, undefined], expected [2, 3]
  draft.slice(0, 1.5); // [1, 2], expected [1]
  draft.slice(NaN); // [], expected [1, 2, 3]
});
```

Without the plugin, all three calls give the expected result. We noticed this in `normalizeSliceIndex` in the [plugin](https://github.com/bhouston/immer/blob/verifyscript-contracts/src/plugins/arrayMethods.ts) while reading it for a contract.

## An internal helper accepts one index too many

The [index helper](https://github.com/bhouston/immer/blob/verifyscript-contracts/src/utils/common.ts) accepts 4,294,967,295. In JavaScript that key names an ordinary property. Assigning it leaves the array length unchanged.

```js
import { isArrayIndex } from './src/utils/common.ts';
const values = [];
values[4294967295] = 1;
isArrayIndex(4294967295); // true
values.length; // 0
```

We reproduced this in Node using `tsx`. To check the JavaScript upper bound, we replaced the postcondition in a local copy with the following clauses. The unrestricted check reached the solver budget, so we restricted the input to the boundary.

```js
/**
 * @requires value === 4294967295
 * @ensures result === (value >= 0 && value < 4294967295)
 */
```

VerifyScript reported `value = 4294967295, $result = true`. This is a mismatch in the helper. Immer [excludes extra array properties from its supported data](https://github.com/immerjs/immer/blob/main/website/docs/supported-behavior.md). We established no effect on supported public operations.

## Settings, casts and predicates

The [settings proofs](https://github.com/bhouston/immer/blob/verifyscript-contracts/src/core/immerClass.ts) check that the three boolean setters store the requested values and that the strict iteration query reads its corresponding flag. The field and argument annotations assume boolean settings, so the proof leaves out the `"class_only"` option of the shallow copy.

The [cast functions](https://github.com/bhouston/immer/blob/verifyscript-contracts/src/immer.ts) return the same value according to `Object.is`. The [type predicates](https://github.com/bhouston/immer/blob/verifyscript-contracts/src/utils/common.ts) check boolean, object and function classification. The map and set proofs rule out primitive inputs as matches. They do not establish the contents of a collection.

We scanned the production source and tried specific contracts on 22 functions and methods. Seven arrow bindings use `const` in place of `let` on the fork. We checked that the bindings have no reassignments, exercised the casts, predicates and settings in Node and ran `yarn test:size` on both trees. The full import measured 8,966 bytes in each run.

## Why coverage stops here

Half of the functions of Immer are inside another function. Each plugin declares all its functions in one `enable` function, and support for closures would extend coverage the most. Most other functions work on the state of a draft, which is a union of four kinds of objects, or on values of any type. They find the state through a member with a symbol as its name.

The table lists all 184 functions that are not verified. Some have more than one blocker, and the table counts them once. The total covers `src` without constructors, and includes functions inside other functions.

| Limitation                                                                                                                                                                               | Functions | Example               | Issue                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- | --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Functions inside another function, and callbacks. This includes the classes for drafts of a `Map` or a `Set`, which are declared in `enableMapSet`                                       | 97        | `normalizeSliceIndex` | [#491](https://github.com/bhouston/verifyscript/issues/491), [#2303](https://github.com/bhouston/verifyscript/issues/2303)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| The state of a draft or a `produce` call as a parameter that the function changes. It is a union of objects, with lists of objects, callbacks and a state of the same type in its fields | 24        | `markStateFinalized`  | [#491](https://github.com/bhouston/verifyscript/issues/491), [#2194](https://github.com/bhouston/verifyscript/issues/2194), [#2639](https://github.com/bhouston/verifyscript/issues/2639), [#2644](https://github.com/bhouston/verifyscript/issues/2644), [#2700](https://github.com/bhouston/verifyscript/issues/2700), [#2703](https://github.com/bhouston/verifyscript/issues/2703), [#2752](https://github.com/bhouston/verifyscript/issues/2752), [#2865](https://github.com/bhouston/verifyscript/issues/2865), [#2919](https://github.com/bhouston/verifyscript/issues/2919), [#2920](https://github.com/bhouston/verifyscript/issues/2920) |
| Proxy traps: functions in an object with a declared type, `in` with a variable key, and `Reflect`                                                                                        | 18        | `objectTraps.has`     | [#2602](https://github.com/bhouston/verifyscript/issues/2602), [#2840](https://github.com/bhouston/verifyscript/issues/2840). [On purpose](../unsupported.md#proxy-and-reflect) for `Reflect`, and for [functions assigned to a field](../supported/older-javascript.md#functions-assigned-to-a-field)                                                                                                                                                                                                                                                                                                                                             |
| Fields and symbol members of a value of the type `any`, and a parameter default that calls a function                                                                                    | 13        | `isDraft`             | [#2750](https://github.com/bhouston/verifyscript/issues/2750), [#2921](https://github.com/bhouston/verifyscript/issues/2921)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Prototypes, property descriptors, `Object.freeze` and `Object.isFrozen`                                                                                                                  | 9         | `isPlainObject`       | [On purpose](../supported/older-javascript.md#changing-the-prototype-of-an-object) for prototypes, [#2783](https://github.com/bhouston/verifyscript/issues/2783), [#2855](https://github.com/bhouston/verifyscript/issues/2855), [#2922](https://github.com/bhouston/verifyscript/issues/2922), [#2923](https://github.com/bhouston/verifyscript/issues/2923)                                                                                                                                                                                                                                                                                      |
| Methods of `Immer`: arrow functions in a class field, type parameters, and lists of patches                                                                                              | 5         | `Immer.createDraft`   | [#2499](https://github.com/bhouston/verifyscript/issues/2499), [#2611](https://github.com/bhouston/verifyscript/issues/2611), [#2673](https://github.com/bhouston/verifyscript/issues/2673), [#2872](https://github.com/bhouston/verifyscript/issues/2872), [#2924](https://github.com/bhouston/verifyscript/issues/2924)                                                                                                                                                                                                                                                                                                                          |
| Error messages that are functions in a list                                                                                                                                              | 5         | `errors`              | [#2601](https://github.com/bhouston/verifyscript/issues/2601)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| The table of plugins, which the program fills, and types that are calculated from its keys                                                                                               | 4         | `getPlugin`           | [#2685](https://github.com/bhouston/verifyscript/issues/2685), [#2767](https://github.com/bhouston/verifyscript/issues/2767)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| A module variable that holds the current `produce` call                                                                                                                                  | 3         | `leaveScope`          | [#2623](https://github.com/bhouston/verifyscript/issues/2623)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Functions that never return                                                                                                                                                              | 2         | `die`                 | [#2593](https://github.com/bhouston/verifyscript/issues/2593), [#2728](https://github.com/bhouston/verifyscript/issues/2728)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Maps and Sets with keys of the type `any` or `unknown`                                                                                                                                   | 2         | `hasAssignedIndex`    | [#2723](https://github.com/bhouston/verifyscript/issues/2723)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| A read past the end of a text, which gives `NaN`                                                                                                                                         | 1         | `isIndexKey`          | [On purpose](../strings.md)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| An empty function, which has nothing to promise                                                                                                                                          | 1         | `never_used`          | Not a limitation                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

Many of these functions also compare with `ArchType`, an enum. VerifyScript leaves out enums [on purpose](../unsupported.md#enums), and a union of the numbers takes their place.

## Scope

[`vsc check --review`](../ai-agents.md#review-the-contract) finds that 7 of the 13 contracts allow only one result for each permitted input, and 4 of these repeat the body of the function. Another 2 allow more than one result for some input. The review gives no answer for the other 4.

## Comparing check settings

The [configuration trial](https://github.com/bhouston/verifyscript/actions/runs/53259409430) verified 13 contracts in each of five runs on the same inputs. Modular checking kept each invocation in one batch. Assuming stable globals or no external aliases added no coverage. See [how to interpret these checks](index.md#comparing-check-settings).
