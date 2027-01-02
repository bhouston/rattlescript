---
title: Formal Verification of glMatrix
sidebar_label: glMatrix
---

# Formal Verification of glMatrix

[glMatrix](https://github.com/toji/gl-matrix) supplies vector and matrix arithmetic for graphics. We verified **240 of 306 functions and methods**.

[Proof levels and contract strength](index.md#proof-levels-and-contract-strength) for the 237 batch-reviewed proofs and three vector scaling proofs reviewed separately

| Core | Under assumptions | Independent exact | Repeated exact | Loose | Undecided | Missing |
| ---: | ----------------: | ----------------: | -------------: | ----: | --------: | ------: |
|    0 |               240 |                 3 |              8 |    45 |       184 |       0 |

## Run it yourself

Check out the branch and run the verification:

```sh
git clone --branch verifyscript-contracts https://github.com/bhouston/gl-matrix.git
cd gl-matrix
npm ci
npm run verify
```

## Example contract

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

Eight `exactEquals` functions compare every coordinate using strict equality. These cover the three vector sizes, four matrix layouts and dual quaternions. Aliases add no functions to the count.

The coordinate bounds differ by operation. The 2D length and squared distance checks and the 3D and 4D distance checks use integers from −1,000 to 1,000. They prove nonnegativity and zero at the origin or on equal vectors. For 3D and 4D length and squared distance, the contracts cover coordinates of zero or one. The study contracts do not cover arbitrary finite binary64 coordinates.

The determinant checks cover the zero and identity cases. For 3×3 and 4×4 matrices the inputs are diagonal, with integer entries between −5 and 5. The nine string formatters preserve their layout label and closing parenthesis for safe integer entries. The Frobenius norms of finite matrices are nonnegative, and the norm of the zero matrix is zero.

The [common utilities](https://github.com/bhouston/gl-matrix/blob/verifyscript-contracts/src/common.js) check conversion of zero, the sign of positive angles and acceptance of equal operands by the tolerance test. The symmetric rounding helper keeps the sign of its argument, and keeps whole numbers up to 1,000. The tolerant `equals` functions for vectors, matrices and quaternions never accept `NaN`.

### Functions that write to an output array

Most functions of glMatrix write to an output parameter and return it. The contracts of 183 of them check that all writes are in bounds and that the function returns the array it received. For 172 of these functions, the contracts also state values of the result:

- Each slot of a matrix product is the sum for its row and column. Each slot of a transpose is the input value from before any writes, also when the input is the output.
- Additions, scalings, copies and interpolations match their formula for each coordinate. The interpolation checks cover the actual binary64 expression, which can miss its mathematical endpoint.
- For some rotations, translations and projections, the contracts state only the result for an angle of zero, a zero vector or the identity, or only the constant and copied slots.

## Why coverage stops here

glMatrix lets callers choose the class of new arrays and the source of random numbers. Both are in module variables, and support for them would extend coverage the most. The other large group is functions such as the matrix inversions, which return the output array or `null`.

The table lists all 66 functions that are not verified. Some have more than one blocker, and the table counts them once.

| Limitation                                                                                                                                                | Functions | Example           | Issue                                                                                                                                                                                       |
| --------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Module variables that callers can change: the class of new arrays in `new ARRAY_TYPE(3)`, the source of random numbers and the default order of rotations | 35        | `vec3.create`     | [#2447](https://github.com/bhouston/verifyscript/issues/2447), [#2967](https://github.com/bhouston/verifyscript/issues/2967), [#3007](https://github.com/bhouston/verifyscript/issues/3007) |
| Functions inside another function, and functions that are called at once at the top level of a file                                                       | 12        | `quat.rotationTo` | [#491](https://github.com/bhouston/verifyscript/issues/491)                                                                                                                                 |
| A function that changes an array parameter and returns this array or `null`, or a list of its array parameters                                            | 8         | `mat4.invert`     | [#3008](https://github.com/bhouston/verifyscript/issues/3008)                                                                                                                               |
| Calls of an imported function through a constant, as in `export const dot = vec4.dot`                                                                     | 5         | `quat2.normalize` | [#3009](https://github.com/bhouston/verifyscript/issues/3009)                                                                                                                               |
| Bounds for lengths, angles and unit vectors in three and four dimensions, where the solver gives no answer                                                | 4         | `mat4.lookAt`     | [#3010](https://github.com/bhouston/verifyscript/issues/3010)                                                                                                                               |
| A chained assignment to the elements of an array, as in `out[0] = out[1] = 0`                                                                             | 1         | `vec2.cross`      | [#2409](https://github.com/bhouston/verifyscript/issues/2409)                                                                                                                               |
| The result of a call with an array parameter, in a function that changes an array                                                                         | 1         | `vec3.slerp`      | [#3012](https://github.com/bhouston/verifyscript/issues/3012)                                                                                                                               |

Other limitations made us change code or narrow a claim:

- A temporary array that starts as `[]` needs a type comment ([#2681](https://github.com/bhouston/verifyscript/issues/2681)). In `rotateX`, `rotateY` and `rotateZ` of vec3 we declare the two arrays in separate statements for this reason.
- The upper bound of a 2D angle is 4, because the proofs do not know that `Math.acos` returns at most `Math.PI` ([#2530](https://github.com/bhouston/verifyscript/issues/2530)).
- The contract of the symmetric rounding helper says nothing about halves such as −2.5, because the remainder of a division by 0.5 is not known ([#3013](https://github.com/bhouston/verifyscript/issues/3013)).

## Scope

The contracts describe [ordinary dense arrays](../supported/arrays.md) of exact length. They exclude the rounding of `Float32Array` and views that share a buffer. We examined the exports of all ten implementation modules. An alias such as `sub` for `subtract` adds nothing to the count.

For 135 functions, 820 component checks run alongside the check that `result === out` on the original JavaScript. For example, [`vec2.scale`](https://github.com/bhouston/gl-matrix/blob/verifyscript-contracts/src/vec2.js) requires `Object.is(out[0], old(a[0]) * b)` and the corresponding result for the second component. The input and output can be the same array. Run `node --test verifyscript.test.mjs` for the [runtime tests](https://github.com/bhouston/gl-matrix/blob/verifyscript-contracts/verifyscript.test.mjs), which exercise separate arrays and in-place scaling in two, three and four dimensions.

[`vsc check --review`](../ai-agents.md#review-the-contract) finds that 11 of the 240 contracts allow only one result for each permitted input, and 8 of these repeat the body of the function. Another 45 allow more than one result for some input. The review gives no answer for the other 184, including the three vector `scale` contracts.

## Comparing check settings

The [configuration trial](https://github.com/bhouston/verifyscript/actions/runs/53258249073) compared five settings on 237 functions. It excluded the three vector `scale` functions. Regular checking verified 236 contracts. Modular checking verified 236 contracts. Modular checking with no external aliases verified 237 contracts. Modular checking with stable globals verified 236 contracts. Modular checking with both assumptions verified 236 contracts. The solver ran out of processor time on the translation contract in mat4.js in four runs. The run with the alias assumption alone finished the proof, but combining both assumptions did not repeat it. The study keeps the ordinary check. A [repeat check](https://github.com/bhouston/verifyscript/actions/runs/53271424079) reproduced all 237 ordinary proofs. The ordinary check on the full inventory verified all 240 functions in a single invocation. See [how to interpret these checks](index.md#comparing-check-settings).
