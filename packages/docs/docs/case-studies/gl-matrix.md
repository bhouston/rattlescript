---
title: Verifying glMatrix with VerifyScript
sidebar_label: glMatrix
---

# Verifying glMatrix with VerifyScript

[glMatrix](https://github.com/toji/gl-matrix) supplies vector and matrix arithmetic for graphics. We verified **38 of 306 functions and methods**.

## Bugs found

| Bug                                                                                                                                       | Affected                                           |
| ----------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| **Interpolation misses its endpoint.** At `t = 1` the result can differ from the second vector, and a much larger first vector erases it. | `quat.lerp`, `vec2.lerp`, `vec3.lerp`, `vec4.lerp` |

### Interpolation misses the final vector

When the interpolation parameter is one, the output should be the second vector. A [runtime check](https://github.com/bhouston/gl-matrix/blob/verifyscript-contracts/verifyscript-repro.mjs) found the same failure in [vec2](https://github.com/bhouston/gl-matrix/blob/verifyscript-contracts/src/vec2.js), [vec3](https://github.com/bhouston/gl-matrix/blob/verifyscript-contracts/src/vec3.js) and [vec4](https://github.com/bhouston/gl-matrix/blob/verifyscript-contracts/src/vec4.js).

```js
import { lerp } from './src/vec2.js';

const start = new Float32Array([2 ** 55, 2 ** 55]);
const end = new Float32Array([1, 1]);
lerp(new Float32Array(2), start, end, 1); // [0, 0]
```

Both inputs are exactly representable. In `a + t * (b - a)`, the subtraction rounds to `-(2 ** 55)`. Adding the first coordinate back gives zero. The loss occurs before the write to the typed array.

## Overlapping views

The write checks initially allowed an input to be the output array. VerifyScript produced aliasing counterexamples. We tested them using the documented vector and matrix sizes with overlapping views of one buffer.

```js
import { fromTranslation } from './src/mat4.js';

const out = new Float32Array(16);
const translation = out.subarray(0, 3);
translation.set([2, 3, 4]);
fromTranslation(out, translation);
Array.from(out.slice(12, 15)); // [1, 0, 0], expected [2, 3, 4]
```

The [4×4 constructor](https://github.com/bhouston/gl-matrix/blob/verifyscript-contracts/src/mat4.js) writes the first column of the identity matrix before reading the translation. The [reproduction](https://github.com/bhouston/gl-matrix/blob/verifyscript-contracts/verifyscript-repro.mjs) checks this effect in `fromTranslation` for mat2d, mat3 and mat4, in `fromScaling` for mat2, mat2d, mat3 and mat4, and in `mat3.fromMat2d`. Separate buffers avoid the problem. The library does not promise support for overlapping views, so we do not count this as a bug.

## What the contracts establish

For vectors of length two, three and four, the proofs check that swapping the operands of the dot product preserves the result under `Object.is`, including signed zero and `NaN`. Squared lengths are nonnegative when no coordinate is `NaN`, and the zero vector has squared length zero.

```js
/**
 * @requires a.length === 2
 * @requires !Number.isNaN(a[0])
 * @requires !Number.isNaN(a[1])
 * @ensures result >= 0
 * @ensures !(a[0] === 0 && a[1] === 0) || result === 0
 */
```

Eight `exactEquals` functions compare every coordinate using strict equality. These cover the three vector sizes, four matrix layouts and dual quaternions. Aliases add no functions to the count.

The coordinate bounds differ by operation. The 2D length and squared distance checks and the 3D and 4D distance checks use integers from −1,000 to 1,000. They prove nonnegativity and zero at the origin or on equal vectors. For 3D and 4D length and squared distance, the contracts cover coordinates of zero or one. The study contracts do not cover arbitrary finite binary64 coordinates.

The determinant checks cover the zero and identity cases. For 3×3 and 4×4 matrices the inputs are diagonal, with integer entries between −5 and 5. The nine string formatters preserve their layout label and closing parenthesis for safe integer entries. The [common utilities](https://github.com/bhouston/gl-matrix/blob/verifyscript-contracts/src/common.js) check conversion of zero, the sign of positive angles and acceptance of equal operands by the tolerance test.

We examined the exports across all ten implementation modules. The isolated checker cannot resolve the shared comparison helper in imported modules. Frobenius norm checks exceeded solver limits, and the symmetric rounding helper needs a fractional remainder ([#1425](https://github.com/bhouston/verifyscript/issues/1425)).

[`vsc check --review`](../ai-agents.md#review-the-contract) finds that 11 of the 38 contracts allow only one result for each permitted input, and 8 of these repeat the body of the function. Another 27 allow more than one result for some input.

## Supplementary checks of 135 output routines

Most of the production functions write to an output parameter and return it. For [ordinary dense arrays](../supported/arrays.md), a JSDoc or TypeScript contract can check in-bounds writes and the identity of the returned array. The [study script](https://github.com/bhouston/gl-matrix/blob/verifyscript-contracts/verification/writes.mjs) reads all nine vector, quaternion and matrix modules. It copies the statements before the final `return out` into typed functions that return nothing. These 135 checks are **excluded from the verified function count**.

The checks cover dense ordinary arrays with explicit lengths. For example, the matrix multiplication contract derives each output slot from the row and column of the original inputs. The transpose contracts compare each destination with the corresponding input value before any writes. For some transformations, only the constant entries and copied coordinates have postconditions. The script omits the return statement, so these checks leave the returned reference unverified. They also exclude shared backing buffers and Float32 rounding. The interpolation checks cover the actual binary64 expression, which can miss its mathematical endpoint.

## Run it yourself

From the [study branch](https://github.com/bhouston/gl-matrix/tree/verifyscript-contracts), check the contracts and run the endpoint example.

```sh
vsc check --isolated src/vec2.js src/vec3.js src/vec4.js src/mat2.js src/mat2d.js src/mat3.js src/mat4.js src/quat.js src/quat2.js src/common.js
node verification/writes.mjs
vsc check verification/writes.ts
node verifyscript-repro.mjs
```
