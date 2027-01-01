---
title: Formal Verification of Recharts
sidebar_label: Recharts
---

# Formal Verification of Recharts

[Recharts](https://github.com/recharts/recharts) lets React developers build charts from components, with layout helpers that turn chart data into screen coordinates. We verified contracts on **202 of 1,167 functions and methods** and found that interpolation can miss its endpoint.

[Proof levels and contract strength](index.md#proof-levels-and-contract-strength) in the batch review of 202 study proofs

| Core | Under assumptions | Independent exact | Repeated exact | Loose | Undecided | Missing |
| ---: | ----------------: | ----------------: | -------------: | ----: | --------: | ------: |
|   77 |                30 |                34 |             35 |    33 |         5 |      95 |

95 study proofs have no matching result in the review run.

## Run it yourself

```sh
git clone --branch rattlescript-contracts https://github.com/bhouston/recharts.git
cd recharts
npm ci
npm run verify
```

The check verifies 201 functions. It also reports one error for the class `RechartsAnimation`, whose seven contracts are [not proven](#why-coverage-stops-here), so the command ends with a failure. Last checked with VerifyScript 0.0.24.

The contract of one more function, `makeDomainFinite`, is [in the VerifyScript repository](https://github.com/bhouston/verifyscript/tree/main/studies/expansion/recharts). The [study workflow](https://github.com/bhouston/verifyscript/tree/main/studies/expansion) checks it together with the branch, which gives the 202 verified functions.

## Example contract

[`selectMargin`](https://github.com/bhouston/recharts/blob/rattlescript-contracts/src/state/selectors/containerSelectors.ts)

```ts
/**
 * @ensures same: Object.is(result.top, state.layout.margin.top) && Object.is(result.right, state.layout.margin.right) && Object.is(result.bottom, state.layout.margin.bottom) && Object.is(result.left, state.layout.margin.left)
 */
```

The selector must preserve each margin independently. If the left margin is 12 and the right is 8, swapping them violates the contract.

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

## How it was integrated

[The study branch](https://github.com/bhouston/recharts/tree/rattlescript-contracts) adds contracts and number types and changes 24 functions. The [additional study contracts](https://github.com/bhouston/verifyscript/tree/main/studies/expansion/recharts) live in VerifyScript. They add comments to [the study fork](https://github.com/bhouston/recharts/tree/rattlescript-contracts) without changing its implementation. The check uses the project's `tsconfig.json`. Its only diagnostic is for the class `RechartsAnimation`, described [below](#why-coverage-stops-here).

For `makeDomainFinite`, a lower endpoint of positive infinity becomes zero and an upper endpoint of negative infinity becomes zero. The contract uses `Object.is` to require that every other endpoint survives unchanged, including negative zero. The function can still return an infinite endpoint when the opposite sign appears.

The contracts also cover axis direction, viewport and domain endpoints, pie label alignment, stroke widths, corner radii, size parsing, and the length and first two coefficients of the array returned by `cubicBezierFactor`. For example, swapping the endpoints returned by `applyViewportToRange` breaks the requirement that the full viewport preserve both coordinates exactly. For finite inputs, `normalizeAngle` gives a value from 0 inclusive to 180 exclusive. The distance in `distanceBetweenPoints` is nonnegative or NaN. Infinite coordinates can give NaN even when the points are equal.

The denominator counts top-level functions and arrow functions and class methods in `src`, excluding constructors, test files and declarations without a body. It also leaves out 1,136 functions that are nested in another function, passed to a call such as `createSelector`, `createSlice` or `forwardRef`, written in an object literal or assigned to a class field. Some other studies count these functions under [#491](https://github.com/bhouston/verifyscript/issues/491).

## Why coverage stops here

Most of Recharts draws with React. Components contain JSX, and hooks and selectors call packages without contracts. These two causes and the `@ts-expect-error` comments account for about half of the functions that are not verified. The verified functions are helpers for numbers, texts and small objects, such as angles, zoom windows and stroke widths. Support for intersection types would extend coverage the most.

The table lists all 965 functions that are not verified. Some have more than one blocker, and the table counts them once.

| Limitation                                                                                          | Functions | Example                        | Issue                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| --------------------------------------------------------------------------------------------------- | --------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| JSX                                                                                                 | 256       | `Brush`                        | [By design](../supported/files.md#jsx)                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Code that leads to a `@ts-expect-error` comment, by a name or a type                                | 127       | `computeArea`                  | [On purpose](../tsconfig.md#suppressed-type-errors)                                                                                                                                                                                                                                                                                                                                                                                                     |
| A React hook, or another function of a package without a contract, such as a selector from Reselect | 120       | `useChartWidth`                | [By design](../contracts.md#where-contracts-come-from)                                                                                                                                                                                                                                                                                                                                                                                                  |
| An intersection type such as `A & B`, as a parameter, a result or the element of an array           | 89        | `getBandSizeOfAxis`            | [#2285](https://github.com/bhouston/verifyscript/issues/2285), [#2197](https://github.com/bhouston/verifyscript/issues/2197)                                                                                                                                                                                                                                                                                                                            |
| Values of the type `unknown` in a chart entry, dictionaries, and the `in` operator                  | 61        | `getEntrySvgProps`             | [#2195](https://github.com/bhouston/verifyscript/issues/2195), [#2460](https://github.com/bhouston/verifyscript/issues/2460), [#2620](https://github.com/bhouston/verifyscript/issues/2620), [#2673](https://github.com/bhouston/verifyscript/issues/2673)                                                                                                                                                                                              |
| A value that can be a function or a React element, and objects with a function in a field           | 36        | `isClipDot`                    | [#491](https://github.com/bhouston/verifyscript/issues/491), [#2287](https://github.com/bhouston/verifyscript/issues/2287)                                                                                                                                                                                                                                                                                                                              |
| Arrays of arrays, and array methods whose callback changes a local or builds a new array            | 31        | `relaxLeftToRight`             | [#598](https://github.com/bhouston/verifyscript/issues/598), [#2671](https://github.com/bhouston/verifyscript/issues/2671), [#2672](https://github.com/bhouston/verifyscript/issues/2672)                                                                                                                                                                                                                                                               |
| A union of a text or number with a tuple, or with an object whose fields are all optional           | 28        | `isOutsidePosition`            | [#654](https://github.com/bhouston/verifyscript/issues/654), [#2286](https://github.com/bhouston/verifyscript/issues/2286), [#2456](https://github.com/bhouston/verifyscript/issues/2456), [#2669](https://github.com/bhouston/verifyscript/issues/2669)                                                                                                                                                                                                |
| Forms of syntax: an array pattern as a parameter, some default values and tagged templates          | 26        | `getNiceTickValues`            | [#2407](https://github.com/bhouston/verifyscript/issues/2407), [#2468](https://github.com/bhouston/verifyscript/issues/2468), [#2577](https://github.com/bhouston/verifyscript/issues/2577), [#2647](https://github.com/bhouston/verifyscript/issues/2647), [#2674](https://github.com/bhouston/verifyscript/issues/2674), [#2675](https://github.com/bhouston/verifyscript/issues/2675), [#2677](https://github.com/bhouston/verifyscript/issues/2677) |
| A function that returns or receives another function, or uses a named function as a callback        | 23        | `cubicBezier`                  | [#491](https://github.com/bhouston/verifyscript/issues/491), [#2419](https://github.com/bhouston/verifyscript/issues/2419), [#2576](https://github.com/bhouston/verifyscript/issues/2576)                                                                                                                                                                                                                                                               |
| Calls of a function that is not verified for one of the other reasons                               | 22        | `getPercentValue`              | Follows from the other rows                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Module constants whose value or contents the check does not know, and module variables              | 21        | `isSvgElementPropKey`          | [#2490](https://github.com/bhouston/verifyscript/issues/2490), [#2541](https://github.com/bhouston/verifyscript/issues/2541), [#2626](https://github.com/bhouston/verifyscript/issues/2626)                                                                                                                                                                                                                                                             |
| Code that uses an overload of `filter` that the project declares itself                             | 18        | `mergeDomains`                 | [On purpose](../tsconfig.md#declarations-that-are-rejected)                                                                                                                                                                                                                                                                                                                                                                                             |
| Numbers: a fraction as text, and powers such as `t ** 3` and `10 ** n`                              | 14        | `cubicValue`                   | [#2199](https://github.com/bhouston/verifyscript/issues/2199), [#2433](https://github.com/bhouston/verifyscript/issues/2433), [#2556](https://github.com/bhouston/verifyscript/issues/2556), [#2676](https://github.com/bhouston/verifyscript/issues/2676)                                                                                                                                                                                              |
| An object as the result, without a declared result type                                             | 14        | `calculateChartDimensions`     | [#2434](https://github.com/bhouston/verifyscript/issues/2434)                                                                                                                                                                                                                                                                                                                                                                                           |
| DOM objects as parameters, in a project that uses the types of React, and `window`                  | 13        | `getElementSize`               | [#2660](https://github.com/bhouston/verifyscript/issues/2660), [#2661](https://github.com/bhouston/verifyscript/issues/2661), [#2662](https://github.com/bhouston/verifyscript/issues/2662)                                                                                                                                                                                                                                                             |
| A function whose parameter types come only from the type of its constant                            | 11        | `defaultBarAnimateItems`       | [#2663](https://github.com/bhouston/verifyscript/issues/2663)                                                                                                                                                                                                                                                                                                                                                                                           |
| A field that is read directly from the result of a call, or an object with calls in its fields      | 10        | `rectToZoomState`              | [#2664](https://github.com/bhouston/verifyscript/issues/2664)                                                                                                                                                                                                                                                                                                                                                                                           |
| A type predicate about an object, such as `size is Size`                                            | 10        | `isPolarViewBox`               | [#2665](https://github.com/bhouston/verifyscript/issues/2665)                                                                                                                                                                                                                                                                                                                                                                                           |
| A type that includes all SVG props                                                                  | 9         | `getSumOfIds`                  | [#2666](https://github.com/bhouston/verifyscript/issues/2666)                                                                                                                                                                                                                                                                                                                                                                                           |
| An alias of an array type with a type parameter, such as `ChartData`                                | 8         | `combineAxisDomain`            | [#2667](https://github.com/bhouston/verifyscript/issues/2667)                                                                                                                                                                                                                                                                                                                                                                                           |
| `===` or `??` with two arrays or two objects                                                        | 7         | `emptyArraysAreEqualCheck`     | [#598](https://github.com/bhouston/verifyscript/issues/598)                                                                                                                                                                                                                                                                                                                                                                                             |
| A type guard that is false for some values of its type, such as `NaN` for `isNumber`                | 4         | `resolveBackgroundStrokeWidth` | [On purpose](../supported/values.md#values-of-any-type)                                                                                                                                                                                                                                                                                                                                                                                                 |
| A function whose result type is only `undefined`                                                    | 4         | `noop`                         | [#2668](https://github.com/bhouston/verifyscript/issues/2668)                                                                                                                                                                                                                                                                                                                                                                                           |
| A template literal type such as `` `${number}%` ``                                                  | 3         | `isPercent`                    | [#2665](https://github.com/bhouston/verifyscript/issues/2665), [#2670](https://github.com/bhouston/verifyscript/issues/2670)                                                                                                                                                                                                                                                                                                                            |

The contracts on seven methods of [`RechartsAnimation`](https://github.com/bhouston/recharts/blob/rattlescript-contracts/src/animation/AnimationHandle.ts) are not proven. Comments with `@ts-expect-error` hide type errors in code that leads to the class. For example, in [Scatter.tsx](https://github.com/bhouston/recharts/blob/rattlescript-contracts/src/cartesian/Scatter.tsx) a value of any type can reach the string fields `fill` and `stroke` of the line. VerifyScript follows names, not single values, so it cannot rule out that such a value reaches a field of an animation. This does not show an error in Recharts.

### Component checks

The [JSX check](../supported/files.md#jsx) covers the empty-input branch of a reduced [CurveImpl](https://github.com/bhouston/recharts/blob/rattlescript-contracts/src/shape/Curve.tsx) and the conditional circle in a reduced [DotImpl](https://github.com/bhouston/recharts/blob/rattlescript-contracts/src/shape/Dot.tsx). The tests use a plain array and path for the first, and pass the visibility decision and a coordinate to the second.

The original components still spread SVG props and event handlers. CurveImpl also calls a layout hook and passes a ref. DotImpl uses a class name helper and tests several optional coordinates. The exported wrappers render another component and can pass a function as a child. The study count above excludes these reductions.

[`vsc check --review`](../ai-agents.md#review-the-contract) finds that 99 of the 202 contracts allow only one result for each permitted input, and 55 of these repeat the body of the function. Another 43 allow more than one result for some input. The review gives no answer for the other 60.
