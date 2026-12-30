---
title: Verifying tween.js with VerifyScript
sidebar_label: tween.js
---

# Verifying tween.js with VerifyScript

[tween.js](https://github.com/tweenjs/tween.js) animates values along curves. We verified **42 of 191 functions and methods**, including easing formulas, interpolation and clock accessors.

## Bugs found

| Bug                                                                                                            | Affected                                                |
| -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| **A long Bézier curve returns NaN.** With 172 control values or more, a factorial overflows at every position. | `Interpolation.Bezier`, `Interpolation.Utils.Bernstein` |
| **The difference of two values overflows.** Between `-1e308` and `1e308` the start is `NaN`.                   | `Interpolation.Linear`, `Interpolation.Utils.Linear`    |

### A constant Bézier curve returns NaN at its first point

The [general interpolator](https://github.com/bhouston/tween.js/blob/verifyscript-contracts/src/Interpolation.ts) takes an array of control values. We ran it in Node with every value set to one. The curve should start at one regardless of the number of values.

```js
import Interpolation from './src/Interpolation.ts';

Interpolation.Bezier(Array(171).fill(1), 0); // 1
Interpolation.Bezier(Array(172).fill(1), 0); // NaN
```

At degree 171, the factorial in the Bernstein coefficient overflows. For the first coefficient, division by the same infinite factorial yields `NaN`. This example exercises a different implementation from the fixed-degree helpers below.

## What the contracts establish

The [quadratic and cubic helpers](https://github.com/bhouston/tween.js/blob/verifyscript-contracts/src/Curve.ts) expand their polynomials directly. Both return the first control value at zero and the last at one for finite coordinates. The quadratic contract is shown here.

```ts
/**
 * @requires 0 <= t && t <= 1
 * @requires Number.isFinite(p0)
 * @requires Number.isFinite(p1)
 * @requires Number.isFinite(p2)
 * @ensures t !== 0 || result === p0
 * @ensures t !== 1 || result === p2
 */
```

The proof uses numeric equality, which treats the two signs of zero alike. Six calls from the point-sampling methods have unchecked preconditions. The contract also leaves interpolation error between endpoints open. For the Catmull–Rom helpers, attempts to prove the first endpoint with bounded coordinates reached solver limits.

## Easing, interpolation and time

The [easing checks](https://github.com/bhouston/tween.js/blob/verifyscript-contracts/src/Easing.ts) cover 30 fixed formulas and three helpers for configurable powers. Linear easing preserves its input under `Object.is`. Quadratic, cubic, quartic, quintic, exponential, circular, elastic, back and bounce easing preserve both endpoints. The sinusoidal checks cover the start of the outgoing curve and the midpoint of the combined curve. The power checks cover the start of the incoming curve, the end of the outgoing curve and both endpoints of the combined curve.

The proofs assume normalized time. Some contracts also require finite intermediate arguments to sine and exponentiation, or nonnegative square-root arguments. Configurable powers range from `Number.EPSILON` to 10,000. The linear interpolation helper preserves the first value at time zero when both that value and the difference are finite. Three [TimeScaler](https://github.com/bhouston/tween.js/blob/verifyscript-contracts/src/TimeScaler.ts) checks cover reading and writing the scale and reading the stored time. Across the checked files, 43 calls have unchecked preconditions.

## Coverage and limits

The original inventory included 188 functions and methods. The branch moves the 31 fixed easing formulas from object literals into named functions, splits nested assignments into statements and uses three additional helpers for the configurable power curves. A separate [comparison script](https://github.com/bhouston/tween.js/blob/verifyscript-contracts/verifyscript-equivalence.mjs) matched 109,021 results against the original source, including signed zero, infinities and random inputs. This compares numeric behavior only. Moving functions changes their JavaScript names.

The solver reached its limit on the range of `sinusoidalIn`. The proof of a [method default](https://github.com/bhouston/verifyscript/blob/main/tests/jsdoc-projections.test.ts) covers a helper that returns a fixed number. It gives no guarantee about a live clock. Other class checks encounter a possible replacement of `Tween.end` by a timeline label assignment ([#1424](https://github.com/bhouston/verifyscript/issues/1424)) and suppressed TypeScript diagnostics in dependencies.

[`vsc check --review`](../ai-agents.md#review-the-contract) finds that 4 of the 42 contracts allow only one result for each permitted input, by repeating the body of the function. Another 35 allow more than one result for some input. The review gives no answer for the other 3.

## Run it yourself

From the [study branch](https://github.com/bhouston/tween.js/tree/verifyscript-contracts), run the verifier and the [reproduction](https://github.com/bhouston/tween.js/blob/verifyscript-contracts/verifyscript-repro.mjs). Use Node 24 or later for the TypeScript import.

```sh
vsc check -p verifyscript.tsconfig.json
node verifyscript-repro.mjs
```
