---
title: Formal Verification of tween.js
sidebar_label: tween.js
---

# Formal Verification of tween.js

[tween.js](https://github.com/tweenjs/tween.js) animates values along curves. We verified **45 of 191 functions and methods**, including easing formulas, interpolation and clock accessors.

[Proof levels and contract strength](index.md#proof-levels-and-contract-strength) in the batch review of 45 study proofs

| Core | Under assumptions | Independent exact | Repeated exact | Loose | Undecided | Missing |
| ---: | ----------------: | ----------------: | -------------: | ----: | --------: | ------: |
|   23 |                22 |                 0 |              4 |    38 |         3 |       0 |

## Run it yourself

```sh
git clone --branch verifyscript-contracts https://github.com/bhouston/tween.js.git
cd tween.js
npm ci
npm run verify
```

The batch review reproduced all 45 contract proofs.

## Example contract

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

The proof uses numeric equality, which treats the two signs of zero alike. The contract also leaves interpolation error between endpoints open. The two Catmull–Rom helpers return the second of their four values at the start of a segment, for coordinates of at most `1e100` in size. Twelve calls from the point-sampling methods have unchecked preconditions.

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

## Easing, interpolation and time

The [easing checks](https://github.com/bhouston/tween.js/blob/verifyscript-contracts/src/Easing.ts) cover 31 fixed formulas and three helpers for configurable powers. Linear easing preserves its input under `Object.is`. Quadratic, cubic, quartic, quintic, exponential, circular, elastic, back and bounce easing preserve both endpoints. The sinusoidal checks cover the end of the incoming curve, the start of the outgoing curve and the midpoint of the combined curve. The power checks cover the start of the incoming curve, the end of the outgoing curve and both endpoints of the combined curve.

The proofs assume normalized time. Some contracts also require finite intermediate arguments to sine and exponentiation, or nonnegative square-root arguments. Configurable powers range from `Number.EPSILON` to 10,000. The linear interpolation helper preserves the first value at time zero when both that value and the difference are finite. Three [TimeScaler](https://github.com/bhouston/tween.js/blob/verifyscript-contracts/src/TimeScaler.ts) checks cover reading and writing the scale and reading the stored time. Across the checked files, 50 calls have unchecked preconditions.

## Why coverage stops here

Most of tween.js is classes that change over time. Tweens, timelines, groups and curve paths hold lists of each other, keep callbacks in fields and copy properties by name. Loops over a list of instances in a class field would extend coverage the most, followed by closures and callbacks as parameters of a method.

The table lists all 146 functions that are not verified. Some have more than one blocker, and the table counts them once. Comments in `Tween.ts` and `Group.ts` hide type errors, and `Timeline` writes a dictionary entry named `end`, which is also the name of a method of `Tween`. Together, these stop most methods of `Tween`, `Timeline` and `Group`. The table names the blocker that is left without them, and counts a function under them only if it has no other blocker.

| Limitation                                                                                                                      | Functions | Example                | Issue                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------------------------------------------------------------------------------------------------------------------- | --------- | ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Lists and dictionaries in a class field: loops over a list of instances, changes to their elements, and reads and writes by key | 26        | `Timeline.stop`        | [#761](https://github.com/bhouston/verifyscript/issues/761), [#2606](https://github.com/bhouston/verifyscript/issues/2606), [#2635](https://github.com/bhouston/verifyscript/issues/2635), [#2649](https://github.com/bhouston/verifyscript/issues/2649), [#2953](https://github.com/bhouston/verifyscript/issues/2953), [#2955](https://github.com/bhouston/verifyscript/issues/2955), [#2956](https://github.com/bhouston/verifyscript/issues/2956), [#2957](https://github.com/bhouston/verifyscript/issues/2957), [#2958](https://github.com/bhouston/verifyscript/issues/2958) |
| Functions inside another function, and callbacks                                                                                | 25        | `notifyIfComplete`     | [#491](https://github.com/bhouston/verifyscript/issues/491)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| A function as a parameter of a method, and class fields that hold one                                                           | 16        | `Tween.onStart`        | [#2647](https://github.com/bhouston/verifyscript/issues/2647), [#2697](https://github.com/bhouston/verifyscript/issues/2697), [#2959](https://github.com/bhouston/verifyscript/issues/2959)                                                                                                                                                                                                                                                                                                                                                                                         |
| Methods that take, create or return an instance of their class                                                                  | 15        | `Curve.copy`           | [#2612](https://github.com/bhouston/verifyscript/issues/2612), [#2634](https://github.com/bhouston/verifyscript/issues/2634), [#2954](https://github.com/bhouston/verifyscript/issues/2954), [#2960](https://github.com/bhouston/verifyscript/issues/2960), [on purpose](../unsupported.md#parameter-properties) for parameter properties                                                                                                                                                                                                                                           |
| Points whose type is a type parameter or a union, as an optional target, a list or a new object                                 | 13        | `LineCurve.getPoint`   | [#2281](https://github.com/bhouston/verifyscript/issues/2281), [#2687](https://github.com/bhouston/verifyscript/issues/2687), [#2725](https://github.com/bhouston/verifyscript/issues/2725), [#2944](https://github.com/bhouston/verifyscript/issues/2944), [#2961](https://github.com/bhouston/verifyscript/issues/2961)                                                                                                                                                                                                                                                           |
| Defaults of a method parameter that call the clock, read a field, are `null` or have no written type                            | 13        | `Tween.pause`          | [#2447](https://github.com/bhouston/verifyscript/issues/2447), [#2610](https://github.com/bhouston/verifyscript/issues/2610), [#2962](https://github.com/bhouston/verifyscript/issues/2962)                                                                                                                                                                                                                                                                                                                                                                                         |
| Methods of a class with a hidden type error, or with a method that another file seems to replace                                | 11        | `Tween.isPlaying`      | [On purpose](../tsconfig.md#suppressed-type-errors) for the type errors, [#2971](https://github.com/bhouston/verifyscript/issues/2971) for the replaced method                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Calls of a function that is not verified for one of the other reasons                                                           | 8         | `Curve.getLength`      | Follows from the other rows                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `for...in` and `delete`                                                                                                         | 6         | `Tween.start`          | [On purpose](../supported/older-javascript.md#for-in)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Functions in a nested object literal, and calls through the constant object that holds them                                     | 5         | `Interpolation.Linear` | [#2825](https://github.com/bhouston/verifyscript/issues/2825), [#2894](https://github.com/bhouston/verifyscript/issues/2894)                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| A function in a module variable, the current time, and a counter in a static field                                              | 4         | `Sequence.nextId`      | [#491](https://github.com/bhouston/verifyscript/issues/491), [#2695](https://github.com/bhouston/verifyscript/issues/2695), [#2713](https://github.com/bhouston/verifyscript/issues/2713), [#2966](https://github.com/bhouston/verifyscript/issues/2966), [#2967](https://github.com/bhouston/verifyscript/issues/2967)                                                                                                                                                                                                                                                             |
| Methods with a union as a parameter, a type predicate, an optional field in the result or overloads                             | 4         | `Tween.group`          | [#2743](https://github.com/bhouston/verifyscript/issues/2743), [#2911](https://github.com/bhouston/verifyscript/issues/2911), [#2963](https://github.com/bhouston/verifyscript/issues/2963), [#2964](https://github.com/bhouston/verifyscript/issues/2964), [#2965](https://github.com/bhouston/verifyscript/issues/2965)                                                                                                                                                                                                                                                           |

Other limitations narrow what the contracts cover:

- The range of the sinusoidal curves is not proven. The contracts state exact values at single points, and that the incoming curve is never negative.
- The contracts of the interpolation helpers need a limit for the coordinates or a finite difference, because larger numbers overflow.

## Scope

The original inventory included 188 functions and methods. The branch moves the 31 fixed easing formulas from object literals into named functions, splits nested assignments into statements and uses three additional helpers for the configurable power curves. A separate [comparison script](https://github.com/bhouston/tween.js/blob/verifyscript-contracts/verifyscript-equivalence.mjs) matched 109,021 results against the original source, including signed zero, infinities and random inputs. This compares numeric behavior only. Moving functions changes their JavaScript names.

[`vsc check --review`](../ai-agents.md#review-the-contract) finds that 4 of the 45 contracts allow only one result for each permitted input, by repeating the body of the function. Another 38 allow more than one result for some input. The review gives no answer for the other 3.

## Comparing check settings

The [configuration trial](https://github.com/bhouston/verifyscript/actions/runs/53258249073) verified 45 contracts in each of five runs on the same inputs. Modular checking kept each invocation in one batch. Either extra assumption made all 23 core proofs conditional. Adding four Tween accessors to the project brought in suppressed TypeScript errors in Tween and Group. That also blocked existing TimeScaler checks. The study keeps the original scope. See [how to interpret these checks](index.md#comparing-check-settings).
