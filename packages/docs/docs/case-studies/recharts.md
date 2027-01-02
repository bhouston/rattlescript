---
title: Formal Verification of Recharts
sidebar_label: Recharts
---

# Formal Verification of Recharts

[Recharts](https://github.com/recharts/recharts) lets React developers build charts from components. We used VerifyScript to formally check contracts on **202 functions and methods** and found **1 bug**.

## Run it yourself

Check out the branch and run the verification:

```sh
git clone --branch verifyscript-case-study https://github.com/bhouston/recharts.git
cd recharts
npm ci --ignore-scripts
npm run verify
```

## Example contract

[`makeDomainFinite`](https://github.com/bhouston/recharts/blob/verifyscript-case-study/src/util/ChartUtils.ts) handles the two sentinel values used when computing a stacked domain.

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

**The contract.** The [interpolation helper](https://github.com/bhouston/recharts/blob/verifyscript-case-study/src/util/DataUtils.ts) documents `end` as the value at time 1. VerifyScript found a counterexample in a numeric excerpt with the default [four-place rounding](https://github.com/bhouston/recharts/blob/verifyscript-case-study/src/util/round.ts).

**The error.** The helper itself gives the same result in Node.

```ts
import { interpolate } from './src/util/DataUtils';

interpolate(0, 1, 1); // 1
interpolate(1e16, 1, 1); // 0
```

The calculation uses `start + t * (end - start)`. With these inputs, `1 - 1e16` rounds to `-1e16`. Adding the start value cancels it exactly, and the final rounding step receives zero.

**The correct behavior.** The second call returns 1. Returning the endpoint directly at time 1 would avoid the subtraction.

## An internal rounding difference

**The contract.** The [viewport helper](https://github.com/bhouston/recharts/blob/verifyscript-case-study/src/util/zoom/viewport.ts) promises a minimum width of `0.0001`. With the input fixed at the right edge, VerifyScript rejected the temporary postcondition `result.endRatio - result.startRatio >= 0.0001`.

**The error.** The helper gives the same result in Node.

```ts
import { clampViewport, getViewportWidth, MIN_VIEWPORT_WIDTH } from './src/util/zoom/viewport';

const windowAtEnd = clampViewport({ startRatio: 1, endRatio: 1 });
getViewportWidth(windowAtEnd); // 0.00009999999999998899
getViewportWidth(windowAtEnd) >= MIN_VIEWPORT_WIDTH; // false
```

The endpoints are `0.9999` and `1`. The difference falls just below the minimum in binary64 arithmetic. The [existing tests](https://github.com/bhouston/recharts/blob/verifyscript-case-study/test/util/zoom/viewport.spec.ts) compare widths approximately, so this small difference passes them. The package does not export the zoom helpers, so we do not count this as a bug.

## Why coverage stops here

The field-write analysis can attribute changes to unrelated objects ([#3108](https://github.com/bhouston/verifyscript/issues/3108)). In `averageShift`, the checker rejects a read even though each union member that declares `prev` gives it the same type ([#4255](https://github.com/bhouston/verifyscript/issues/4255)). Two callers also depend on the unverified helper `clampViewport`. The checks on individual calculations leave component rendering and event handling open.
