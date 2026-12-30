---
title: Verifying Color.js with VerifyScript
sidebar_label: Color.js
---

# Verifying Color.js with VerifyScript

[Color.js](https://github.com/color-js/color.js) converts, interpolates and serializes colors. We verified **20 of 388 functions and methods** across the [numeric utilities](https://github.com/bhouston/color.js/blob/verifyscript-contracts/src/util.js), color spaces and contrast functions.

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

## What the contracts establish

```js
/**
 * @requires !Number.isNaN(to)
 * @requires from < 0 || from > 0
 * @ensures Math.abs(result) === Math.abs(to)
 * @ensures from > 0 || result <= 0
 * @ensures from < 0 || result >= 0
 */
```

`copySign` preserves magnitude and puts the result on the correct side of zero under these assumptions. The inequalities allow either sign of a zero result. `clamp` keeps a non-NaN value within ordered bounds and preserves values already in range. `isNone` recognizes exactly `null`, and `skipNone` replaces it with zero while preserving numbers. `zdiv` returns positive zero for either zero divisor and otherwise agrees with JavaScript division.

For [APCA contrast](https://github.com/bhouston/color.js/blob/verifyscript-contracts/src/contrast/APCA.js), the black-level correction never lowers a normalized input and leaves values at or above 0.022 unchanged. Linearization maps the interval from −1 to 1 back into itself. The [HCT lightness helpers](https://github.com/bhouston/color.js/blob/verifyscript-contracts/src/spaces/hct.js) preserve zero on their normalized domains. Other contracts cover missing coordinates, signed powers, dot products, the shape and values of the two Okhsl slopes, and selected polynomial endpoints.

## Coverage and limits

The inventory includes 142 top-level function declarations, two variable-bound functions, 45 class members, 64 object methods and 135 other callbacks or nested functions. Trials on 30 numeric helpers included the Helmlab trigonometric series and the Okhsl square root. The solver reached its resource limit on those expressions and on the zero endpoint of inverse interpolation. The angle proof covers safe integers because a fractional remainder modulo 360 remains unsupported ([#1425](https://github.com/bhouston/verifyscript/issues/1425)).

The study branch replaces three uses of numeric exponentiation with `Math.pow`, spells out two coordinate reads and compares missing values directly with `null`. The [comparison script](https://github.com/bhouston/color.js/blob/verifyscript-contracts/verifyscript-equivalence.mjs) checked 10,284 results against the original source. The proofs assume ordinary number inputs and arrays with standard iteration. They leave the full conversion pipeline and the rounding scale in `toPrecision` unchecked.

[`vsc check --review`](../ai-agents.md#review-the-contract) finds that 5 of the 20 contracts allow only one result for each permitted input, and 1 of these repeats the body of the function. Another 14 allow more than one result for some input. The review gives no answer for the last one.

## Run it yourself

From the [study branch](https://github.com/bhouston/color.js/tree/verifyscript-contracts), check the contracts and run the [three reproductions](https://github.com/bhouston/color.js/blob/verifyscript-contracts/verifyscript-repro.mjs).

```sh
vsc check --isolated --mixed -p verifyscript.tsconfig.json
node verifyscript-repro.mjs
```
