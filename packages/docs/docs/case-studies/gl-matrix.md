---
title: Formal Verification of glMatrix
sidebar_label: glMatrix
---

# Formal Verification of glMatrix

[glMatrix](https://github.com/toji/gl-matrix) supplies vector and matrix arithmetic for graphics. We used VerifyScript to formally check contracts on **240 functions and methods** and found **1 bug**.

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

## Why coverage stops here

The contracts describe [ordinary dense arrays](../supported/arrays.md) of exact length. Inputs may share the destination array. They exclude `Float32Array` rounding and separate views of a shared buffer. Functions such as `vec3.create` choose the array class through a mutable module variable ([#3007](https://github.com/bhouston/verifyscript/issues/3007)). `quat.rotationTo` retains temporary values in a closure ([#491](https://github.com/bhouston/verifyscript/issues/491)).
