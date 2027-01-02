---
title: Formal Verification of Recharts
sidebar_label: Recharts
---

# Formal Verification of Recharts

[Recharts](https://github.com/recharts/recharts) lets React developers build charts from components. Its interpolation helper can miss the requested endpoint.

The study tracks previously successful contract checks for **202 of 2,303 functions and methods**. The regular check confirms **107** of those contracts. The other 95 remain in the inventory and appear under **Missing** below.

[Proof levels and contract strength](index.md#proof-levels-and-contract-strength) for the 202 tracked functions and methods

| Core | Under assumptions | Independent exact | Repeated exact | Loose | Undecided | Missing |
| ---: | ----------------: | ----------------: | -------------: | ----: | --------: | ------: |
|   77 |                30 |                34 |             35 |    33 |         5 |      95 |

## Run it yourself

```sh
git clone --branch verifyscript-contracts https://github.com/bhouston/recharts.git
cd recharts
npm ci --ignore-scripts
NODE_OPTIONS=--max-old-space-size=4096 npm run verify -- check --review
```

The command exits with 89 diagnostics. The successful checks remain individually identifiable in the report. The [production inventory](https://github.com/bhouston/verifyscript/blob/main/studies/expansion/projects.json) counts functions and methods in `src`, including callbacks and private helpers. It excludes constructors, tests and declarations without a body.

On Node 26, run `node verifyscript.test.mjs` to check selected properties with 5,000 generated inputs each. These tests are separate from the proof count.

## Example contract

[`makeDomainFinite`](https://github.com/bhouston/recharts/blob/verifyscript-contracts/src/util/ChartUtils.ts) handles the two sentinel values used when computing a stacked domain.

```ts
/**
 * @ensures Object.is(result[0], domain[0] === Infinity ? 0 : domain[0])
 * @ensures Object.is(result[1], domain[1] === -Infinity ? 0 : domain[1])
 */
```

## Bugs found

| Bug                                                                                      | Affected      |
| ---------------------------------------------------------------------------------------- | ------------- |
| **Interpolation misses its endpoint.** `interpolate(1e16, 1, 1)` returns 0 instead of 1. | `interpolate` |

### Interpolation can miss the final value

**The contract.** The [interpolation helper](https://github.com/bhouston/recharts/blob/verifyscript-contracts/src/util/DataUtils.ts) documents `end` as the value at time 1. VerifyScript found a counterexample in a numeric excerpt with the default [four-place rounding](https://github.com/bhouston/recharts/blob/verifyscript-contracts/src/util/round.ts).

**The error.** The helper itself gives the same result in Node.

```ts
import { interpolate } from './src/util/DataUtils';

interpolate(0, 1, 1); // 1
interpolate(1e16, 1, 1); // 0
```

The calculation uses `start + t * (end - start)`. With these inputs, `1 - 1e16` rounds to `-1e16`. Adding the start value cancels it exactly, and the final rounding step receives zero.

**The correct behavior.** The second call returns 1. Returning the endpoint directly at time 1 would avoid the subtraction.

## An internal rounding difference

**The contract.** The [viewport helper](https://github.com/bhouston/recharts/blob/verifyscript-contracts/src/util/zoom/viewport.ts) promises a minimum width of `0.0001`. With the input fixed at the right edge, VerifyScript rejected the temporary postcondition `result.endRatio - result.startRatio >= 0.0001`.

**The error.** The helper gives the same result in Node.

```ts
import { clampViewport, getViewportWidth, MIN_VIEWPORT_WIDTH } from './src/util/zoom/viewport';

const windowAtEnd = clampViewport({ startRatio: 1, endRatio: 1 });
getViewportWidth(windowAtEnd); // 0.00009999999999998899
getViewportWidth(windowAtEnd) >= MIN_VIEWPORT_WIDTH; // false
```

The endpoints are `0.9999` and `1`. The difference falls just below the minimum in binary64 arithmetic. The [existing tests](https://github.com/bhouston/recharts/blob/verifyscript-contracts/test/util/zoom/viewport.spec.ts) compare widths approximately, so this small difference passes them. The package does not export the zoom helpers, so we do not count this as a bug.

## How it was integrated

[The study branch](https://github.com/bhouston/recharts/tree/verifyscript-contracts) adds contracts and number types. The check uses the project’s `tsconfig.json`. Several type predicates have boolean signatures on this branch, so their callers lose TypeScript narrowing.

For `makeDomainFinite`, a lower endpoint of positive infinity becomes zero and an upper endpoint of negative infinity becomes zero. The contract uses `Object.is` to require that every other endpoint survives unchanged, including negative zero. The function can still return an infinite endpoint when the opposite sign appears.

The proof of `normalizeAngle` gives an angle from 0 inclusive to 180 exclusive for finite inputs. The checker also verifies the length and first two coefficients of the array returned by `cubicBezierFactor`.

## Why coverage stops here

The checker reports 83 field-write diagnostics, including writes attributed to unrelated objects ([#3108](https://github.com/bhouston/verifyscript/issues/3108)). Three reports concern TypeScript diagnostic suppressions. Two callers depend on the unverified helper `clampViewport`. The checker rejects a field access in `averageShift` even though every union member declaring `prev` gives it the same type ([#4255](https://github.com/bhouston/verifyscript/issues/4255)). Five calls in unchecked code must satisfy a precondition.

The regular check leaves 2,196 functions and methods without a proof, including the 95 missing results. The table gives examples of obstacles to wider coverage. A function can encounter more than one.

| Limitation                                                                                          | Example                        | Issue                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| --------------------------------------------------------------------------------------------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| JSX                                                                                                 | `Brush`                        | [By design](../supported/files.md#jsx)                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Code that leads to a `@ts-expect-error` comment, by a name or a type                                | `computeArea`                  | [On purpose](../tsconfig.md#suppressed-type-errors)                                                                                                                                                                                                                                                                                                                                                                                                     |
| A React hook, or another function of a package without a contract, such as a selector from Reselect | `useChartWidth`                | [By design](../contracts.md#where-contracts-come-from)                                                                                                                                                                                                                                                                                                                                                                                                  |
| An intersection type such as `A & B`, as a parameter, a result or the element of an array           | `getBandSizeOfAxis`            | [#2285](https://github.com/bhouston/verifyscript/issues/2285), [#2197](https://github.com/bhouston/verifyscript/issues/2197)                                                                                                                                                                                                                                                                                                                            |
| Values of the type `unknown` in a chart entry, dictionaries, and the `in` operator                  | `getEntrySvgProps`             | [#2195](https://github.com/bhouston/verifyscript/issues/2195), [#2460](https://github.com/bhouston/verifyscript/issues/2460), [#2620](https://github.com/bhouston/verifyscript/issues/2620), [#2673](https://github.com/bhouston/verifyscript/issues/2673)                                                                                                                                                                                              |
| A value that can be a function or a React element, and objects with a function in a field           | `isClipDot`                    | [#491](https://github.com/bhouston/verifyscript/issues/491), [#2287](https://github.com/bhouston/verifyscript/issues/2287)                                                                                                                                                                                                                                                                                                                              |
| Arrays of arrays, and array methods whose callback changes a local or builds a new array            | `relaxLeftToRight`             | [#598](https://github.com/bhouston/verifyscript/issues/598), [#2671](https://github.com/bhouston/verifyscript/issues/2671), [#2672](https://github.com/bhouston/verifyscript/issues/2672)                                                                                                                                                                                                                                                               |
| A union of a text or number with a tuple, or with an object whose fields are all optional           | `isOutsidePosition`            | [#654](https://github.com/bhouston/verifyscript/issues/654), [#2286](https://github.com/bhouston/verifyscript/issues/2286), [#2456](https://github.com/bhouston/verifyscript/issues/2456), [#2669](https://github.com/bhouston/verifyscript/issues/2669)                                                                                                                                                                                                |
| Forms of syntax: an array pattern as a parameter, some default values and tagged templates          | `getNiceTickValues`            | [#2407](https://github.com/bhouston/verifyscript/issues/2407), [#2468](https://github.com/bhouston/verifyscript/issues/2468), [#2577](https://github.com/bhouston/verifyscript/issues/2577), [#2647](https://github.com/bhouston/verifyscript/issues/2647), [#2674](https://github.com/bhouston/verifyscript/issues/2674), [#2675](https://github.com/bhouston/verifyscript/issues/2675), [#2677](https://github.com/bhouston/verifyscript/issues/2677) |
| A function that returns or receives another function, or uses a named function as a callback        | `cubicBezier`                  | [#491](https://github.com/bhouston/verifyscript/issues/491), [#2419](https://github.com/bhouston/verifyscript/issues/2419), [#2576](https://github.com/bhouston/verifyscript/issues/2576)                                                                                                                                                                                                                                                               |
| Calls of a function that is not verified for one of the other reasons                               | `getPercentValue`              | Follows from the other rows                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Module constants whose value or contents the check does not know, and module variables              | `isSvgElementPropKey`          | [#2490](https://github.com/bhouston/verifyscript/issues/2490), [#2541](https://github.com/bhouston/verifyscript/issues/2541), [#2626](https://github.com/bhouston/verifyscript/issues/2626)                                                                                                                                                                                                                                                             |
| Code that uses an overload of `filter` that the project declares itself                             | `mergeDomains`                 | [On purpose](../tsconfig.md#declarations-that-are-rejected)                                                                                                                                                                                                                                                                                                                                                                                             |
| Numbers: a fraction as text, and powers such as `t ** 3` and `10 ** n`                              | `cubicValue`                   | [#2199](https://github.com/bhouston/verifyscript/issues/2199), [#2433](https://github.com/bhouston/verifyscript/issues/2433), [#2556](https://github.com/bhouston/verifyscript/issues/2556), [#2676](https://github.com/bhouston/verifyscript/issues/2676)                                                                                                                                                                                              |
| An object as the result, without a declared result type                                             | `calculateChartDimensions`     | [#2434](https://github.com/bhouston/verifyscript/issues/2434)                                                                                                                                                                                                                                                                                                                                                                                           |
| DOM objects as parameters, in a project that uses the types of React, and `window`                  | `getElementSize`               | [#2660](https://github.com/bhouston/verifyscript/issues/2660), [#2661](https://github.com/bhouston/verifyscript/issues/2661), [#2662](https://github.com/bhouston/verifyscript/issues/2662)                                                                                                                                                                                                                                                             |
| A function whose parameter types come only from the type of its constant                            | `defaultBarAnimateItems`       | [#2663](https://github.com/bhouston/verifyscript/issues/2663)                                                                                                                                                                                                                                                                                                                                                                                           |
| A field that is read directly from the result of a call, or an object with calls in its fields      | `rectToZoomState`              | [#2664](https://github.com/bhouston/verifyscript/issues/2664)                                                                                                                                                                                                                                                                                                                                                                                           |
| A type predicate about an object, such as `size is Size`                                            | `isPolarViewBox`               | [#2665](https://github.com/bhouston/verifyscript/issues/2665)                                                                                                                                                                                                                                                                                                                                                                                           |
| A type that includes all SVG props                                                                  | `getSumOfIds`                  | [#2666](https://github.com/bhouston/verifyscript/issues/2666)                                                                                                                                                                                                                                                                                                                                                                                           |
| An alias of an array type with a type parameter, such as `ChartData`                                | `combineAxisDomain`            | [#2667](https://github.com/bhouston/verifyscript/issues/2667)                                                                                                                                                                                                                                                                                                                                                                                           |
| `===` or `??` with two arrays or two objects                                                        | `emptyArraysAreEqualCheck`     | [#598](https://github.com/bhouston/verifyscript/issues/598)                                                                                                                                                                                                                                                                                                                                                                                             |
| A type guard that is false for some values of its type, such as `NaN` for `isNumber`                | `resolveBackgroundStrokeWidth` | [On purpose](../supported/values.md#values-of-any-type)                                                                                                                                                                                                                                                                                                                                                                                                 |
| A function whose result type is only `undefined`                                                    | `noop`                         | [#2668](https://github.com/bhouston/verifyscript/issues/2668)                                                                                                                                                                                                                                                                                                                                                                                           |
| A template literal type such as `` `${number}%` ``                                                  | `isPercent`                    | [#2665](https://github.com/bhouston/verifyscript/issues/2665), [#2670](https://github.com/bhouston/verifyscript/issues/2670)                                                                                                                                                                                                                                                                                                                            |

The contracts on seven methods of [`RechartsAnimation`](https://github.com/bhouston/recharts/blob/verifyscript-contracts/src/animation/AnimationHandle.ts) are not proven. Comments with `@ts-expect-error` hide type errors in code that leads to the class. For example, in [Scatter.tsx](https://github.com/bhouston/recharts/blob/verifyscript-contracts/src/cartesian/Scatter.tsx) a value of any type can reach the string fields `fill` and `stroke` of the line. VerifyScript follows names, not single values, so it cannot rule out that such a value reaches a field of an animation. This does not show an error in Recharts.

### Component checks

The [JSX check](../supported/files.md#jsx) covers the empty-input branch of a reduced [CurveImpl](https://github.com/bhouston/recharts/blob/verifyscript-contracts/src/shape/Curve.tsx) and the conditional circle in a reduced [DotImpl](https://github.com/bhouston/recharts/blob/verifyscript-contracts/src/shape/Dot.tsx). The tests use a plain array and path for the first, and pass the visibility decision and a coordinate to the second.

The original components still spread SVG props and event handlers. CurveImpl also calls a layout hook and passes a ref. DotImpl uses a class name helper and tests several optional coordinates. The exported wrappers render another component and can pass a function as a child. The study count above excludes these reductions.

## Comparing check settings

The [configuration trial](https://github.com/bhouston/verifyscript/actions/runs/53258158011) verified 107 contracts in each of five runs on the same inputs. Modular checking kept each invocation in one batch. Either extra assumption made all 77 core proofs conditional. See [how to interpret these checks](index.md#comparing-check-settings).
