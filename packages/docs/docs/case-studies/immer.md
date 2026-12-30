---
title: Verifying Immer with VerifyScript
sidebar_label: Immer
---

# Verifying Immer with VerifyScript

[Immer](https://github.com/immerjs/immer) creates immutable updates from operations on a draft. We verified contracts on **13 of 197 functions and methods**.

## Bugs found

We found no bugs that reach the public API.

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

## Settings, casts and predicates

The [settings proofs](https://github.com/bhouston/immer/blob/verifyscript-contracts/src/core/immerClass.ts) check that the three boolean setters store the requested values and that the strict iteration query reads its corresponding flag. The field and argument annotations assume boolean settings. The `"class_only"` shallow-copy option needs a union type the checker rejects ([#1498](https://github.com/bhouston/verifyscript/issues/1498)).

The [cast functions](https://github.com/bhouston/immer/blob/verifyscript-contracts/src/immer.ts) return the same value according to `Object.is`. The [type predicates](https://github.com/bhouston/immer/blob/verifyscript-contracts/src/utils/common.ts) check boolean, object and function classification. The map and set proofs rule out primitive inputs as matches. They do not establish the contents of a collection.

We scanned the production source and tried specific contracts on 22 functions and methods. Seven arrow bindings use `const` on the fork because `let` prevents contract recognition ([#1497](https://github.com/bhouston/verifyscript/issues/1497)). We checked that the bindings have no reassignments, exercised the casts, predicates and settings in Node and ran `yarn test:size` on both trees. The full import measured 8,966 bytes in each run.

The [draft predicates](https://github.com/bhouston/immer/blob/verifyscript-contracts/src/utils/common.ts) read an imported symbol, which isolated checking cannot resolve. The state selectors `latest` and `getFinalValue` return object references. Contracts using strings in their place would miss the production values, so those selectors remain outside the count.

[`vsc check --review`](../ai-agents.md#review-the-contract) finds that 7 of the 13 contracts allow only one result for each permitted input, and 4 of these repeat the body of the function. Another 2 allow more than one result for some input. The review gives no answer for the other 4.

## Run it yourself

From the [Immer study branch](https://github.com/bhouston/immer/tree/verifyscript-contracts), run the following with the VerifyScript CLI on your path.

```sh
node prepare-verifyscript.mjs
vsc check --isolated verifyscript-common.js verifyscript-immer.js verifyscript-immerClass.js
```
