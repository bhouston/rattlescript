---
title: Verifying Recharts with VerifyScript
sidebar_label: Recharts
---

# Verifying Recharts with VerifyScript

[Recharts](https://github.com/recharts/recharts) lets React developers build charts from components, with layout helpers that turn chart data into screen coordinates. We verified contracts on **166 of 1,167 functions and methods** and found that interpolation can miss its endpoint.

## Bugs found

| Bug                                                                                      | Affected      |
| ---------------------------------------------------------------------------------------- | ------------- |
| **Interpolation misses its endpoint.** `interpolate(1e16, 1, 1)` returns 0 instead of 1. | `interpolate` |

### Interpolation can miss the final value

**The contract.** The [interpolation helper](https://github.com/bhouston/recharts/blob/rattlescript-contracts/src/util/DataUtils.ts) documents `end` as the value at time 1. VerifyScript found a counterexample in a numeric excerpt with the default [four-place rounding](https://github.com/bhouston/recharts/blob/rattlescript-contracts/src/util/round.ts).

**The error.** The helper itself gives the same result in Node.

```ts
import { interpolate } from './src/util/DataUtils';

interpolate(0, 1, 1); // 1
interpolate(1e16, 1, 1); // 0
```

The calculation uses `start + t * (end - start)`. With these inputs, `1 - 1e16` rounds to `-1e16`. Adding the start value cancels it exactly, and the final rounding step receives zero.

**The correct behavior.** The second call returns 1. Returning the endpoint directly at time 1 would avoid the subtraction.

## An internal rounding difference

**The contract.** The [viewport helper](https://github.com/bhouston/recharts/blob/rattlescript-contracts/src/util/zoom/viewport.ts) promises a minimum width of `0.0001`. With the input fixed at the right edge, VerifyScript rejected the temporary postcondition `result.endRatio - result.startRatio >= 0.0001`.

**The error.** The helper gives the same result in Node.

```ts
import { clampViewport, getViewportWidth, MIN_VIEWPORT_WIDTH } from './src/util/zoom/viewport';

const windowAtEnd = clampViewport({ startRatio: 1, endRatio: 1 });
getViewportWidth(windowAtEnd); // 0.00009999999999998899
getViewportWidth(windowAtEnd) >= MIN_VIEWPORT_WIDTH; // false
```

The endpoints are `0.9999` and `1`. The difference falls just below the minimum in binary64 arithmetic. The [existing tests](https://github.com/bhouston/recharts/blob/rattlescript-contracts/test/util/zoom/viewport.spec.ts) compare widths approximately, so this small difference passes them. The package does not export the zoom helpers, so we do not count this as a bug.

## Example contract

[`selectMargin`](https://github.com/bhouston/recharts/blob/rattlescript-contracts/src/state/selectors/containerSelectors.ts)

```ts
/**
 * @ensures same: Object.is(result.top, state.layout.margin.top) && Object.is(result.right, state.layout.margin.right) && Object.is(result.bottom, state.layout.margin.bottom) && Object.is(result.left, state.layout.margin.left)
 */
```

The selector must preserve each margin independently. If the left margin is 12 and the right is 8, swapping them violates the contract.

## How it was integrated

[The study branch](https://github.com/bhouston/recharts/tree/rattlescript-contracts) adds contracts and number types and changes 24 functions. The [additional study contracts](https://github.com/bhouston/verifyscript/tree/main/studies/expansion/recharts) live in VerifyScript. They add comments to [the study fork](https://github.com/bhouston/recharts/tree/rattlescript-contracts) without changing its implementation. The check uses the project's `tsconfig.json`. Its only diagnostic is for the class `RechartsAnimation`, described [below](#limits-to-further-coverage).

For `makeDomainFinite`, a lower endpoint of positive infinity becomes zero and an upper endpoint of negative infinity becomes zero. The contract uses `Object.is` to require that every other endpoint survives unchanged, including negative zero. The function can still return an infinite endpoint when the opposite sign appears.

The contracts also cover axis direction, viewport and domain endpoints, pie label alignment, stroke widths, corner radii, size parsing, and the length and first two coefficients of the array returned by `cubicBezierFactor`. For example, swapping the endpoints returned by `applyViewportToRange` breaks the requirement that the full viewport preserve both coordinates exactly.

The denominator counts top-level functions and arrow functions and class methods in `src`, excluding constructors, test files and declarations without a body.

## Run it yourself

```sh
git clone --branch rattlescript-contracts https://github.com/bhouston/recharts.git
cd recharts
npm ci
npm run verify
```

The check verifies 172 functions. Last checked with VerifyScript 0.0.21.

Some of the contracts are [in the VerifyScript repository](https://github.com/bhouston/verifyscript/tree/main/studies/expansion/recharts). The [study workflow](https://github.com/bhouston/verifyscript/tree/main/studies/expansion) checks them together with the branch.

## Limits to further coverage

For finite inputs, the double remainder in `normalizeAngle` gives a value from 0 inclusive to 180 exclusive. The distance in `distanceBetweenPoints` is nonnegative or NaN. Infinite coordinates can give NaN even when the points are equal. The [geometry checks](https://github.com/bhouston/verifyscript/blob/main/tests/remainder-regressions.test.ts) exercise both helpers in isolation. The checker cannot establish the string literal union claimed by the type predicate `isValidTextAnchor`.

The contracts on seven methods of [`RechartsAnimation`](https://github.com/bhouston/recharts/blob/rattlescript-contracts/src/animation/AnimationHandle.ts) are not proven. Comments with `@ts-expect-error` hide type errors in code that leads to the class. For example, in [Scatter.tsx](https://github.com/bhouston/recharts/blob/rattlescript-contracts/src/cartesian/Scatter.tsx) a value of any type can reach the string fields `fill` and `stroke` of the line. VerifyScript follows names, not single values, so it cannot rule out that such a value reaches a field of an animation. This does not show an error in Recharts.

### Component checks

The [JSX check](../supported/files.md#jsx) covers the empty-input branch of a reduced [CurveImpl](https://github.com/bhouston/recharts/blob/rattlescript-contracts/src/shape/Curve.tsx) and the conditional circle in a reduced [DotImpl](https://github.com/bhouston/recharts/blob/rattlescript-contracts/src/shape/Dot.tsx). The tests use a plain array and path for the first, and pass the visibility decision and a coordinate to the second.

The original components still spread SVG props and event handlers. CurveImpl also calls a layout hook and passes a ref. DotImpl uses a class name helper and tests several optional coordinates. The exported wrappers render another component and can pass a function as a child. The study count above excludes these reductions.

[`vsc check --review`](../ai-agents.md#review-the-contract) finds that 95 of the 166 contracts allow only one result for each permitted input, and 53 of these repeat the body of the function. Another 28 allow more than one result for some input. The review gives no answer for the other 43.
