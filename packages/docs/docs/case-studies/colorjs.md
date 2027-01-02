---
title: Formal Verification of Color.js
sidebar_label: Color.js
---

# Formal Verification of Color.js

[Color.js](https://github.com/color-js/color.js) converts, interpolates and serializes colors. We used VerifyScript to formally check contracts on **28 functions and methods** and found **3 bugs**.

## Run it yourself

Check out the branch and run the verification:

```sh
git clone --branch verifyscript-case-study https://github.com/bhouston/color.js.git
cd color.js
npm install
npm run verify
```

## Example contract

The `copySign` helper takes the magnitude from `to` and the sign from `from`. The second precondition excludes both signs of zero as the source of the sign.

```js
/**
 * @requires !Number.isNaN(to)
 * @requires from < 0 || from > 0
 * @ensures Math.abs(result) === Math.abs(to)
 * @ensures from > 0 || result <= 0
 * @ensures from < 0 || result >= 0
 */
```

`copySign` preserves magnitude and puts the result on the correct side of zero under these assumptions. The inequalities allow either sign of a zero result.

## Bugs found

| Bug                                                                                                                                                                      | Affected                                                           |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------ |
| **Small numbers lose significant digits.** Below 0.1, rounding uses a fixed number of decimal places. With the default precision, `0.000012345` is written as `0.00001`. | `Color.getAll`, `Color.toString`, `serializeNumber`, `toPrecision` |
| **The sign is wrong when either argument is zero.** `copySign(5, 0)` gives −5.                                                                                           | `copySign`                                                         |
| **The midpoint overflows 32 bits.** A search at an offset of 2^30 returns the wrong position.                                                                            | `bisectLeft`                                                       |

### Significant digits disappear in small numbers

The helper `toPrecision` promises significant digits. For numbers below 0.1, it counts zero digits in the integer part and rounds to a fixed number of decimal places. We reproduced the loss in Node, including in the string produced by the serializer.

```js
import { toPrecision, serializeNumber } from './src/util.js';

toPrecision(0.001234, 2); // 0, expected 0.0012
serializeNumber(0.001234, { precision: 2 }); // "0"
```

### Copying the sign of positive zero depends on the destination

`copySign(5, +0)` gives `-5`, while `copySign(-5, +0)` gives `5`. Neither nonzero input has a `Math.sign` equal to zero, so the helper negates both inputs. This runtime example explains the nonzero sign precondition in the proof.

### Binary search overflows at a large offset

The bounds needed for the midpoint calculation led to a runtime example. The search interval contains a single zero. Searching for one should return the position immediately after it.

```js
import { bisectLeft } from './src/util.js';

const start = 2 ** 30;
const values = new Array(start + 1);
values[start] = 0;
bisectLeft(values, 1, start, start + 1); // 1073741824, expected 1073741825
```

The array is sparse outside the search interval. The expression `(lo + hi) >> 1` converts the sum to a signed 32-bit integer. The resulting negative index reads `undefined`, so the search returns the wrong end of the interval. The verified contract limits the array length to 1,073,741,823 and requires valid bounds. It establishes an in-bounds insertion position, leaving sortedness and the exact insertion point open.

## Why coverage stops here

Color spaces register conversion functions on objects. Checking `Color.defineFunction` involves functions passed around as values ([#491](https://github.com/bhouston/verifyscript/issues/491)). The coordinate calculations also depend on tables and constants assembled from other values ([#2785](https://github.com/bhouston/verifyscript/issues/2785)). The proofs assume ordinary number inputs and standard array iteration. The `constrain` contract covers angles that are safe integers.
