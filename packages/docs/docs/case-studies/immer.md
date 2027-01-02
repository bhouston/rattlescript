---
title: Formal Verification of Immer
sidebar_label: Immer
---

# Formal Verification of Immer

[Immer](https://github.com/immerjs/immer) creates immutable updates from operations on a draft. We used VerifyScript to formally check contracts on **13 functions and methods** and found **1 bug**.

## Run it yourself

Check out the branch and run the verification:

```sh
git clone --branch verifyscript-case-study https://github.com/bhouston/immer.git
cd immer
yarn install --frozen-lockfile
yarn verify
```

## Example contract

The [`is` helper](https://github.com/bhouston/immer/blob/verifyscript-case-study/src/utils/common.ts) compares two binary64 numbers. The proof covers the two cases where strict equality differs from `Object.is`. It treats two `NaN` values as equal and distinguishes the two signs of zero.

```js
/**
 * @param {float64} x
 * @param {float64} y
 * @returns {boolean}
 * @ensures result === Object.is(x, y)
 */
```

In the same module, `isArrayIndex` accepts a safe integer exactly when it falls between 0 and 4,294,967,295 inclusive. The proof excludes string keys. It specifies the helper’s classification, leaving the behavior of proxy traps and subsequent updates unchecked.

The root [verification config](https://github.com/bhouston/immer/blob/verifyscript-case-study/verify.config.js) selects three TypeScript modules. VerifyScript checks their JSDoc contracts in isolation and erases the types in memory.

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

Without the plugin, all three calls give the expected result. We noticed this in `normalizeSliceIndex` in the [plugin](https://github.com/bhouston/immer/blob/verifyscript-case-study/src/plugins/arrayMethods.ts) while reading it for a contract.

## An internal helper accepts one index too many

The [index helper](https://github.com/bhouston/immer/blob/verifyscript-case-study/src/utils/common.ts) accepts 4,294,967,295. In JavaScript that key names an ordinary property. Assigning it leaves the array length unchanged.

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

## Why coverage stops here

Plugins define their operations inside an enabling function. Captured draft state limits the checks on nested functions such as `markStateFinalized` ([#491](https://github.com/bhouston/verifyscript/issues/491)). The result of `getPlugin` depends on a type parameter ([#2767](https://github.com/bhouston/verifyscript/issues/2767)). The study checks selected helpers in `immerClass.ts`, `immer.ts` and `common.ts`.
