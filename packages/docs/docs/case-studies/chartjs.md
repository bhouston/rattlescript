---
title: Formal Verification of Chart.js
sidebar_label: Chart.js
---

# Formal Verification of Chart.js

[Chart.js](https://github.com/chartjs/Chart.js) draws charts on a canvas. We previously verified contracts on **187 of 1,507 functions and methods** and found that hidden slices move to other data, that the hover mode `index` misses points on a reversed axis, and that areas in horizontal charts fill to the wrong side.

[Proof levels and contract strength](index.md#proof-levels-and-contract-strength) in the batch review of 187 study proofs

| Core | Under assumptions | Independent exact | Repeated exact | Loose | Undecided | Missing |
| ---: | ----------------: | ----------------: | -------------: | ----: | --------: | ------: |
|   72 |               110 |                25 |             12 |   145 |         0 |       5 |

5 study proofs have no matching result in the review run.

## Run it yourself

```sh
git clone --branch verifyscript-contracts https://github.com/bhouston/Chart.js.git
cd Chart.js
pnpm install --frozen-lockfile
pnpm verify
```

The batch check did not finish. The table retains the previous review.

## Example contract

[`floatBarEnds`](https://github.com/bhouston/Chart.js/blob/verifyscript-contracts/src/controllers/controller.math.ts) finds which end of a floating bar is closer to zero. The first two clauses say that the bounds are in order and that they are the given values.

```ts
/**
 * @requires !Number.isNaN(startValue) && !Number.isNaN(endValue)
 * @ensures order: result.min <= result.max && Math.abs(result.start) <= Math.abs(result.end)
 * @ensures ends: result.min === startValue && result.max === endValue || result.min === endValue && result.max === startValue
 * @ensures same: result.start === result.min && result.end === result.max || result.start === result.max && result.end === result.min
 */
```

## Bugs found

| Bug                                                                                                                                                                                                                                                                                                                 | Affected                                  |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| **Hidden slices do not follow their data.** In a pie chart with the first two slices hidden, `data.unshift(9)` hides only the third slice after the update. The two hidden values are then in the second and third slice. ([known](https://github.com/chartjs/Chart.js/pull/12754))                                 | `Chart.update`, `Chart.getDataVisibility` |
| **The hover mode `index` misses points on a reversed axis.** In a line chart of 101 labels on 400 pixels, it finds nothing exactly on a point if the x axis has `reverse: true`. With `axis: 'x'`, the modes `point` and `dataset` have the same problem. ([known](https://github.com/chartjs/Chart.js/pull/12626)) | `Chart.getElementsAtEventForMode`         |
| **Areas in horizontal charts fill to the wrong side.** With `indexAxis: 'y'`, `fill: 'start'` and `fill: 'end'` fill to the pixel of the bottom or top, taken as an x position. ([known](https://github.com/chartjs/Chart.js/issues/12846)) ([known](https://github.com/chartjs/Chart.js/pull/12779))               | `Filler`                                  |
| **Radar labels overlap with `display: 'auto'`.** A wide label stays visible on top of a narrow one.                                                                                                                                                                                                                 | `RadialLinearScale`                       |
| **The first label of a reversed axis is cut off.** With `reverse: true`, the long first label of a category axis reaches 43 pixels over the right side of the chart. Without `reverse` it fits. ([known](https://github.com/chartjs/Chart.js/pull/12814))                                                           | `CategoryScale`                           |
| **Min-max decimation can lose the end of the data.** On a chart 500.5 pixels wide, the last point and a peak close to it are gone. ([known](https://github.com/chartjs/Chart.js/pull/12341))                                                                                                                        | `Decimation`                              |
| **LTTB decimation throws for a gap.** A single `NaN` among the y values can end in a `TypeError`. The documentation uses `NaN` for missing data. ([known](https://github.com/chartjs/Chart.js/pull/12710)) ([known](https://github.com/chartjs/Chart.js/pull/12833))                                                | `Decimation`                              |
| **Label backdrops disappear without automatic skipping.** With `autoSkip: false`, `maxTicksLimit: 5` and 20 labels, the boxes behind the labels from the sixth on have the size `NaN`. ([known](https://github.com/chartjs/Chart.js/pull/12825))                                                                    | `CategoryScale`                           |
| **A very long first label makes a radar chart disappear.** With a label of 100 characters on 400 pixels, the center of the chart is at `Infinity`. This needs an unusually long label.                                                                                                                              | `RadialLinearScale`                       |
| **An axis with `stackWeight: 0` lies outside the chart.** Two stacked axes with the weights 0 and 2 reach from 32 to 511 pixels on a chart of 300 pixels. This needs an unusual weight.                                                                                                                             | `layouts`                                 |

### Hidden slices do not follow their data

**The contract.** The hidden slices are stored by index. If a value is added in front of them, each stored index has to grow by one. The update reads the indexes in ascending order and writes each new one into the same object, so a new index must not reach one that is still to be read.

**The error.** VerifyScript refutes this for the indexes 0 and 1. Moving 0 to 1 overwrites the entry of 1, so [`moveNumericKeys`](https://github.com/bhouston/Chart.js/blob/verifyscript-contracts/src/core/core.controller.js) loses one hidden slice. A second contract shows that the entry of a removed value can move to a value that stays. If the third of four slices is hidden and `splice(1, 2)` removes it, the first slice is hidden.

```js
chart.toggleDataVisibility(0);
chart.toggleDataVisibility(1);
chart.update();
chart.data.datasets[0].data.unshift(9);
chart.update();
[0, 1, 2, 3].map((i) => chart.getDataVisibility(i)); // [true, true, false, true]
```

**The correct behavior.** The result is `[true, false, false, true]`.

### The hover mode `index` misses points on a reversed axis

**The contract.** The elements in a range of values go from the ones found for its lower end to the ones found for its upper end. The result has to contain both.

**The error.** The proof needs the lower end to come first. On a reversed axis it comes last, and VerifyScript shows a range that starts after its end. [`binarySearch`](https://github.com/bhouston/Chart.js/blob/verifyscript-contracts/src/core/core.interaction.ts) then returns an empty range. This happens if several points are within reach of the pointer.

```js
const { x, y } = chart.getDatasetMeta(0).data[50];
const event = { type: 'mousemove', native: true, x, y };
chart.getElementsAtEventForMode(event, 'index', { intersect: true }, false); // [], with reverse: true
```

**The correct behavior.** The result has a point at this position. Without `reverse` it is the point with the index 49, whose hit area reaches this far.

### Areas in horizontal charts fill to the wrong side

**The contract.** `start` and `end` are the ends of the value axis. On a horizontal axis these are the left and the right side.

**The error.** VerifyScript refutes this. [`_getTargetPixel`](https://github.com/bhouston/Chart.js/blob/verifyscript-contracts/src/plugins/plugin.filler/filler.options.ts) always takes the bottom or the top of the scale. On a chart of 500 by 300 pixels, whose area goes from 20 to 494, `start` fills to `x = 300` and `end` to `x = 272`.

**The correct behavior.** The areas reach to `x = 20` and `x = 494`.

### Radar labels overlap with `display: 'auto'`

**The contract.** The documentation says that “the label is hidden if it overlaps with another label”. Two rectangles that share an area have to count as overlapping.

**The error.** [`isNotOverlapped`](https://github.com/bhouston/Chart.js/blob/verifyscript-contracts/src/scales/scale.radialLinear.js) only looks for corners of the new label inside the last visible one. VerifyScript finds a wide label that covers a narrow one without a corner inside it. A radar chart of 400 by 400 pixels with 60 labels that alternate between `P26` and `Product number 27` shows both of these labels, and they share 18 by 8 pixels.

**The correct behavior.** The second label is hidden.

### Min-max decimation can lose the end of the data

**The contract.** The decimation works on columns of pixels and writes the points of a column when the next one starts. The last point must be alone in its column, or nothing writes the points before it.

**The error.** VerifyScript refutes this for a width that is not a whole number. The last point is then in the same column as the points before it, and [`minMaxDecimation`](https://github.com/bhouston/Chart.js/blob/verifyscript-contracts/src/plugins/plugin.decimation.js) returns without them. Responsive charts can have such a width. We used 10,010 points on a chart 500.5 pixels wide, with a value of 99 at the position 10,005.

**The correct behavior.** The result ends with the last point and contains the peak, as it does at 500 pixels.

## Suspected bugs

| Suspected bug                                                                                                                                          | Affected        | Why we are not sure                                                                                                          |
| ------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| **`clip` with only some sides removes the dataset.** `clip: { left: 5 }` gives a clip area with the height `NaN`.                                      | `Chart.draw`    | The example in the documentation names all four sides, and so does the type.                                                 |
| **`ticks.count: 1` gives two ticks.** A scale from 0 to 11 has ticks at both ends.                                                                     | `LinearScale`   | The documentation calls the option “the number of ticks to generate”. Both ends of a scale may always get a tick on purpose. |
| **A negative `grace` moves both ends down.** For values from 10 to 20, `grace: -2` gives a scale from 8 to 20.                                         | `LinearScale`   | The documentation does not mention negative values.                                                                          |
| **`max: 0` with only positive values gives an empty scale.** For the bars 1 and 2, the y axis goes from 0 to 0, and the pixel of every value is `NaN`. | `LinearScale`   | The setting leaves no range to draw. But the project's tests say that the ends of a scale are never equal.                   |
| **The same `min` and `max` gives `NaN` positions.** With both at 5.5, the labels also have 20 decimals.                                                | `LinearScale`   | The settings leave no range to draw.                                                                                         |
| **Three easing functions miss their ends.** `easeInSine(1)` and `easeInBack(1)` are slightly below 1, and `easeOutBack(0)` is slightly above 0.        | `easingEffects` | The difference is a rounding error, and an animation sets the exact value at its end.                                        |

## Why coverage stops here

Chart.js moves from JavaScript to TypeScript file by file. Its JavaScript files import TypeScript files by a `.js` name, as TypeScript and bundlers expect. VerifyScript needs the exact path of the implementation there, and one file that it cannot read stops every file that imports it. Support for these imports would extend coverage the most, together with JavaScript parameters without a declared type, which are the next blocker ([#2010](https://github.com/bhouston/verifyscript/issues/2010)).

The table lists all 1,320 functions that are not verified. Some have more than one blocker, and the table counts them once.

| Limitation                                                                                                     | Functions | Example            | Issue                                                                                                                                                                                                                                                      |
| -------------------------------------------------------------------------------------------------------------- | --------- | ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| JavaScript files that import a TypeScript file by its `.js` name, and TypeScript files that import such a file | 804       | `Scale.fit`        | [#2009](https://github.com/bhouston/verifyscript/issues/2009)                                                                                                                                                                                              |
| Closures, nested functions and functions as values                                                             | 357       | `debounced`        | [#491](https://github.com/bhouston/verifyscript/issues/491), [#1575](https://github.com/bhouston/verifyscript/issues/1575)                                                                                                                                 |
| Type errors that strict checks report, and suppressed type errors in connected files                           | 58        | `Element.getProps` | [On purpose](../tsconfig.md#suppressed-type-errors)                                                                                                                                                                                                        |
| Canvas, DOM and `Intl` objects                                                                                 | 41        | `getMaximumSize`   | [#1637](https://github.com/bhouston/verifyscript/issues/1637), [#1735](https://github.com/bhouston/verifyscript/issues/1735)                                                                                                                               |
| Dictionaries with calculated keys, and arrays that a function changes or returns                               | 18        | `_lookupByKey`     | [#1582](https://github.com/bhouston/verifyscript/issues/1582), [#1583](https://github.com/bhouston/verifyscript/issues/1583), [#1628](https://github.com/bhouston/verifyscript/issues/1628), [#2011](https://github.com/bhouston/verifyscript/issues/2011) |
| Results that are a function, or an object or `false`, and functions called with `call`                         | 15        | `isObject`         | [#2017](https://github.com/bhouston/verifyscript/issues/2017), [on purpose](../supported/older-javascript.md#call-apply-and-bind) for `call`                                                                                                               |
| Claims about `float64` numbers that stay undecided                                                             | 13        | `easeOutCirc`      | [#1642](https://github.com/bhouston/verifyscript/issues/1642), [#1643](https://github.com/bhouston/verifyscript/issues/1643), [#1715](https://github.com/bhouston/verifyscript/issues/1715)                                                                |
| Values of the type `unknown`                                                                                   | 6         | `isNumber`         | [#1655](https://github.com/bhouston/verifyscript/issues/1655), [#2012](https://github.com/bhouston/verifyscript/issues/2012), [#2013](https://github.com/bhouston/verifyscript/issues/2013)                                                                |
| Functions without a result to describe                                                                         | 4         | `clipArea`         |                                                                                                                                                                                                                                                            |
| Remainders of `float64` numbers                                                                                | 4         | `_normalizeAngle`  | [#1848](https://github.com/bhouston/verifyscript/issues/1848)                                                                                                                                                                                              |

With `--isolated`, no function of the JavaScript files verifies either. The most frequent reasons there are parameters without a supported type, calls of imported functions and methods, and suppressed type errors.

Other limitations made us rewrite code or drop a claim:

- A binary search over `float64` numbers is undecided. The contract of `lookupNumber` uses `@numeric int`, so it covers whole numbers such as timestamps.
- A `for` loop has to declare its variable ([#1680](https://github.com/bhouston/verifyscript/issues/1680)), and an assignment inside an expression has to become a statement ([#2016](https://github.com/bhouston/verifyscript/issues/2016)).
- Some claims about a product or a quotient hold only at a single value, such as a width of 0 ([#1715](https://github.com/bhouston/verifyscript/issues/1715)). A few of them need an `@assert` for each step.
- `Math.log10(0)` fails with an impossible model ([#2014](https://github.com/bhouston/verifyscript/issues/2014)), so the contract of `decimalsForLog` starts from the logarithm.
- The difference of two rounded quotients is not known to be a whole number ([#2015](https://github.com/bhouston/verifyscript/issues/2015)).
- With `--isolated`, a file that imports a function named like a global one, such as `isFinite`, is refused ([#1947](https://github.com/bhouston/verifyscript/issues/1947)).

## Scope

We tried every function in `src`. The contracts cover the arithmetic of scales, ticks, label sizes, layout boxes, bars, arcs, points, legends, tooltips, easing functions and the binary search in sorted tables.

Most verified functions are calculations that the branch moves out of a larger function into a typed helper file, such as [`core.math.ts`](https://github.com/bhouston/Chart.js/blob/verifyscript-contracts/src/core/core.math.ts). The original functions call them. The unit tests of the project pass before and after these changes, with 333 tests. We did not run its browser tests, because their configuration turns off hardware rendering.

Most contracts state part of the behavior, such as a range, an order or the result for a special value. Drawing on the canvas is not verified. The contract for a bug often looks at the calculation alone. We called the original library with an input for each one, on a canvas that records the calls.

## Comparing check settings

Both the [regular check](https://github.com/bhouston/verifyscript/actions/runs/53258978411) and the [modular check](https://github.com/bhouston/verifyscript/actions/runs/53278059223) exhausted the call stack before returning any outcomes. The worker had a 4 GiB heap. See [#4261](https://github.com/bhouston/verifyscript/issues/4261).
