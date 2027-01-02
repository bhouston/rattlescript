---
title: Formal Verification of Color.js
sidebar_label: Color.js
---

# Formal Verification of Color.js

[Color.js](https://github.com/color-js/color.js) converts, interpolates and serializes colors. We verified **28 of 388 functions and methods** across the [numeric utilities](https://github.com/bhouston/color.js/blob/verifyscript-contracts/src/util.js), color spaces and contrast functions.

[Proof levels and contract strength](index.md#proof-levels-and-contract-strength) in the batch review of 28 study proofs

| Core | Under assumptions | Independent exact | Repeated exact | Loose | Undecided | Missing |
| ---: | ----------------: | ----------------: | -------------: | ----: | --------: | ------: |
|    0 |                28 |                 4 |              1 |    20 |         3 |       0 |

## Run it yourself

```sh
git clone --branch verifyscript-contracts https://github.com/bhouston/color.js.git
cd color.js
npm install
npm run verify
```

The batch review reproduced all 28 contract proofs.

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

## What the contracts establish

`clamp` keeps a non-NaN value within ordered bounds and preserves values already in range. `isNone` recognizes exactly `null`, and `skipNone` replaces it with zero while preserving numbers. `zdiv` returns positive zero for either zero divisor and otherwise agrees with JavaScript division.

For [APCA contrast](https://github.com/bhouston/color.js/blob/verifyscript-contracts/src/contrast/APCA.js), the black-level correction never lowers a normalized input and leaves values at or above 0.022 unchanged. Linearization maps the interval from −1 to 1 back into itself. The [HCT lightness helpers](https://github.com/bhouston/color.js/blob/verifyscript-contracts/src/spaces/hct.js) preserve zero on their normalized domains. Other contracts cover missing coordinates, signed powers, dot products, the shape and values of the two Okhsl slopes, selected polynomial endpoints, the distances that limit the chroma in HSLuv and HPLuv, and the unit of a coordinate type. Inverse interpolation gives exactly 0 at the start and exactly 1 at the end of an interval with bounds up to one million.

## Why coverage stops here

Color.js registers each color space as an object with conversion functions, and most of its public functions take a color as a text or as one of several object types. Support for closures would extend coverage the most, followed by contracts on functions in an object literal and parameters with such a union type.

The table lists all 360 functions that are not verified. Some have more than one blocker, and the table counts them once. The total covers the `src` folder: 144 top-level functions, 45 class members, 70 functions in object literals, and 129 callbacks and functions inside other functions. VerifyScript always checks with the option `strict`, and the project compiles without it. The type errors that remain with `strict` stop many functions too. For these, the table names the blocker that is left without the errors.

| Limitation                                                                                                                                 | Functions | Example                          | Issue                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------------------------------------------------------------------------------------------------------------------------------ | --------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Functions inside another function, and callbacks                                                                                           | 129       | `func` in `Color.defineFunction` | [#491](https://github.com/bhouston/verifyscript/issues/491)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Functions in an object literal, mostly `toBase` and `fromBase` in the options of `new ColorSpace(…)`                                       | 70        | `toBase` in `hsl.js`             | [#2601](https://github.com/bhouston/verifyscript/issues/2601)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| A parameter that is a text or one of several object types, or a text or an array. Colors have such a type                                  | 36        | `getColor`                       | [#2897](https://github.com/bhouston/verifyscript/issues/2897)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Methods that use a field with a dictionary, a pair or a list of instances, or have a pair or a union as a result or a parameter            | 22        | `ColorSpace.equals`              | [#2611](https://github.com/bhouston/verifyscript/issues/2611), [#2716](https://github.com/bhouston/verifyscript/issues/2716), [#2718](https://github.com/bhouston/verifyscript/issues/2718), [#2869](https://github.com/bhouston/verifyscript/issues/2869), [#2909](https://github.com/bhouston/verifyscript/issues/2909), [#2910](https://github.com/bhouston/verifyscript/issues/2910), [#2911](https://github.com/bhouston/verifyscript/issues/2911), [#2912](https://github.com/bhouston/verifyscript/issues/2912), [#2913](https://github.com/bhouston/verifyscript/issues/2913). [`for...in`](../supported/older-javascript.md#for-in) is refused on purpose. |
| Arrays with a fixed length: a matrix as a tuple of tuples, `map` and `slice` as a tuple, a `let` pattern, a comparison and a default value | 18        | `findCusp`                       | [#2200](https://github.com/bhouston/verifyscript/issues/2200), [#2419](https://github.com/bhouston/verifyscript/issues/2419), [#2647](https://github.com/bhouston/verifyscript/issues/2647), [#2768](https://github.com/bhouston/verifyscript/issues/2768), [#2901](https://github.com/bhouston/verifyscript/issues/2901), [#2902](https://github.com/bhouston/verifyscript/issues/2902)                                                                                                                                                                                                                                                                            |
| Constants with unknown contents: tables of arrays, and values from a table, a length, a calculation or a call                              | 13        | `hueQuadrature`                  | [#2284](https://github.com/bhouston/verifyscript/issues/2284), [#2434](https://github.com/bhouston/verifyscript/issues/2434), [#2528](https://github.com/bhouston/verifyscript/issues/2528), [#2555](https://github.com/bhouston/verifyscript/issues/2555), [#2785](https://github.com/bhouston/verifyscript/issues/2785), [#2903](https://github.com/bhouston/verifyscript/issues/2903). Exported tables that are not frozen and [`arguments`](../supported/older-javascript.md#arguments) are refused on purpose.                                                                                                                                                 |
| Static methods that use `this` as a value or write to a table in a static field                                                            | 11        | `ColorSpace.register`            | [#2907](https://github.com/bhouston/verifyscript/issues/2907), [#2908](https://github.com/bhouston/verifyscript/issues/2908)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `Math` functions that a pattern takes, as in `const { cos, sin } = Math`                                                                   | 11        | `hueDelta`                       | [#2899](https://github.com/bhouston/verifyscript/issues/2899)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Methods that a constructor or a definition on the prototype can replace                                                                    | 9         | `ColorSpace.inGamut`             | [On purpose](../verification.md#changes-to-built-ins-prototypes-and-methods)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Matrices as arrays of arrays that a function builds, changes or returns in a pair                                                          | 9         | `lu`                             | [#2642](https://github.com/bhouston/verifyscript/issues/2642), [#2768](https://github.com/bhouston/verifyscript/issues/2768), [#2904](https://github.com/bhouston/verifyscript/issues/2904), [#2905](https://github.com/bhouston/verifyscript/issues/2905), [#2906](https://github.com/bhouston/verifyscript/issues/2906)                                                                                                                                                                                                                                                                                                                                           |
| Default exports of a function without a name                                                                                               | 8         | `deltaE2000.js`                  | [#2898](https://github.com/bhouston/verifyscript/issues/2898)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Powers with a fraction or a variable as the exponent, and the text of a fraction                                                           | 6         | `toPrecision`                    | [#2433](https://github.com/bhouston/verifyscript/issues/2433), [#2676](https://github.com/bhouston/verifyscript/issues/2676), [#2914](https://github.com/bhouston/verifyscript/issues/2914)                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Formulas that the solver leaves open                                                                                                       | 4         | `toe`                            | [#2915](https://github.com/bhouston/verifyscript/issues/2915), [#2916](https://github.com/bhouston/verifyscript/issues/2916)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| The class `Color` as a parameter                                                                                                           | 4         | `addSpaceAccessors`              | [#2900](https://github.com/bhouston/verifyscript/issues/2900)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Tests of the type of an unknown value                                                                                                      | 4         | `isInstance`                     | [#2495](https://github.com/bhouston/verifyscript/issues/2495). [`call`](../supported/older-javascript.md#call-apply-and-bind) is refused on purpose.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Objects whose fields are added later, `forEach` with a sum, and chains of objects of the same class                                        | 4         | `environment`                    | [#2194](https://github.com/bhouston/verifyscript/issues/2194), [#2672](https://github.com/bhouston/verifyscript/issues/2672), [#2917](https://github.com/bhouston/verifyscript/issues/2917)                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Classes and functions with a suppressed type error                                                                                         | 2         | `fromCam16`                      | [On purpose](../tsconfig.md#suppressed-type-errors), and [#2285](https://github.com/bhouston/verifyscript/issues/2285)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

Other limitations made us rewrite code or drop a claim:

- A power such as `x ** exp` is unsupported if the exponent is a variable ([#2676](https://github.com/bhouston/verifyscript/issues/2676)). The branch writes three powers with `Math.pow`, two of them for this reason.
- The square of a sine is not known to be at most 1 ([#2529](https://github.com/bhouston/verifyscript/issues/2529)), so the contract of `enrichGate` gives only the lower limit 0.

The study branch also spells out two coordinate reads and compares missing values directly with `null`. The [comparison script](https://github.com/bhouston/color.js/blob/verifyscript-contracts/verifyscript-equivalence.mjs) checked 10,284 results against the original source. The proofs assume ordinary number inputs and arrays with standard iteration. The contract of `constrain` covers angles that are safe integers. The proofs leave the full conversion pipeline and the rounding scale in `toPrecision` unchecked.

[`vsc check --review`](../ai-agents.md#review-the-contract) finds that 5 of the 28 contracts allow only one result for each permitted input, and 1 of these repeats the body of the function. Another 20 allow more than one result for some input. The review gives no answer for the other 3.

## Comparing check settings

The [configuration trial](https://github.com/bhouston/verifyscript/actions/runs/53258249073) verified 28 contracts in each of five runs on the same inputs. Modular checking kept each invocation in one batch. Assuming stable globals or no external aliases added no coverage. See [how to interpret these checks](index.md#comparing-check-settings).
