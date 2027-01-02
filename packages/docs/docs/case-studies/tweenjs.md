---
title: Formal Verification of tween.js
sidebar_label: tween.js
---

# Formal Verification of tween.js

[tween.js](https://github.com/tweenjs/tween.js) animates values along curves. We used VerifyScript to formally check contracts on **45 functions and methods** and found **2 bugs**.

## Run it yourself

Check out the branch and run the verification:

```sh
git clone --branch verifyscript-case-study https://github.com/bhouston/tween.js.git
cd tween.js
npm ci
npm run verify
```

## Example contract

The [quadratic and cubic helpers](https://github.com/bhouston/tween.js/blob/verifyscript-case-study/src/Curve.ts) expand their polynomials directly. Both return the first control value at zero and the last at one for finite coordinates. The quadratic contract is shown here.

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

The proof uses numeric equality, which treats the two signs of zero alike. The contract also leaves interpolation error between endpoints open. The two Catmull–Rom helpers return the second of their four values at the start of a segment, for coordinates of at most `1e100` in size. Twelve calls from the point-sampling methods have unchecked preconditions.

## Bugs found

| Bug                                                                                                            | Affected                                                |
| -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| **A long Bézier curve returns NaN.** With 172 control values or more, a factorial overflows at every position. | `Interpolation.Bezier`, `Interpolation.Utils.Bernstein` |
| **The difference of two values overflows.** Between `-1e308` and `1e308` the start is `NaN`.                   | `Interpolation.Linear`, `Interpolation.Utils.Linear`    |

### A constant Bézier curve returns NaN at its first point

The [general interpolator](https://github.com/bhouston/tween.js/blob/verifyscript-case-study/src/Interpolation.ts) takes an array of control values. We ran it in Node with every value set to one. The curve should start at one regardless of the number of values.

```js
import Interpolation from './src/Interpolation.ts';

Interpolation.Bezier(Array(171).fill(1), 0); // 1
Interpolation.Bezier(Array(172).fill(1), 0); // NaN
```

At degree 171, the factorial in the Bernstein coefficient overflows. For the first coefficient, division by the same infinite factorial yields `NaN`. This example exercises a different implementation from the fixed-degree helpers below.

## Why coverage stops here

Timelines retain tweens in class fields. `Timeline.stop` accesses those collections by key ([#2957](https://github.com/bhouston/verifyscript/issues/2957), [#761](https://github.com/bhouston/verifyscript/issues/761)), and `notifyIfComplete` invokes callbacks ([#491](https://github.com/bhouston/verifyscript/issues/491)). The interpolation contracts require bounded coordinates or finite differences to avoid overflow. The sinusoidal curve checks leave the full output range open.
